const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const GitHubStrategy = require('passport-github2').Strategy;
const User = require('../models/User');

// Shared logic: find an existing user by provider ID or email, or create a new one.
async function findOrCreateFederatedUser({ provider, providerId, email, name, avatarUrl }) {
  // 1. Already linked to this provider?
  let user = await User.findOne({ [`providers.${provider}`]: providerId });
  if (user) return user;

  // 2. An account with this email already exists (e.g. signed up locally)? Link the provider.
  if (email) {
    user = await User.findOne({ email });
    if (user) {
      user.providers[provider] = providerId;
      if (!user.avatarUrl) user.avatarUrl = avatarUrl;
      await user.save();
      return user;
    }
  }

  // 3. Brand new user
  user = await User.create({
    name: name || 'New User',
    email,
    isEmailVerified: true, // trust the OAuth provider's verified email
    providers: { [provider]: providerId },
    avatarUrl
  });
  return user;
}

passport.use(
  new GoogleStrategy(
    {
      clientID: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      callbackURL: process.env.GOOGLE_CALLBACK_URL
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        const user = await findOrCreateFederatedUser({
          provider: 'google',
          providerId: profile.id,
          email: profile.emails?.[0]?.value,
          name: profile.displayName,
          avatarUrl: profile.photos?.[0]?.value
        });
        return done(null, user);
      } catch (err) {
        return done(err, null);
      }
    }
  )
);

passport.use(
  new GitHubStrategy(
    {
      clientID: process.env.GITHUB_CLIENT_ID,
      clientSecret: process.env.GITHUB_CLIENT_SECRET,
      callbackURL: process.env.GITHUB_CALLBACK_URL
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        const user = await findOrCreateFederatedUser({
          provider: 'github',
          providerId: profile.id,
          email: profile.emails?.[0]?.value || null,
          name: profile.displayName || profile.username,
          avatarUrl: profile.photos?.[0]?.value
        });
        return done(null, user);
      } catch (err) {
        return done(err, null);
      }
    }
  )
);

// Passport needs these for the OAuth handshake session, even though our
// actual API auth uses stateless JWTs afterwards.
passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
  try {
    const user = await User.findById(id);
    done(null, user);
  } catch (err) {
    done(err, null);
  }
});

module.exports = passport;
