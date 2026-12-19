const request = require('supertest');
const { setupTestEnvironment, clearDatabase, teardownTestEnvironment } = require('./setup');
const { registerUser, authHeader, DEFAULT_PASSWORD } = require('./helpers');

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

describe('GET /api/auth/verify (token introspection for other apps)', () => {
  test('returns the token owner for a valid access token', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'verifyme@example.com' });

    const res = await request(app).get('/api/auth/verify').set(authHeader(registerRes.body.accessToken));

    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(res.body.user.email).toBe('verifyme@example.com');
    expect(res.body.user.password).toBeUndefined();
  });

  test('rejects a missing token', async () => {
    const res = await request(app).get('/api/auth/verify');
    expect(res.status).toBe(401);
  });

  test('rejects a garbage token', async () => {
    const res = await request(app).get('/api/auth/verify').set(authHeader('not-a-real-jwt'));
    expect(res.status).toBe(401);
  });
});

describe('Shared-login redirect handling', () => {
  test('login echoes back redirectTo when the redirect is on the allow-list', async () => {
    await registerUser(app, { email: 'trusted@example.com' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'trusted@example.com',
        password: DEFAULT_PASSWORD,
        redirect: 'http://trusted-app.example.com/callback'
      });

    expect(res.status).toBe(200);
    expect(res.body.redirectTo).toBe('http://trusted-app.example.com/callback');
  });

  test('login does not echo back a redirect that is not on the allow-list', async () => {
    await registerUser(app, { email: 'untrusted@example.com' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'untrusted@example.com',
        password: DEFAULT_PASSWORD,
        redirect: 'http://evil.example.com/steal-tokens'
      });

    expect(res.status).toBe(200);
    expect(res.body.redirectTo).toBeUndefined();
    // Tokens are still issued — an untrusted redirect just isn't honored, it
    // doesn't block login.
    expect(res.body.accessToken).toEqual(expect.any(String));
  });

  test('register echoes back redirectTo when the redirect is on the allow-list', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Redirect Test',
        email: 'redirectregister@example.com',
        password: DEFAULT_PASSWORD,
        redirect: 'http://trusted-app.example.com/callback'
      });

    expect(res.status).toBe(201);
    expect(res.body.redirectTo).toBe('http://trusted-app.example.com/callback');
  });

  test('rejects a malformed redirect URL at the validation layer', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Bad Redirect',
        email: 'badredirect@example.com',
        password: DEFAULT_PASSWORD,
        redirect: 'not-a-url'
      });

    expect(res.status).toBe(422);
  });
});
