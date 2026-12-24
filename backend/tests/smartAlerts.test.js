const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { getSmartAlerts, findRunningOut, findSlowMoving, compareProfit } = require('../services/smartAlertService');

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const daysAgo = (n) => new Date(now - n * DAY);

describe('Running out soon', () => {
  const product = (over) => ({ _id: 'p', productName: 'Sugar', stock: 20, lowStockThreshold: 10, createdAt: daysAgo(100), ...over });
  const run = (p, recentQuantity, recentSales = 5) =>
    findRunningOut([product(p)], new Map([['p', { recentQuantity, recentSales }]]), now);

  test('warns when the stock lasts 3 days or less at the recent speed', () => {
    assert.equal(run({}, 140)[0].daysLeft, 2);        // 10 a day, 20 left
    assert.equal(run({ stock: 30 }, 140)[0].daysLeft, 3);
    assert.equal(run({ stock: 31 }, 140).length, 0);
  });
  test('too few sales, no stock, or already low on stock: no warning', () => {
    assert.equal(run({}, 140, 2).length, 0);
    assert.equal(run({ stock: 0, lowStockThreshold: 0 }, 140).length, 0);
    assert.equal(run({ stock: 9 }, 140).length, 0);
  });
  test('a new product is measured over its own age, but at least a week', () => {
    assert.equal(run({ createdAt: daysAgo(1) }, 70)[0].daysLeft, 2);
    assert.equal(run({ createdAt: daysAgo(1) }, 20).length, 0);
  });
});

describe('Profit change', () => {
  const week = (profit, count = 10) => ({ profit, count });
  test('reports drops and rises of 10% or more', () => {
    assert.equal(compareProfit(week(880), week(1000)), -12);
    assert.equal(compareProfit(week(1500), week(1000)), 50);
    assert.equal(compareProfit(week(0, 0), week(1000)), -100);
    assert.equal(compareProfit(week(950), week(1000)), null);
  });
  test('says nothing without a meaningful earlier week', () => {
    assert.equal(compareProfit(week(100), week(1000, 4)), null);
    assert.equal(compareProfit(week(100), week(0)), null);
    assert.equal(compareProfit(week(100), week(-50)), null);
  });
});

describe('Not selling', () => {
  const p = { _id: 'p', productName: 'Hat', stock: 4, costPrice: 100, createdAt: daysAgo(40) };
  const otherSold = new Map([['x', {}]]);
  test('lists old stock without sales, but not new, empty or sold products', () => {
    assert.equal(findSlowMoving([p], otherSold, now).length, 1);
    assert.equal(findSlowMoving([{ ...p, createdAt: daysAgo(5) }], otherSold, now).length, 0);
    assert.equal(findSlowMoving([{ ...p, stock: 0 }], otherSold, now).length, 0);
    assert.equal(findSlowMoving([p], new Map([['p', {}]]), now).length, 0);
  });
  test('a shop with no sales at all is not flooded', () => {
    assert.equal(findSlowMoving([p], new Map(), now).length, 0);
  });
});

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
// Everything they create belongs to random users and is deleted afterwards.
describe('Smart alerts (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const Product = require('../models/Product');
  const Sale = require('../models/Sale');
  const User = require('../models/User');
  const users = [];
  let pro, free;

  const sale = (userId, product, quantity, age, extra = {}) => ({
    userId, productId: product._id, quantity, costPriceSnapshot: 50, sellingPriceSnapshot: 100,
    profit: 0, revenue: 0, createdAt: daysAgo(age), ...extra,
  });
  const makeUser = async (licenseStatus) => {
    const u = await User.create({
      name: 'Alert Test', email: `alerts.${new mongoose.Types.ObjectId()}@example.com`, password: 'QaTest!2345', licenseStatus,
    });
    users.push(u._id);
    return u._id;
  };
  const byType = async (id) => Object.fromEntries((await getSmartAlerts(id)).map((a) => [a.type, a]));

  before(async () => { await mongoose.connect(process.env.TEST_MONGODB_URI); });
  after(async () => {
    await Promise.all([Product, Sale].map((m) => m.deleteMany({ userId: { $in: users } })));
    await User.deleteMany({ _id: { $in: users } });
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    pro = await makeUser('active');
    free = await makeUser('unlicensed');
  });

  const fillShop = async (userId) => {
    const [fast, slow] = await Product.create([
      { userId, productName: 'Sugar', costPrice: 50, sellingPrice: 100, stock: 12, createdAt: daysAgo(60) },
      { userId, productName: 'Hat', costPrice: 50, sellingPrice: 100, stock: 40, createdAt: daysAgo(60) },
    ]);
    // Last 7 days: 6 sales of 5. The week before: 6 sales of 10 (one in a basket).
    await Sale.create([
      ...[1, 2, 3, 4, 5, 6].map((d) => sale(userId, fast, 5, d)),
      ...[8, 9, 10, 11, 12].map((d) => sale(userId, fast, 10, d)),
      {
        userId, items: [{ productId: fast._id, quantity: 10, unitPrice: 100, costPrice: 50, subtotal: 1000 }],
        totalAmount: 1000, totalProfit: 500, profit: 500, revenue: 1000, createdAt: daysAgo(13),
      },
      // Ignored below: paid, recent, and voided credit
      sale(userId, fast, 1, 20, { paymentMethod: 'credit', customerName: 'A' }),
      sale(userId, fast, 1, 20, { paymentMethod: 'credit', customerName: 'B', paymentStatus: 'paid' }),
      sale(userId, fast, 1, 20, { paymentMethod: 'credit', customerName: 'C', voidedAt: new Date() }),
    ]);
    return { fast, slow };
  };

  test('works out all alerts from real sales, including basket sales', async () => {
    await fillShop(pro);
    const a = await byType(pro);
    // 90 sold in 14 days = 6.4 a day, 12 left
    assert.deepEqual(a.running_out.items.map((i) => [i.name, i.daysLeft]), [['Sugar', 1]]);
    assert.deepEqual(a.profit_down.params, { percent: 50, current: 1500, previous: 3000 });
    assert.deepEqual(a.slow_moving.items.map((i) => i.name), ['Hat']);
    assert.deepEqual([a.credit_overdue.count, a.credit_overdue.params.amount], [1, 100]);
  });

  test('debts are left out without the Finance feature, and shops never mix', async () => {
    await fillShop(free);
    assert.equal((await byType(free)).credit_overdue, undefined);
    assert.deepEqual(await getSmartAlerts(pro), []);
  });
});
