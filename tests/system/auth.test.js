const request = require('supertest');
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

describe('POST /api/auth/register', () => {
  test('creates a new user and returns tokens', async () => {
    const { res } = await registerUser(app, { email: 'alice@example.com' });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('alice@example.com');
    expect(res.body.user.password).toBeUndefined();
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.refreshToken).toEqual(expect.any(String));
  });

  test('rejects a duplicate email', async () => {
    await registerUser(app, { email: 'dupe@example.com' });
    const { res } = await registerUser(app, { email: 'dupe@example.com' });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already registered/i);
  });

  test('rejects a password shorter than 8 characters', async () => {
    const { res } = await registerUser(app, { email: 'short@example.com', password: 'short' });

    expect(res.status).toBe(422);
    expect(res.body.errors).toBeDefined();
  });

  test('rejects an invalid email format', async () => {
    const { res } = await registerUser(app, { email: 'not-an-email' });
    expect(res.status).toBe(422);
  });
});

describe('POST /api/auth/login', () => {
  test('logs in with correct credentials', async () => {
    await registerUser(app, { email: 'bob@example.com' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'bob@example.com', password: DEFAULT_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.user.email).toBe('bob@example.com');
  });

  test('rejects an incorrect password', async () => {
    await registerUser(app, { email: 'carol@example.com' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'carol@example.com', password: 'wrong-password' });

    expect(res.status).toBe(401);
    expect(res.body.accessToken).toBeUndefined();
  });

  test('rejects an email that was never registered', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: DEFAULT_PASSWORD });

    expect(res.status).toBe(401);
  });
});

describe('POST /api/auth/refresh', () => {
  test('issues a new access/refresh token pair for a valid refresh token', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'dave@example.com' });

    const res = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: registerRes.body.refreshToken });

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.refreshToken).toEqual(expect.any(String));
  });

  test('rejects a malformed refresh token', async () => {
    const res = await request(app).post('/api/auth/refresh').send({ refreshToken: 'not-a-real-token' });
    expect(res.status).toBe(401);
  });
});

describe('POST /api/auth/logout-all', () => {
  test('revokes previously issued refresh tokens', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'erin@example.com' });
    const { accessToken, refreshToken } = registerRes.body;

    const logoutRes = await request(app)
      .post('/api/auth/logout-all')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(logoutRes.status).toBe(200);

    // The refresh token issued before logout-all should no longer work.
    const refreshRes = await request(app).post('/api/auth/refresh').send({ refreshToken });
    expect(refreshRes.status).toBe(401);
  });

  test('requires authentication', async () => {
    const res = await request(app).post('/api/auth/logout-all');
    expect(res.status).toBe(401);
  });
});
