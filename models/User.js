const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const UserSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true
    },
    // Not required, because federated (OAuth) users don't have a local password
    password: {
      type: String,
      minlength: 8,
      select: false // never return password by default
    },
    role: {
      type: String,
      enum: ['user', 'admin'],
      default: 'user'
    },
    isEmailVerified: {
      type: Boolean,
      default: false
    },

    // --- Federated login providers ---
    // Example: { google: 'google-user-id', github: 'github-user-id' }
    providers: {
      google: { type: String, default: null },
      github: { type: String, default: null }
    },
    avatarUrl: { type: String, default: null },

    // --- Two-Factor Authentication (TOTP) ---
    twoFactor: {
      enabled: { type: Boolean, default: false },
      secret: { type: String, select: false }, // base32 TOTP secret
      backupCodes: { type: [String], select: false } // hashed one-time recovery codes
    },

    // --- Account state ---
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },

    // --- Password reset / refresh token bookkeeping ---
    passwordResetToken: { type: String, select: false },
    passwordResetExpires: { type: Date, select: false },
    refreshTokenVersion: { type: Number, default: 0 } // bump to invalidate all refresh tokens
  },
  { timestamps: true }
);

// Hash password before saving, only if it changed
UserSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

UserSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password) return false;
  return bcrypt.compare(candidatePassword, this.password);
};

// Strip sensitive fields whenever a user document is serialized
UserSchema.methods.toSafeObject = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.twoFactor?.secret;
  delete obj.twoFactor?.backupCodes;
  delete obj.passwordResetToken;
  delete obj.passwordResetExpires;
  delete obj.__v;
  return obj;
};

module.exports = mongoose.model('User', UserSchema);
