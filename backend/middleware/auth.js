const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { workerModeGuard } = require('./workerMode');

const protect = async (req, res, next) => {
  try {
    let token;

    if (req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({ message: 'Access denied. No token provided.' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-password');

    if (!user) {
      return res.status(401).json({ message: 'Token invalid. User not found.' });
    }

    if (!user.isActive) {
      return res.status(401).json({ message: 'Account has been deactivated.' });
    }

    // Tokens issued before the password was last changed or reset are dead,
    // so a stolen token stops working once the owner changes the password.
    if (user.passwordChangedAt && decoded.iat * 1000 < user.passwordChangedAt.getTime()) {
      return res.status(401).json({ message: 'Session expired. Please login again.' });
    }

    if (user.licenseStatus === 'suspended') {
      return res.status(403).json({ message: 'License suspended. Please contact support.' });
    }

    req.user = user;
    // A device locked for workers holds a limited token
    if (decoded.mode === 'worker') return workerModeGuard(req, res, next);
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Session expired. Please login again.' });
    }
    if (err.name === 'JsonWebTokenError') {
      return res.status(401).json({ message: 'Invalid token.' });
    }
    next(err);
  }
};

const adminOnly = async (req, res, next) => {
  try {
    // Role is the only source of admin rights (no email-based bypass)
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Access denied. Admin privileges required.' });
    }
    next();
  } catch (err) {
    next(err);
  }
};

module.exports = { protect, adminOnly };