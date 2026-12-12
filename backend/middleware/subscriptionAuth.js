const { hasAccess, getUserEntitlements } = require('../services/entitlementService');

/**
 * Middleware: Requires that the authenticated user has an active subscription or admin privileges.
 */
const requireActiveSubscription = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.' });
    }

    if (req.user.role === 'admin') {
      return next();
    }

    const entitlements = await getUserEntitlements(req.user._id);
    if (!entitlements.isEntitled) {
      return res.status(403).json({
        code: 'SUBSCRIPTION_EXPIRED',
        status: entitlements.status,
        message: 'Your Duka Profit subscription has expired. Please renew your plan to continue using this feature.',
      });
    }

    req.subscription = entitlements;
    next();
  } catch (err) {
    console.error('requireActiveSubscription error:', err);
    next(err);
  }
};

/**
 * Middleware factory: Requires that the user possesses access to a specific feature entitlement.
 * @param {string|string[]} featureName e.g. 'CHECKOUT', or ['CURRENCY_PROTECTION', 'CHECKOUT']
 *   (an array means ANY of the listed features grants access)
 */
const requireEntitlement = (featureName) => {
  const anyOf = Array.isArray(featureName) ? featureName : [featureName];
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ message: 'Authentication required.' });
      }

      if (req.user.role === 'admin') {
        return next();
      }

      const { entitlements = [] } = (await getUserEntitlements(req.user._id)) || {};
      if (!anyOf.some((f) => entitlements.includes(f))) {
        return res.status(403).json({
          code: 'UPGRADE_REQUIRED',
          feature: anyOf[0],
          message: `This feature (${anyOf[0]}) requires an active Duka Profit subscription. Please upgrade your plan.`,
        });
      }

      next();
    } catch (err) {
      console.error(`requireEntitlement(${featureName}) error:`, err);
      next(err);
    }
  };
};

module.exports = {
  requireActiveSubscription,
  requireEntitlement,
};
