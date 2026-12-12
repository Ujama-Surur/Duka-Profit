// Standalone admin guard for routes that don't call `protect` first.
// Delegates to the single implementation in ./auth so token checks
// (expiry, deactivated, suspended) and the role rule stay in one place.
const { protect, adminOnly: requireAdminRole } = require('./auth');

const adminOnly = (req, res, next) => {
  protect(req, res, (err) => {
    if (err) return next(err);
    return requireAdminRole(req, res, next);
  });
};

module.exports = { adminOnly };
