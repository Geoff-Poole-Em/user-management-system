const User = require('../models/User');

// POST /api/users  (admin only)
// Lets an admin create a user directly with a chosen role, bypassing self-registration.
async function createUser(req, res) {
  try {
    const { name, email, password, role } = req.body;

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(409).json({ error: 'Email is already registered' });
    }

    const user = await User.create({
      name,
      email,
      password,
      role: role === 'admin' ? 'admin' : 'user',
      isEmailVerified: true // created directly by an admin, so treat as verified
    });

    return res.status(201).json({ user: user.toSafeObject() });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Email is already in use' });
    }
    return res.status(500).json({ error: 'Failed to create user', details: err.message });
  }
}

// GET /api/users  (admin only)
async function listUsers(req, res) {
  try {
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(parseInt(req.query.limit) || 20, 100);
    const skip = (page - 1) * limit;
    const search = (req.query.search || '').trim();

    const filter = search
      ? {
          $or: [
            { name: { $regex: search, $options: 'i' } },
            { email: { $regex: search, $options: 'i' } }
          ]
        }
      : {};

    const [users, total] = await Promise.all([
      User.find(filter).skip(skip).limit(limit).sort({ createdAt: -1 }),
      User.countDocuments(filter)
    ]);

    return res.json({
      users: users.map((u) => u.toSafeObject()),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) }
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to list users', details: err.message });
  }
}

// GET /api/users/:id  (self or admin)
async function getUser(req, res) {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json({ user: user.toSafeObject() });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch user', details: err.message });
  }
}

// PATCH /api/users/:id  (self or admin)
// Regular users can update name/email/password.
// Only admins can change role or isActive.
async function updateUser(req, res) {
  try {
    const user = await User.findById(req.params.id).select('+password');
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { name, email, password, role, isActive } = req.body;

    if (name !== undefined) user.name = name;
    if (email !== undefined) user.email = email;
    if (password !== undefined) user.password = password; // will be hashed by pre-save hook

    if (req.user.role === 'admin') {
      if (role !== undefined) user.role = role;
      if (isActive !== undefined) user.isActive = isActive;
    }

    await user.save();
    return res.json({ user: user.toSafeObject() });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Email is already in use' });
    }
    return res.status(500).json({ error: 'Failed to update user', details: err.message });
  }
}

// DELETE /api/users/:id  (self or admin)
async function deleteUser(req, res) {
  try {
    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json({ message: 'User deleted successfully' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete user', details: err.message });
  }
}

// GET /api/users/me  (current authenticated user)
async function getMe(req, res) {
  return res.json({ user: req.user.toSafeObject() });
}

module.exports = { createUser, listUsers, getUser, updateUser, deleteUser, getMe };
