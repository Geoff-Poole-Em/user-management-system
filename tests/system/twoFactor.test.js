const request = require('supertest');
const speakeasy = require('speakeasy');
const { setupTestEnvironment, clearDatabase, teardownTestEnvironment } = require('./setup');
const { registerUser, DEFAULT_PASSWORD } = require('./helpers');

let app;

beforeAll(async () => {
  app = await setupTestEnvironment();
});

afterEach(async () => {
  await clearDatabase();
});

afterAll(async () => {
  await teardownTestEnvironment();
});

// Helper: registers a user and fully enables 2FA for them, returning everything
// a test might need (tokens, the raw TOTP secret, and backup codes).
async function registerAndEnable2FA(email) {
  const { res: registerRes } = await registerUser(app, { email });
  const accessToken = registerRes.body.accessToken;

  const setupRes = await request(app)
    .post('/api/2fa/setup')
    .set('Authorization', `Bearer ${accessToken}`);

  const secret = setupRes.body.manualEntryKey;
  const code = speakeasy.totp({ secret, encoding: 'base32' });

  const verifyRes = await request(app)
    .post('/api/2fa/verify')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ code });

  return {
    accessToken,
    secret,
    backupCodes: verifyRes.body.backupCodes,
    userId: registerRes.body.user._id
  };
}

describe('POST /api/2fa/setup + /verify', () => {
  test('generates a QR code and manual key on setup', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'setup@example.com' });

    const res = await request(app)
      .post('/api/2fa/setup')
      .set('Authorization', `Bearer ${registerRes.body.accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(res.body.manualEntryKey).toEqual(expect.any(String));
  });

  test('enables 2FA and returns one-time backup codes given a valid TOTP code', async () => {
    const { backupCodes } = await registerAndEnable2FA('verify@example.com');

    expect(Array.isArray(backupCodes)).toBe(true);
    expect(backupCodes.length).toBeGreaterThan(0);
  });

  test('rejects an incorrect TOTP code', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'badcode@example.com' });
    const accessToken = registerRes.body.accessToken;

    await request(app).post('/api/2fa/setup').set('Authorization', `Bearer ${accessToken}`);

    const res = await request(app)
      .post('/api/2fa/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code: '000000' });

    expect(res.status).toBe(400);
  });
});

describe('Login with 2FA enabled', () => {
  test('login returns twoFactorRequired instead of tokens', async () => {
    await registerAndEnable2FA('twofactorlogin@example.com');

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'twofactorlogin@example.com', password: DEFAULT_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.twoFactorRequired).toBe(true);
    expect(res.body.pendingToken).toEqual(expect.any(String));
    expect(res.body.accessToken).toBeUndefined();
  });

  test('a valid TOTP code completes login and returns tokens', async () => {
    const { secret } = await registerAndEnable2FA('twofactorcomplete@example.com');

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'twofactorcomplete@example.com', password: DEFAULT_PASSWORD });

    const code = speakeasy.totp({ secret, encoding: 'base32' });
    const verifyRes = await request(app)
      .post('/api/auth/login/2fa')
      .send({ pendingToken: loginRes.body.pendingToken, code });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.accessToken).toEqual(expect.any(String));
  });

  test('an incorrect code is rejected during the login challenge', async () => {
    await registerAndEnable2FA('twofactorwrong@example.com');

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'twofactorwrong@example.com', password: DEFAULT_PASSWORD });

    const verifyRes = await request(app)
      .post('/api/auth/login/2fa')
      .send({ pendingToken: loginRes.body.pendingToken, code: '000000' });

    expect(verifyRes.status).toBe(401);
  });

  test('a backup code can be used once, then is rejected on reuse', async () => {
    const { backupCodes } = await registerAndEnable2FA('backupcode@example.com');
    const backupCode = backupCodes[0];

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'backupcode@example.com', password: DEFAULT_PASSWORD });

    const firstUse = await request(app)
      .post('/api/auth/login/2fa')
      .send({ pendingToken: loginRes.body.pendingToken, code: backupCode });
    expect(firstUse.status).toBe(200);
    expect(firstUse.body.usedBackupCode).toBe(true);

    // Try to reuse the same backup code with a fresh login attempt.
    const secondLoginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'backupcode@example.com', password: DEFAULT_PASSWORD });

    const secondUse = await request(app)
      .post('/api/auth/login/2fa')
      .send({ pendingToken: secondLoginRes.body.pendingToken, code: backupCode });
    expect(secondUse.status).toBe(401);
  });
});

describe('POST /api/2fa/disable', () => {
  test('disables 2FA after re-confirming the password', async () => {
    const { accessToken } = await registerAndEnable2FA('disable2fa@example.com');

    const res = await request(app)
      .post('/api/2fa/disable')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password: DEFAULT_PASSWORD });

    expect(res.status).toBe(200);

    // Logging in should no longer require a 2FA step.
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'disable2fa@example.com', password: DEFAULT_PASSWORD });
    expect(loginRes.body.twoFactorRequired).toBeUndefined();
    expect(loginRes.body.accessToken).toEqual(expect.any(String));
  });

  test('rejects disabling 2FA with the wrong password', async () => {
    const { accessToken } = await registerAndEnable2FA('wrongpassdisable@example.com');

    const res = await request(app)
      .post('/api/2fa/disable')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password: 'totally-wrong' });

    expect(res.status).toBe(401);
  });
});
