module.exports = {
  testEnvironment: 'node',
  // Each test file gets its own in-memory MongoDB instance and Express app,
  // so they're safe to run in parallel — but --runInBand (used in the npm
  // scripts) keeps output easy to read and avoids spinning up many mongod
  // processes at once on a small machine.
  testTimeout: 20000
};
