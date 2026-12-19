const User = require('../models/User');
const speakeasy = require('speakeasy');
const { isAllowedRedirect } = require('../utils/redirect');
const {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  signPending2FAToken,
  verifyPending2FAToken
} = require('../utils/tokens');

// If the caller passed a `redirect` (another application sending its users
// here to log in) and it's on the trusted allow-list, echo it back so the
// frontend can send the browser on to that application with fresh tokens.
// Returns undefined otherwise, so calling code can just spread it in.
function resolveRedirect(redirect) {
  return isAllowedRedirect(redirect) ? redirect : undefined;
}

// POST /api/auth/register
// Body may include an optional `redirect` — used when another application
// sent the user here to log in (see the shared-login-service docs in the README).
async function register(req, res) {
  try {
    const { name, email, password, redirect } = req.body;

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(409).json({ error: 'Email is already registered' });
    }

    const user = await User.create({ name, email, password });

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    return res.status(201).json({
      user: user.toSafeObject(),
      accessToken,
      refreshToken,
      redirectTo: resolveRedirect(redirect)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Registration failed', details: err.message });
  }
}

// POST /api/auth/login
async function login(req, res) {
  try {
    const { email, password, redirect } = req.body;

    const user = await User.findOne({ email }).select('+password +twoFactor.secret');
    if (!user || !user.password) {
      // Same generic message whether the user doesn't exist or has no local password
      // (e.g. they signed up via Google) to avoid leaking account existence.
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (!user.isActive) {
      return res.status(403).json({ error: 'Account is disabled' });
    }

    // If 2FA is enabled, don't issue full tokens yet — require a TOTP code first.
    if (user.twoFactor?.enabled) {
      const pendingToken = signPending2FAToken(user);
      return res.status(200).json({
        twoFactorRequired: true,
        pendingToken
      });
    }

    user.lastLoginAt = new Date();
    await user.save();

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    return res.json({
      user: user.toSafeObject(),
      accessToken,
      refreshToken,
      redirectTo: resolveRedirect(redirect)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Login failed', details: err.message });
  }
}

// POST /api/auth/login/2fa
// Body: { pendingToken, code, redirect }  -- code is either a 6-digit TOTP code or a backup code
async function loginVerify2FA(req, res) {
  try {
    const { pendingToken, code, redirect } = req.body;

    let payload;
    try {
      payload = verifyPending2FAToken(pendingToken);
    } catch {
      return res.status(401).json({ error: 'Invalid or expired 2FA session, please log in again' });
    }

    const user = await User.findById(payload.sub).select('+twoFactor.secret +twoFactor.backupCodes');
    if (!user || !user.twoFactor?.enabled) {
      return res.status(400).json({ error: '2FA is not enabled for this account' });
    }

    const isValidTotp = speakeasy.totp.verify({
      secret: user.twoFactor.secret,
      encoding: 'base32',
      token: code,
      window: 1 // allow 1 step (30s) of clock drift
    });

    let usedBackupCode = false;
    if (!isValidTotp) {
      // Fall back to checking backup codes (bcrypt-hashed, single use)
      const bcrypt = require('bcryptjs');
      const backupCodes = user.twoFactor.backupCodes || [];
      for (let i = 0; i < backupCodes.length; i++) {
        if (await bcrypt.compare(code, backupCodes[i])) {
          usedBackupCode = true;
          backupCodes.splice(i, 1); // consume it
          user.twoFactor.backupCodes = backupCodes;
          break;
        }
      }
      if (!usedBackupCode) {
        return res.status(401).json({ error: 'Invalid authentication code' });
      }
    }

    user.lastLoginAt = new Date();
    await user.save();

    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user);

    return res.json({
      user: user.toSafeObject(),
      accessToken,
      refreshToken,
      usedBackupCode,
      redirectTo: resolveRedirect(redirect)
    });
  } catch (err) {
    return res.status(500).json({ error: '2FA verification failed', details: err.message });
  }
}

// POST /api/auth/refresh
async function refresh(req, res) {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(400).json({ error: 'refreshToken is required' });

    let payload;
    try {
      payload = verifyRefreshToken(refreshToken);
    } catch {
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    const user = await User.findById(payload.sub);
    if (!user || user.refreshTokenVersion !== payload.v) {
      // Token version mismatch means it was revoked (e.g. via logout-all-devices)
      return res.status(401).json({ error: 'Refresh token has been revoked' });
    }

    const accessToken = signAccessToken(user);
    const newRefreshToken = signRefreshToken(user);

    return res.json({ accessToken, refreshToken: newRefreshToken });
  } catch (err) {
    return res.status(500).json({ error: 'Token refresh failed', details: err.message });
  }
}

// POST /api/auth/logout-all
// Invalidates every previously issued refresh token by bumping the version.
async function logoutAll(req, res) {
  try {
    req.user.refreshTokenVersion += 1;
    await req.user.save();
    return res.json({ message: 'Logged out of all devices' });
  } catch (err) {
    return res.status(500).json({ error: 'Logout failed', details: err.message });
  }
}

// GET /api/auth/verify
// Lets ANY application — regardless of language or framework — check whether
// a token it received is valid, and who it belongs to, by calling this
// endpoint with `Authorization: Bearer <accessToken>`. This is what makes it
// possible to use this service as a shared login provider for multiple apps:
// they don't need to share the JWT secret or implement JWT verification
// themselves, they can just call this endpoint. (req.user is already
// populated here by the requireAuth middleware, which did that verification.)
async function verifyToken(req, res) {
  return res.json({
    valid: true,
    user: req.user.toSafeObject()
  });
}

module.exports = { register, login, loginVerify2FA, refresh, logoutAll, verifyToken };
