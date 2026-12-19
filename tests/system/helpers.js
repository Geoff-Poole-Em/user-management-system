const request = require('supertest');
const User = require('../../models/User');

const DEFAULT_PASSWORD = 'Password123!';

// Registers a regular user through the public API and returns their tokens + user.
async function registerUser(app, overrides = {}) {
  const payload = {
    name: 'Test User',
    email: `user-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
    password: DEFAULT_PASSWORD,
    ...overrides
  };
  const res = await request(app).post('/api/auth/register').send(payload);
  return { res, payload };
}

// Creates an admin user directly via the model (bypassing the API, since the API
// itself requires an existing admin to create another admin), then logs them in
// through the real /api/auth/login endpoint so tests exercise real auth end to end.
async function createAndLoginAdmin(app, overrides = {}) {
  const email = overrides.email || `admin-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const password = overrides.password || DEFAULT_PASSWORD;

  await User.create({
    name: overrides.name || 'Test Admin',
    email,
    password,
    role: 'admin',
    isEmailVerified: true
  });

  const res = await request(app).post('/api/auth/login').send({ email, password });
  return { accessToken: res.body.accessToken, refreshToken: res.body.refreshToken, email, password };
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

module.exports = { DEFAULT_PASSWORD, registerUser, createAndLoginAdmin, authHeader };
