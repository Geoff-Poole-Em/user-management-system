const express = require('express');
const { body } = require('express-validator');
const twoFactorController = require('../controllers/twoFactorController');
const { requireAuth } = require('../middleware/auth');
const { handleValidation } = require('../middleware/validate');

const router = express.Router();

router.use(requireAuth); // all 2FA management requires being logged in

router.post('/setup', twoFactorController.setup2FA);

router.post(
  '/verify',
  [body('code').isLength({ min: 6, max: 6 }).withMessage('Code must be 6 digits')],
  handleValidation,
  twoFactorController.verify2FA
);

router.post('/disable', twoFactorController.disable2FA);

module.exports = router;
