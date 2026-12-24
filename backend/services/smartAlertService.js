const Product = require('../models/Product');
const Sale = require('../models/Sale');
const { getUserEntitlements } = require('./entitlementService');

// Rule-based alerts worked out from the shop's own sales. No AI involved.

const DAY = 24 * 60 * 60 * 1000;

const RULES = {
  salesWindowDays: 14,     // how far back the selling speed is measured
  minObservedDays: 7,      // a brand-new product is averaged over at least this
  minSalesForSpeed: 3,     // fewer sales than this say nothing about speed
  runOutDays: 3,           // warn when the stock lasts this long or less
  profitChangePercent: 10, // smaller week-to-week changes are normal
  minSalesToCompare: 5,    // sales needed in the earlier week to compare with it
  creditOverdueDays: 7,
  slowDays: 30,
};

// Products that will sell out soon at their recent speed. Products already
// under their low-stock threshold are left to the low-stock alert.
function findRunningOut(products, soldByProduct, now) {
  const items = [];
  for (const p of products) {
    const sold = soldByProduct.get(String(p._id));
    if (!sold || sold.recentSales < RULES.minSalesForSpeed) continue;
    if (p.stock <= 0 || p.stock < p.lowStockThreshold) continue;

    const ageDays = p.createdAt ? (now - new Date(p.createdAt)) / DAY : RULES.salesWindowDays;
    const observedDays = Math.min(RULES.salesWindowDays, Math.max(RULES.minObservedDays, ageDays));
    const daysLeft = p.stock / (sold.recentQuantity / observedDays);
    if (daysLeft <= RULES.runOutDays) {
      items.push({ id: p._id, name: p.productName, stock: p.stock, daysLeft: Math.floor(daysLeft) });
    }
  }
  return items.sort((a, b) => a.daysLeft - b.daysLeft || a.stock - b.stock);
}

// Products in stock for the whole period without a single sale
function findSlowMoving(products, soldByProduct, now) {
  // A shop with no sales at all is new or closed: every product would be listed
  if (soldByProduct.size === 0) return [];
  return products
    .filter((p) =>
      p.stock > 0 &&
      p.createdAt && now - new Date(p.createdAt) >= RULES.slowDays * DAY &&
      !soldByProduct.has(String(p._id)))
    .map((p) => ({ id: p._id, name: p.productName, stock: p.stock, value: p.stock * (p.costPrice || 0) }))
    .sort((a, b) => b.value - a.value);
}

// Change in percent between two 7-day periods, or null when not worth telling
function compareProfit(current, previous) {
  if (previous.count < RULES.minSalesToCompare || previous.profit <= 0) return null;
  const change = Math.round(((current.profit - previous.profit) / previous.profit) * 100);
  return Math.abs(change) >= RULES.profitChangePercent ? change : null;
}

// Units and number of sales per product. Checkout sales keep their products in
// items[], single-item sales at the top level: count both.
async function soldPerProduct(userId, now) {
  const recentStart = new Date(now - RULES.salesWindowDays * DAY);
  const rows = await Sale.aggregate([
    { $match: { userId, createdAt: { $gte: new Date(now - RULES.slowDays * DAY) } } },
    { $unwind: { path: '$items', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        productId: { $ifNull: ['$items.productId', '$productId'] },
        quantity: { $ifNull: ['$items.quantity', '$quantity'] },
        recent: { $gte: ['$createdAt', recentStart] },
      },
    },
    { $match: { productId: { $ne: null } } },
    {
      $group: {
        _id: '$productId',
        recentQuantity: { $sum: { $cond: ['$recent', '$quantity', 0] } },
        recentSales: { $sum: { $cond: ['$recent', 1, 0] } },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

async function profitBetween(userId, from, to) {
  const [row] = await Sale.aggregate([
    { $match: { userId, createdAt: { $gte: from, $lt: to } } },
    { $group: { _id: null, profit: { $sum: '$profit' }, count: { $sum: 1 } } },
  ]);
  return { profit: row?.profit || 0, count: row?.count || 0 };
}

async function overdueCredit(userId, now) {
  const [row] = await Sale.aggregate([
    {
      $match: {
        userId,
        paymentMethod: 'credit',
        paymentStatus: 'unpaid',
        createdAt: { $lt: new Date(now - RULES.creditOverdueDays * DAY) },
      },
    },
    { $group: { _id: null, amount: { $sum: { $subtract: ['$revenue', { $ifNull: ['$paidAmount', 0] }] } }, count: { $sum: 1 } } },
  ]);
  return { amount: row?.amount || 0, count: row?.count || 0 };
}

// The app translates by `type` and `params`; `message` is the English text for
// app versions that don't know a type yet. The product rows are called `items`,
// not `products`: those older versions label unknown `products` "Expired".
async function getSmartAlerts(userId, now = Date.now()) {
  const weekAgo = new Date(now - 7 * DAY);
  const [products, sold, thisWeek, lastWeek, credit, access] = await Promise.all([
    Product.find({ userId, isActive: true })
      .select('productName stock lowStockThreshold costPrice createdAt')
      .lean(),
    soldPerProduct(userId, now),
    profitBetween(userId, weekAgo, new Date(now)),
    profitBetween(userId, new Date(now - 14 * DAY), weekAgo),
    overdueCredit(userId, now),
    getUserEntitlements(userId),
  ]);

  const alerts = [];

  const runningOut = findRunningOut(products, sold, now);
  if (runningOut.length > 0) {
    alerts.push({
      type: 'running_out',
      severity: 'warning',
      message: `${runningOut.length} product(s) may sell out within ${RULES.runOutDays} days`,
      count: runningOut.length,
      params: { n: runningOut.length, days: RULES.runOutDays },
      items: runningOut,
    });
  }

  const change = compareProfit(thisWeek, lastWeek);
  if (change !== null) {
    const percent = Math.abs(change);
    alerts.push({
      type: change < 0 ? 'profit_down' : 'profit_up',
      severity: change < 0 ? 'warning' : 'info',
      message: `Profit is ${change < 0 ? 'down' : 'up'} ${percent}% in the last 7 days compared with the 7 days before`,
      params: { percent, current: thisWeek.profit, previous: lastWeek.profit },
    });
  }

  // Debts are managed on the Finance page, so only for plans that include it
  if (credit.count > 0 && access.entitlements.includes('FINANCE')) {
    alerts.push({
      type: 'credit_overdue',
      severity: 'warning',
      message: `${credit.count} credit sale(s) unpaid for more than ${RULES.creditOverdueDays} days`,
      count: credit.count,
      params: { n: credit.count, days: RULES.creditOverdueDays, amount: credit.amount },
    });
  }

  const slow = findSlowMoving(products, sold, now);
  if (slow.length > 0) {
    alerts.push({
      type: 'slow_moving',
      severity: 'info',
      message: `${slow.length} product(s) in stock with no sales in ${RULES.slowDays} days`,
      count: slow.length,
      params: { n: slow.length, days: RULES.slowDays },
      items: slow,
    });
  }

  return alerts;
}

module.exports = { getSmartAlerts, findRunningOut, findSlowMoving, compareProfit, RULES };
