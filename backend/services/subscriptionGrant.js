const Subscription = require('../models/Subscription');
const User = require('../models/User');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Give a user paid plan time, used by both online (Flutterwave) and manual
 * (MoMo receipt) payments.
 *
 * Paid time is added on top of the user's current PAID subscription if one is
 * still running (early renewal keeps the remaining days). The free-tier
 * record (source DEFAULT_FREE, ~10 years long) and trials are never extended,
 * otherwise a single payment would turn into years of Pro.
 *
 * @returns {Promise<{ subscription, action: 'SUBSCRIPTION_RENEWED'|'SUBSCRIPTION_ACTIVATED' }>}
 */
async function grantPaidSubscription({ userId, planId, durationDays, provider, paymentId = null, source = 'PAYMENT' }) {
  const now = new Date();
  const days = durationDays || 30;

  const current = await Subscription.findOne({
    userId,
    source: { $in: ['PAYMENT', 'ADMIN', 'LEGACY_LICENSE'] },
    status: { $in: ['ACTIVE', 'EXPIRING_SOON'] },
    endDate: { $gt: now },
  }).sort({ endDate: -1 });

  let subscription;
  let action;
  if (current) {
    current.endDate = new Date(current.endDate.getTime() + days * DAY_MS);
    current.planId = planId;
    current.status = 'ACTIVE';
    if (paymentId) current.currentPaymentId = paymentId;
    current.source = source;
    await current.save();
    subscription = current;
    action = 'SUBSCRIPTION_RENEWED';
  } else {
    subscription = await Subscription.create({
      userId,
      planId,
      status: 'ACTIVE',
      startDate: now,
      endDate: new Date(now.getTime() + days * DAY_MS),
      currentPaymentId: paymentId,
      source,
      provider,
    });
    action = 'SUBSCRIPTION_ACTIVATED';
  }

  // The free-tier record is kept: entitlementService prefers the valid paid
  // subscription, and falls back to free features when paid time runs out.
  await User.findByIdAndUpdate(userId, {
    currentSubscription: subscription._id,
    subscriptionStatus: 'ACTIVE',
  });

  return { subscription, action };
}

module.exports = { grantPaidSubscription };
