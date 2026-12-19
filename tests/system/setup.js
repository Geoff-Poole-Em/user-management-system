// Shared setup for system/integration tests.
// Spins up an in-memory MongoDB (mongodb-memory-server) so tests never touch
// a real database, and exposes a ready-to-use Express `app` + helpers.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.JWT_REFRESH_SECRET = 'test-jwt-refresh-secret';
process.env.JWT_EXPIRES_IN = '15m';
process.env.JWT_REFRESH_EXPIRES_IN = '7d';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_URL = 'http://localhost:3000';
process.env.ALLOWED_ORIGINS = 'http://localhost:3000';
// One trusted redirect target, used by tests/system/sso.test.js
process.env.ALLOWED_REDIRECT_URIS = 'http://trusted-app.example.com/callback';
process.env.TWO_FACTOR_APP_NAME = 'TestApp';
// Dummy OAuth credentials so passport strategies can be constructed without throwing.
process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
process.env.GOOGLE_CALLBACK_URL = 'http://localhost:3000/api/auth/google/callback';
process.env.GITHUB_CLIENT_ID = 'test-github-client-id';
process.env.GITHUB_CLIENT_SECRET = 'test-github-client-secret';
process.env.GITHUB_CALLBACK_URL = 'http://localhost:3000/api/auth/github/callback';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const createApp = require('../../app');

let mongoServer;
let app;

// Boots an in-memory Mongo instance and connects mongoose before any test runs.
async function setupTestEnvironment() {
  mongoServer = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongoServer.getUri();
  await mongoose.connect(process.env.MONGO_URI);
  app = createApp();
  return app;
}

// Wipes all collections between tests so each test starts from a clean slate.
async function clearDatabase() {
  const collections = mongoose.connection.collections;
  for (const key of Object.keys(collections)) {
    await collections[key].deleteMany({});
  }
}

async function teardownTestEnvironment() {
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  if (mongoServer) await mongoServer.stop();
}

module.exports = { setupTestEnvironment, clearDatabase, teardownTestEnvironment };
