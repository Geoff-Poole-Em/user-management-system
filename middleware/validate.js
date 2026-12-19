const { validationResult } = require('express-validator');

// Runs after express-validator check chains; returns 422 with details if any failed.
function handleValidation(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ errors: errors.array() });
  }
  next();
}

module.exports = { handleValidation };
