const jwt = require('jsonwebtoken');
const crypto = require('crypto');

function signAccessToken(user, extra = {}) {
  return jwt.sign(
    { sub: user._id.toString(), role: user.role, ...extra },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '15m' }
  );
}

function signRefreshToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), v: user.refreshTokenVersion },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' }
  );
}

function verifyAccessToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

function verifyRefreshToken(token) {
  return jwt.verify(token, process.env.JWT_REFRESH_SECRET);
}

// Generates a short-lived, single-use "pending 2FA" token issued right after
// password verification but before the TOTP code has been checked.
function signPending2FAToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), stage: '2fa_pending' },
    process.env.JWT_SECRET,
    { expiresIn: '5m' }
  );
}

function verifyPending2FAToken(token) {
  const payload = jwt.verify(token, process.env.JWT_SECRET);
  if (payload.stage !== '2fa_pending') {
    throw new Error('Invalid token stage');
  }
  return payload;
}

function generateRandomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  signPending2FAToken,
  verifyPending2FAToken,
  generateRandomToken
};
