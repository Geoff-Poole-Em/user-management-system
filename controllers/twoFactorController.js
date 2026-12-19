const speakeasy = require('speakeasy');
const qrcode = require('qrcode');
const bcrypt = require('bcryptjs');
const User = require('../models/User');

function generateBackupCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    // e.g. "3F7K-9QRT"
    const code = Array.from({ length: 8 }, () =>
      '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 34)]
    ).join('');
    codes.push(`${code.slice(0, 4)}-${code.slice(4)}`);
  }
  return codes;
}

// POST /api/2fa/setup
// Generates a new TOTP secret + QR code. 2FA is NOT enabled until /verify is called.
async function setup2FA(req, res) {
  try {
    const user = req.user;

    const secret = speakeasy.generateSecret({
      name: `${process.env.TWO_FACTOR_APP_NAME || 'MyApp'} (${user.email})`
    });

    user.twoFactor.secret = secret.base32;
    user.twoFactor.enabled = false; // stays disabled until confirmed
    await user.save();

    const qrCodeDataUrl = await qrcode.toDataURL(secret.otpauth_url);

    return res.json({
      message: 'Scan the QR code with an authenticator app, then confirm with a code via /api/2fa/verify',
      qrCodeDataUrl,
      manualEntryKey: secret.base32
    });
  } catch (err) {
    return res.status(500).json({ error: '2FA setup failed', details: err.message });
  }
}

// POST /api/2fa/verify
// Body: { code }  -- confirms setup and turns 2FA on, returning backup codes once.
async function verify2FA(req, res) {
  try {
    const user = await User.findById(req.user._id).select('+twoFactor.secret');
    const { code } = req.body;

    if (!user.twoFactor?.secret) {
      return res.status(400).json({ error: 'No 2FA setup in progress. Call /api/2fa/setup first.' });
    }

    const isValid = speakeasy.totp.verify({
      secret: user.twoFactor.secret,
      encoding: 'base32',
      token: code,
      window: 1
    });

    if (!isValid) {
      return res.status(400).json({ error: 'Invalid code' });
    }

    const backupCodes = generateBackupCodes();
    const hashedBackupCodes = await Promise.all(
      backupCodes.map((c) => bcrypt.hash(c, 10))
    );

    user.twoFactor.enabled = true;
    user.twoFactor.backupCodes = hashedBackupCodes;
    await user.save();

    return res.json({
      message: '2FA enabled successfully',
      backupCodes // shown once — instruct the user to store these safely
    });
  } catch (err) {
    return res.status(500).json({ error: '2FA verification failed', details: err.message });
  }
}

// POST /api/2fa/disable
// Body: { password } -- require re-authentication to turn 2FA off
async function disable2FA(req, res) {
  try {
    const user = await User.findById(req.user._id).select('+password');
    const { password } = req.body;

    if (user.password) {
      const isMatch = await user.comparePassword(password);
      if (!isMatch) {
        return res.status(401).json({ error: 'Incorrect password' });
      }
    }

    user.twoFactor.enabled = false;
    user.twoFactor.secret = undefined;
    user.twoFactor.backupCodes = [];
    await user.save();

    return res.json({ message: '2FA disabled' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to disable 2FA', details: err.message });
  }
}

module.exports = { setup2FA, verify2FA, disable2FA };
