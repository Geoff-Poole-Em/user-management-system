// Example: an Express middleware that a DIFFERENT application drops into its
// own codebase to authenticate requests using tokens issued by this Nimbus
// instance. Copy this file into the other app's project and adjust
// NIMBUS_URL to point at your running Nimbus server.
//
// Usage in that other app:
//
//   const requireNimbusAuth = require('./requireNimbusAuth');
//   app.get('/dashboard', requireNimbusAuth, (req, res) => {
//     res.json({ message: `Hello ${req.nimbusUser.name}` });
//   });

const NIMBUS_URL = process.env.NIMBUS_URL || 'http://localhost:3000';

// Simple in-memory cache so we don't call Nimbus on every single request —
// swap for Redis/etc. in a multi-instance deployment.
const cache = new Map();
const CACHE_TTL_MS = 30 * 1000;

async function requireNimbusAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing Authorization header' });

  const cached = cache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    req.nimbusUser = cached.user;
    return next();
  }

  try {
    const response = await fetch(`${NIMBUS_URL}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${token}` }
    });

    if (!response.ok) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const data = await response.json();
    cache.set(token, { user: data.user, expiresAt: Date.now() + CACHE_TTL_MS });
    req.nimbusUser = data.user;
    next();
  } catch (err) {
    res.status(502).json({ error: 'Could not reach the login service', details: err.message });
  }
}

module.exports = requireNimbusAuth;
