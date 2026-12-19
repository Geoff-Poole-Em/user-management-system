const request = require('supertest');
const { setupTestEnvironment, clearDatabase, teardownTestEnvironment } = require('./setup');
const { registerUser, createAndLoginAdmin, authHeader, DEFAULT_PASSWORD } = require('./helpers');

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

describe('GET /api/users/me', () => {
  test('returns the authenticated user', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'me@example.com' });

    const res = await request(app).get('/api/users/me').set(authHeader(registerRes.body.accessToken));

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('me@example.com');
  });

  test('rejects a request with no token', async () => {
    const res = await request(app).get('/api/users/me');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/users (admin only)', () => {
  test('a regular user is forbidden from listing all users', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'plain@example.com' });

    const res = await request(app).get('/api/users').set(authHeader(registerRes.body.accessToken));

    expect(res.status).toBe(403);
  });

  test('an admin can list users, with pagination metadata', async () => {
    const admin = await createAndLoginAdmin(app);
    await registerUser(app, { email: 'listed1@example.com' });
    await registerUser(app, { email: 'listed2@example.com' });

    const res = await request(app).get('/api/users').set(authHeader(admin.accessToken));

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.users)).toBe(true);
    // admin + 2 registered users
    expect(res.body.pagination.total).toBe(3);
  });

  test('an admin can search users by name or email', async () => {
    const admin = await createAndLoginAdmin(app);
    await registerUser(app, { name: 'Zebra Stripes', email: 'zebra@example.com' });
    await registerUser(app, { name: 'Someone Else', email: 'other@example.com' });

    const res = await request(app)
      .get('/api/users')
      .query({ search: 'zebra' })
      .set(authHeader(admin.accessToken));

    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0].email).toBe('zebra@example.com');
  });
});

describe('POST /api/users (admin only, create with role)', () => {
  test('an admin can create a user with a chosen role', async () => {
    const admin = await createAndLoginAdmin(app);

    const res = await request(app)
      .post('/api/users')
      .set(authHeader(admin.accessToken))
      .send({ name: 'New Admin', email: 'newadmin@example.com', password: DEFAULT_PASSWORD, role: 'admin' });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('admin');
    expect(res.body.user.email).toBe('newadmin@example.com');
  });

  test('a regular user cannot create users', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'notadmin@example.com' });

    const res = await request(app)
      .post('/api/users')
      .set(authHeader(registerRes.body.accessToken))
      .send({ name: 'Nope', email: 'shouldnotexist@example.com', password: DEFAULT_PASSWORD });

    expect(res.status).toBe(403);
  });

  test('rejects an invalid role value', async () => {
    const admin = await createAndLoginAdmin(app);

    const res = await request(app)
      .post('/api/users')
      .set(authHeader(admin.accessToken))
      .send({ name: 'Bad Role', email: 'badrole@example.com', password: DEFAULT_PASSWORD, role: 'superuser' });

    expect(res.status).toBe(422);
  });
});

describe('PATCH /api/users/:id', () => {
  test('a user can update their own name and email', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'selfedit@example.com' });
    const userId = registerRes.body.user._id;

    const res = await request(app)
      .patch(`/api/users/${userId}`)
      .set(authHeader(registerRes.body.accessToken))
      .send({ name: 'Updated Name', email: 'updated@example.com' });

    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('Updated Name');
    expect(res.body.user.email).toBe('updated@example.com');
  });

  test('a user cannot escalate their own role', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'escalate@example.com' });
    const userId = registerRes.body.user._id;

    const res = await request(app)
      .patch(`/api/users/${userId}`)
      .set(authHeader(registerRes.body.accessToken))
      .send({ role: 'admin' });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('user'); // silently ignored, not applied

    const meRes = await request(app).get('/api/users/me').set(authHeader(registerRes.body.accessToken));
    expect(meRes.body.user.role).toBe('user');
  });

  test('a user cannot edit another user\'s account', async () => {
    const { res: userA } = await registerUser(app, { email: 'usera@example.com' });
    const { res: userB } = await registerUser(app, { email: 'userb@example.com' });

    const res = await request(app)
      .patch(`/api/users/${userB.body.user._id}`)
      .set(authHeader(userA.body.accessToken))
      .send({ name: 'Hacked' });

    expect(res.status).toBe(403);
  });

  test('an admin can change another user\'s role and active status', async () => {
    const admin = await createAndLoginAdmin(app);
    const { res: targetRes } = await registerUser(app, { email: 'target@example.com' });

    const res = await request(app)
      .patch(`/api/users/${targetRes.body.user._id}`)
      .set(authHeader(admin.accessToken))
      .send({ role: 'admin', isActive: false });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('admin');
    expect(res.body.user.isActive).toBe(false);
  });
});

describe('DELETE /api/users/:id', () => {
  test('an admin can delete a user', async () => {
    const admin = await createAndLoginAdmin(app);
    const { res: targetRes } = await registerUser(app, { email: 'todelete@example.com' });

    const res = await request(app)
      .delete(`/api/users/${targetRes.body.user._id}`)
      .set(authHeader(admin.accessToken));

    expect(res.status).toBe(200);

    const getRes = await request(app)
      .get(`/api/users/${targetRes.body.user._id}`)
      .set(authHeader(admin.accessToken));
    expect(getRes.status).toBe(404);
  });

  test('a user cannot delete another user\'s account', async () => {
    const { res: userA } = await registerUser(app, { email: 'usera2@example.com' });
    const { res: userB } = await registerUser(app, { email: 'userb2@example.com' });

    const res = await request(app)
      .delete(`/api/users/${userB.body.user._id}`)
      .set(authHeader(userA.body.accessToken));

    expect(res.status).toBe(403);
  });

  test('a user can delete their own account', async () => {
    const { res: registerRes } = await registerUser(app, { email: 'selfdelete@example.com' });

    const res = await request(app)
      .delete(`/api/users/${registerRes.body.user._id}`)
      .set(authHeader(registerRes.body.accessToken));

    expect(res.status).toBe(200);
  });
});
