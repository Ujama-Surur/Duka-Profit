const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const service = require('../services/exchangeRateService');
const { roundRepriced, computeRepricedValue } = service;

const move = (product, oldRate, newRate, roundingRule = '100') =>
  computeRepricedValue(product, { pair: 'USD/SSP', oldRate, newRate, roundingRule });

describe('Selling prices follow the exchange rate', () => {
  test('a price moves by the same percentage as the rate', () => {
    assert.equal(move({ sellingPrice: 80000, costPrice: 70000 }, 4000, 4400).price, 88000);
    assert.equal(move({ sellingPrice: 80000, costPrice: 60000 }, 4000, 3600).price, 72000);
  });

  test('uses the shop rounding step, but not one too coarse for a cheap product', () => {
    assert.equal(roundRepriced(88049, '100'), 88000);
    assert.equal(roundRepriced(88050, '100'), 88100);
    assert.equal(roundRepriced(52.9, '100'), 55); // not 100
    assert.equal(roundRepriced(1.523, 'none'), 1.52);
    assert.equal(roundRepriced(0, '100'), 0);
    assert.equal(roundRepriced(NaN, '100'), 0);
  });

  test('rounding never moves a price the opposite way to the rate', () => {
    assert.equal(move({ sellingPrice: 1234, costPrice: 0 }, 4000, 4010).price, 1234);
    assert.equal(move({ sellingPrice: 1260, costPrice: 0 }, 4000, 3990).price, 1260);
  });

  test('many small changes do not add up rounding, and reverting restores the price', () => {
    let product = { sellingPrice: 700, costPrice: 0 };
    let rate = 1000;
    const step = (next) => {
      const r = move(product, rate, next);
      product = { ...product, sellingPrice: r.price, rateAnchor: r.rateAnchor };
      rate = next;
    };
    for (let next = 1010; next <= 2000; next += 10) step(next);
    assert.equal(product.sellingPrice, 1400);
    step(1000);
    assert.equal(product.sellingPrice, 700);
  });

  test('a manually edited price becomes the new starting point', () => {
    const product = {
      sellingPrice: 10000, costPrice: 0,
      rateAnchor: { pair: 'USD/SSP', foreignPrice: 2, localPrice: 8000 },
    };
    assert.equal(move(product, 4000, 4400).price, 11000);
  });

  test('a price is held instead of falling to or below cost', () => {
    const r = move({ sellingPrice: 80000, costPrice: 75000 }, 4000, 3600);
    assert.deepEqual([r.price, r.held], [80000, true]);
  });

  test('no price, or no usable rate, moves nothing', () => {
    assert.equal(move({ sellingPrice: 0 }, 4000, 4400), null);
    for (const bad of [0, -5, null, undefined, NaN]) {
      assert.equal(move({ sellingPrice: 100 }, bad, 4400), null);
      assert.equal(move({ sellingPrice: 100 }, 4000, bad), null);
    }
  });

  test('zero, negative, blank and text rates are refused before anything is saved', async () => {
    for (const rate of [0, -1, '', null, undefined, 'abc', '12abc', Infinity]) {
      await assert.rejects(service.saveRate('x', { rate }), /positive number/);
    }
    await assert.rejects(
      service.saveRate('x', { baseCurrency: 'USD', targetCurrency: 'USD', rate: 2 }),
      /two different currencies/
    );
  });
});

describe('Stock orders approved after a rate change', () => {
  const { repriceOrderLine } = service;
  const at = (rate, pair = 'USD/SSP') => ({ pair, rate });
  const line = { sellingPrice: 100000, buyingPrice: 80000 };
  const price = (item, orderRate, currentRate) =>
    repriceOrderLine(item, { orderRate, currentRate, roundingRule: '100' });

  test('the price entered on the order moves with the rate', () => {
    assert.deepEqual(price(line, at(4000), at(4400)), { price: 110000, held: false });
  });
  test('an unchanged rate, a missing rate or another currency keeps the entered price', () => {
    for (const [a, b] of [[at(4000), at(4000)], [at(null), at(4400)], [at(4000), at(null)], [at(4000), at(1300, 'USD/RWF')]]) {
      assert.deepEqual(price(line, a, b), { price: 100000, held: false });
    }
  });
  test('a price is held instead of falling to the new buying price', () => {
    assert.deepEqual(price({ sellingPrice: 5000, buyingPrice: 4750 }, at(4000), at(3600)), { price: 5000, held: true });
  });
});

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
// Everything they create belongs to random user ids and is deleted afterwards.
describe('Bulk rate update (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const Product = require('../models/Product');
  const ExchangeRate = require('../models/ExchangeRate');
  const CurrencySettings = require('../models/CurrencySettings');
  const PriceChangeHistory = require('../models/PriceChangeHistory');
  const models = [Product, ExchangeRate, CurrencySettings, PriceChangeHistory];
  const users = [];
  let shop, other;

  before(async () => {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    await Promise.all(models.map(m => m.init()));
  });
  after(async () => {
    await Promise.all(models.map(m => m.deleteMany({ userId: { $in: users } })));
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    shop = new mongoose.Types.ObjectId();
    other = new mongoose.Types.ObjectId();
    users.push(shop, other);
    await service.saveRate(shop, { rate: 4000 });
    await service.saveRate(other, { rate: 4000 });
    await Product.create([
      { userId: shop, productName: 'Fixed', costPrice: 700, sellingPrice: 1000 },
      { userId: shop, productName: 'Linked', costPrice: 80000, sellingPrice: 100000, baseCost: 20, currency: 'USD', pricingMode: 'currency_linked' },
      { userId: shop, productName: 'Tight', costPrice: 9500, sellingPrice: 10000 },
      { userId: shop, productName: 'Unpriced' },
      { userId: other, productName: 'Other shop', costPrice: 700, sellingPrice: 1000 },
    ]);
  });
  const prices = async (id) => Object.fromEntries(
    (await Product.find({ userId: id }).lean()).map(p => [p.productName, p.sellingPrice])
  );
  const startPrices = { Fixed: 1000, Linked: 100000, Tight: 10000, Unpriced: 0 };

  test('one rate change moves every product of that shop only, with history', async () => {
    const r = await service.saveRate(shop, { rate: 4400 });
    assert.deepEqual([r.pricesUpdatedCount, r.pricesHeldCount], [3, 0]);
    assert.deepEqual(await prices(shop), { Fixed: 1100, Linked: 110000, Tight: 11000, Unpriced: 0 });
    assert.deepEqual(await prices(other), { 'Other shop': 1000 });

    const linked = await Product.findOne({ userId: shop, productName: 'Linked' });
    assert.equal(linked.currentReplacementCost, 88000);
    assert.equal(linked.costPrice, 80000, 'what was paid for stock is not rewritten');
    assert.equal(linked.priceReviewRequired, false);

    const history = await PriceChangeHistory.find({ userId: shop }).lean();
    assert.equal(history.length, 3);
    assert.ok(history.every(h => h.exchangeRate === 4400 && h.currencyPair === 'USD/SSP'));
    assert.equal(await ExchangeRate.countDocuments({ userId: shop, status: 'active' }), 1);
  });

  test('a fall holds prices that would reach cost and flags them', async () => {
    const r = await service.saveRate(shop, { rate: 3600 });
    assert.equal(r.pricesHeldCount, 1);
    assert.deepEqual(await prices(shop), { Fixed: 900, Linked: 90000, Tight: 10000, Unpriced: 0 });
    const review = await service.getProductsForReview(shop);
    assert.deepEqual(review.map(p => p.productName), ['Tight']);
  });

  test('saving the same rate again changes no price', async () => {
    const r = await service.saveRate(shop, { rate: 4000 });
    assert.equal(r.pricesUpdatedCount, 0);
    assert.deepEqual(await prices(shop), startPrices);
  });

  test('two rate changes at the same moment end consistent', async () => {
    await Promise.all([service.saveRate(shop, { rate: 4400 }), service.saveRate(shop, { rate: 5000 })]);
    const active = await ExchangeRate.find({ userId: shop, status: 'active' });
    assert.equal(active.length, 1);
    assert.equal((await prices(shop)).Linked, 100000 * active[0].rate / 4000);
  });

  // Same failure, with transactions and on a standalone MongoDB without them
  for (const mode of ['transaction', 'standalone']) {
    test(`a failure part-way leaves rate, prices and history untouched (${mode})`, async (t) => {
      if (mode === 'standalone') {
        t.mock.method(mongoose.connection, 'transaction', async () => {
          throw Object.assign(new Error('Transaction numbers are only allowed on a replica set member or mongos'), { code: 20 });
        });
      }
      const snapshot = async () => JSON.stringify([
        await Product.find({ userId: shop }).select('-updatedAt').sort('_id').lean(),
        (await ExchangeRate.find({ userId: shop }).lean()).map(r => [r.rate, r.status]),
        await PriceChangeHistory.countDocuments({ userId: shop }),
      ]);
      const initial = await snapshot();
      const mock = t.mock.method(PriceChangeHistory, 'insertMany', async () => { throw new Error('disk full'); });
      await assert.rejects(service.saveRate(shop, { rate: 4400 }), /disk full/);
      assert.equal(await snapshot(), initial);

      mock.mock.restore();
      await service.saveRate(shop, { rate: 4400 });
      assert.equal((await prices(shop)).Linked, 110000);
    });
  }

  // Runs the real approval route with a stand-in for the web server
  const approve = async (order) => {
    const router = require('../routes/orders');
    const handler = router.stack.find(l => l.route?.path === '/:id/approve').route.stack[0].handle;
    let status = 200;
    let body;
    await handler(
      { params: { id: String(order._id) }, user: { _id: shop }, app: { get: () => null } },
      { status(s) { status = s; return this; }, json(b) { body = b; } },
      (err) => { throw err; }
    );
    assert.equal(status, 200, JSON.stringify(body));
  };

  for (const recorded of [true, false]) {
    test(`approving an old order keeps the price at today's rate (rate ${recorded ? 'recorded' : 'looked up by date'})`, async () => {
      const Order = require('../models/Order');
      const Transaction = require('../models/Transaction');
      const p = await Product.findOne({ userId: shop, productName: 'Linked' });
      const order = await Order.create({
        userId: shop,
        shopRate: recorded ? await service.getShopRate(shop) : undefined,
        items: [{ product: p._id, productName: p.productName, quantity: 5, buyingPrice: 80000, sellingPrice: 100000 }],
      });
      try {
        await service.saveRate(shop, { rate: 4400 });
        await approve(order);
        const after = await Product.findById(p._id);
        assert.deepEqual([after.sellingPrice, after.stock], [110000, 5]);
        assert.equal((await Order.findById(order._id)).items[0].sellingPrice, 100000, 'the order keeps what was entered');
      } finally {
        await Order.deleteMany({ userId: shop });
        await Transaction.deleteMany({ userId: shop });
      }
    });
  }

  test('a large catalogue updates in one go', async () => {
    await Product.insertMany(Array.from({ length: 1500 }, (_, i) => ({
      userId: shop, productName: `P${i}`, costPrice: 700, sellingPrice: 1000,
    })));
    const started = Date.now();
    const r = await service.saveRate(shop, { rate: 4400 });
    assert.equal(r.pricesUpdatedCount, 1503);
    assert.equal(await Product.countDocuments({ userId: shop, sellingPrice: 1100 }), 1501);
    console.log(`1503 products in ${Date.now() - started} ms`);
  });
});
