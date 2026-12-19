const express = require('express');
const { body } = require('express-validator');
const userController = require('../controllers/userController');
const { requireAuth, requireRole, requireSelfOrAdmin } = require('../middleware/auth');
const { handleValidation } = require('../middleware/validate');

const router = express.Router();

router.use(requireAuth); // every route below requires a valid access token

router.get('/me', userController.getMe);

router.get('/', requireRole('admin'), userController.listUsers);

router.post(
  '/',
  requireRole('admin'),
  [
    body('name').trim().notEmpty().withMessage('Name is required'),
    body('email').isEmail().withMessage('Valid email is required').normalizeEmail(),
    body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
    body('role').optional().isIn(['user', 'admin']).withMessage('Role must be user or admin')
  ],
  handleValidation,
  userController.createUser
);

router.get('/:id', requireSelfOrAdmin('id'), userController.getUser);

router.patch(
  '/:id',
  requireSelfOrAdmin('id'),
  [
    body('email').optional().isEmail().withMessage('Valid email is required').normalizeEmail(),
    body('password').optional().isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
    body('role').optional().isIn(['user', 'admin']),
    body('isActive').optional().isBoolean()
  ],
  handleValidation,
  userController.updateUser
);

router.delete('/:id', requireSelfOrAdmin('id'), userController.deleteUser);

module.exports = router;
