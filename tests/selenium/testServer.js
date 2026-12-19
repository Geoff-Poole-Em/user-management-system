// Boots a real, listening instance of the app (in-memory MongoDB + Express)
// so Selenium can drive an actual browser against it over HTTP, the same way
// a user's browser would hit a real deployment.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.JWT_REFRESH_SECRET = 'test-jwt-refresh-secret';
process.env.JWT_EXPIRES_IN = '15m';
process.env.JWT_REFRESH_EXPIRES_IN = '7d';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.TWO_FACTOR_APP_NAME = 'TestApp';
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
let httpServer;
let baseUrl;

// Starts mongo + express, listening on an OS-assigned free port, and sets
// CLIENT_URL to match so OAuth-style redirects (not used in these tests, but
// kept consistent) would resolve correctly.
async function startTestServer() {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  process.env.CLIENT_URL = 'http://localhost:0'; // placeholder, corrected below
  const app = createApp();

  await new Promise((resolve) => {
    httpServer = app.listen(0, () => {
      const { port } = httpServer.address();
      baseUrl = `http://127.0.0.1:${port}`;
      process.env.CLIENT_URL = baseUrl;
      resolve();
    });
  });

  return baseUrl;
}

async function stopTestServer() {
  await new Promise((resolve) => (httpServer ? httpServer.close(resolve) : resolve()));
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  if (mongoServer) await mongoServer.stop();
}

async function clearDatabase() {
  const collections = mongoose.connection.collections;
  for (const key of Object.keys(collections)) {
    await collections[key].deleteMany({});
  }
}

function getBaseUrl() {
  return baseUrl;
}

module.exports = { startTestServer, stopTestServer, clearDatabase, getBaseUrl };
