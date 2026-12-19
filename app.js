const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const passport = require('./config/passport');

const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const twoFactorRoutes = require('./routes/twoFactorRoutes');

// Multiple consuming applications may need to call this API directly from
// the browser (e.g. their own frontend fetching /api/auth/verify), so CORS
// supports a comma-separated allow-list rather than a single origin.
// Falls back to CLIENT_URL for simple single-app setups.
function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS || process.env.CLIENT_URL || '';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function createApp() {
  const app = express();
  const allowedOrigins = getAllowedOrigins();

  // --- Core middleware ---
  app.use(
    cors({
      origin(origin, callback) {
        // Allow requests with no Origin header (curl, server-to-server calls,
        // mobile apps) and anything on the allow-list.
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error('Not allowed by CORS'));
      },
      credentials: true
    })
  );
  app.use(express.json());
  app.use(cookieParser());

  // Session is only used to carry state through the OAuth redirect handshake.
  // Actual API authentication is stateless (JWT), so this can use a lightweight
  // in-memory/cookie session — swap for connect-mongo/connect-redis in production
  // if you run multiple server instances.
  app.use(
    session({
      secret: process.env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: { secure: process.env.NODE_ENV === 'production', maxAge: 5 * 60 * 1000 }
    })
  );
  app.use(passport.initialize());
  app.use(passport.session());

  // --- API routes ---
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/2fa', twoFactorRoutes);

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // --- Frontend ---
  // "/" is a public marketing/landing page — no login required.
  // "/app" (and any "/app/*" deep link) is the login/register/dashboard SPA.
  // Static assets (style.css, app.js, etc.) are served from /public as usual.
  app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'home.html')));
  app.get(['/app', '/app/*'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'app.html')));
  app.use(express.static(path.join(__dirname, 'public')));

  // --- 404 + error handling ---
  app.use('/api', (req, res) => res.status(404).json({ error: 'Route not found' }));
  app.use((req, res) => res.status(404).send('Not found'));

  app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
  });

  return app;
}

module.exports = createApp;
