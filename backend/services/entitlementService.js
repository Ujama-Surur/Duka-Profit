const Subscription = require('../models/Subscription');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const User = require('../models/User');

const ALL_FEATURES = [
  'PRODUCTS',
  'BASIC_INVENTORY',
  'SALES',
  'CHECKOUT',
  'STOCK_IN',
  'BARCODE',
  'PROFIT_REPORTS',
  'FINANCE',
  'EXPORT',
  'MULTI_USER',
  'ADVANCED_REPORTS',
  'CLOUD_BACKUP',
  'CURRENCY_PROTECTION',
];

const DEFAULT_FREE_FEATURES = ['PRODUCTS', 'BASIC_INVENTORY', 'SALES'];

/**
 * Get active subscription and resolved entitlements for a user.
 * Admins receive ALL_FEATURES unconditionally.
 * Legacy users with licenseStatus === 'active' receive full access for backward compatibility.
 */
async function getUserEntitlements(userId) {
  const user = await User.findById(userId).lean();
  if (!user) {
    return {
      status: 'UNAUTHORIZED',
      plan: null,
      entitlements: [],
      daysRemaining: 0,
      isEntitled: false,
    };
  }

  // Administrators always have full system access
  if (user.role === 'admin') {
    return {
      status: 'ACTIVE',
      plan: {
        name: 'Administrator VIP',
        slug: 'admin',
        features: ALL_FEATURES,
      },
      entitlements: ALL_FEATURES,
      daysRemaining: 9999,
      isEntitled: true,
      isAdmin: true,
    };
  }

  // Pick the subscription that should govern access. A user can hold several
  // (the long-lived free record, a trial, paid periods), so "most recently
  // created" is not reliable: prefer a currently valid one with the most
  // features (paid > free), latest end date first; otherwise the latest one.
  const subscriptions = await Subscription.find({ userId })
    .sort({ createdAt: -1 })
    .populate('planId');
  const valid = subscriptions
    .filter((s) => s.planId && s.isEntitled())
    .sort(
      (a, b) =>
        (b.planId.features || []).length - (a.planId.features || []).length ||
        new Date(b.endDate) - new Date(a.endDate)
    );
  const subscription = valid[0] || subscriptions[0] || null;

  if (subscription && subscription.planId) {
    const isEntitled = subscription.isEntitled();
    const dynamicStatus = subscription.calculateStatus();
    const daysRemaining = subscription.getDaysRemaining();

    if (isEntitled) {
      const planFeatures = subscription.planId.features || [];
      return {
        status: dynamicStatus,
        subscriptionId: subscription._id,
        plan: {
          name: subscription.planId.name,
          slug: subscription.planId.slug,
          price: subscription.planId.price,
          currency: subscription.planId.currency,
          durationDays: subscription.planId.durationDays,
        },
        startDate: subscription.startDate,
        endDate: subscription.endDate,
        source: subscription.source,
        daysRemaining,
        entitlements: planFeatures,
        isEntitled: true,
      };
    }

    // Expired subscription -> fall back to Free features
    return {
      status: dynamicStatus, // 'EXPIRED'
      subscriptionId: subscription._id,
      plan: {
        name: subscription.planId.name,
        slug: subscription.planId.slug,
      },
      startDate: subscription.startDate,
      endDate: subscription.endDate,
      source: subscription.source,
      daysRemaining: 0,
      entitlements: DEFAULT_FREE_FEATURES,
      isEntitled: false,
    };
  }

  // Check backward compatibility: does the user have a legacy active license?
  if (user.licenseStatus === 'active') {
    return {
      status: 'ACTIVE',
      plan: {
        name: 'Legacy License Access',
        slug: 'legacy_license',
      },
      source: 'LEGACY_LICENSE',
      daysRemaining: 365,
      entitlements: [
        'PRODUCTS',
        'BASIC_INVENTORY',
        'SALES',
        'CHECKOUT',
        'STOCK_IN',
        'BARCODE',
        'PROFIT_REPORTS',
        'FINANCE',
        'EXPORT',
        'CURRENCY_PROTECTION',
      ],
      isEntitled: true,
    };
  }

  // Default to free tier
  return {
    status: 'FREE_TIER',
    plan: {
      name: 'Free Starter',
      slug: 'free',
    },
    daysRemaining: 0,
    entitlements: DEFAULT_FREE_FEATURES,
    isEntitled: true,
  };
}

/**
 * Check if a specific user has entitlement for a given feature.
 */
async function hasAccess(userId, featureName) {
  const result = await getUserEntitlements(userId);
  if (!result || !result.entitlements) return false;
  return result.entitlements.includes(featureName);
}

// Free plan: "Up to 30 products". Paid plans (identified by the CHECKOUT
// entitlement, same rule as the frontend) and admins are unlimited.
const FREE_PRODUCT_LIMIT = 30;

/**
 * How many more active products this user may create, or Infinity.
 */
async function getRemainingProductSlots(user) {
  if (user.role === 'admin') return Infinity;
  const { entitlements = [] } = (await getUserEntitlements(user._id)) || {};
  if (entitlements.includes('CHECKOUT')) return Infinity;
  const Product = require('../models/Product');
  const count = await Product.countDocuments({ userId: user._id, isActive: true });
  return Math.max(0, FREE_PRODUCT_LIMIT - count);
}

module.exports = {
  FREE_PRODUCT_LIMIT,
  getRemainingProductSlots,
  hasAccess,
  getUserEntitlements,
  ALL_FEATURES,
  DEFAULT_FREE_FEATURES,
};
