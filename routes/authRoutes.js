const express = require('express');
const passport = require('passport');
const { body } = require('express-validator');
const rateLimit = require('express-rate-limit');

const authController = require('../controllers/authController');
const { handleValidation } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const { signAccessToken, signRefreshToken } = require('../utils/tokens');
const { isAllowedRedirect } = require('../utils/redirect');

const router = express.Router();

// Throttle login attempts to slow down brute-forcing
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many login attempts, please try again later' }
});

// --- Local email/password auth ---

router.post(
  '/register',
  [
    body('name').trim().notEmpty().withMessage('Name is required'),
    body('email').isEmail().withMessage('Valid email is required').normalizeEmail(),
    body('password')
      .isLength({ min: 8 })
      .withMessage('Password must be at least 8 characters'),
    body('redirect').optional().isURL().withMessage('redirect must be a valid URL')
  ],
  handleValidation,
  authController.register
);

router.post(
  '/login',
  loginLimiter,
  [
    body('email').isEmail().withMessage('Valid email is required').normalizeEmail(),
    body('password').notEmpty().withMessage('Password is required'),
    body('redirect').optional().isURL().withMessage('redirect must be a valid URL')
  ],
  handleValidation,
  authController.login
);

router.post(
  '/login/2fa',
  loginLimiter,
  [
    body('pendingToken').notEmpty(),
    body('code').notEmpty(),
    body('redirect').optional().isURL().withMessage('redirect must be a valid URL')
  ],
  handleValidation,
  authController.loginVerify2FA
);

router.post('/refresh', authController.refresh);
router.post('/logout-all', requireAuth, authController.logoutAll);

// GET /api/auth/verify — lets any other application check a token issued by
// this service and get back the user it belongs to. See the "shared login
// service" section of the README for integration examples.
router.get('/verify', requireAuth, authController.verifyToken);

// --- Federated login: Google ---
//
// Any application can send its users to GET /api/auth/google?redirect=<url>
// (where <url> is on the ALLOWED_REDIRECT_URIS allow-list) to have them log
// in here and land back on that application's own callback URL with fresh
// tokens appended to the query string.

router.get('/google', (req, res, next) => {
  const redirect = isAllowedRedirect(req.query.redirect) ? req.query.redirect : '';
  passport.authenticate('google', { scope: ['profile', 'email'], session: false, state: redirect })(req, res, next);
});

router.get(
  '/google/callback',
  passport.authenticate('google', { session: false, failureRedirect: '/app?error=google_auth_failed' }),
  (req, res) => {
    // req.user was set by the Google strategy in config/passport.js.
    // req.query.state carries back whatever `state` we sent above (the trusted
    // redirect URL, if one was provided and valid).
    const accessToken = signAccessToken(req.user);
    const refreshToken = signRefreshToken(req.user);
    const target = isAllowedRedirect(req.query.state) ? req.query.state : `${process.env.CLIENT_URL}/app`;
    // Use a short-lived code + server-side exchange instead of tokens-in-URL in production.
    res.redirect(`${target}?accessToken=${accessToken}&refreshToken=${refreshToken}`);
  }
);

// --- Federated login: GitHub ---

router.get('/github', (req, res, next) => {
  const redirect = isAllowedRedirect(req.query.redirect) ? req.query.redirect : '';
  passport.authenticate('github', { scope: ['user:email'], session: false, state: redirect })(req, res, next);
});

router.get(
  '/github/callback',
  passport.authenticate('github', { session: false, failureRedirect: '/app?error=github_auth_failed' }),
  (req, res) => {
    const accessToken = signAccessToken(req.user);
    const refreshToken = signRefreshToken(req.user);
    const target = isAllowedRedirect(req.query.state) ? req.query.state : `${process.env.CLIENT_URL}/app`;
    res.redirect(`${target}?accessToken=${accessToken}&refreshToken=${refreshToken}`);
  }
);

module.exports = router;
