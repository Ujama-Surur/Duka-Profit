const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-discounts';
const { lowestPrice } = require('../utils/discount');
const web = () => import(pathToFileURL(path.join(__dirname, '../../frontend/src/utils/discount.js')));

describe('Bargained prices: rules', () => {
  const p = (extra) => ({ sellingPrice: 1000, costPrice: 700, ...extra });
  test('the product limit counts before the shop limit', () => {
    assert.equal(lowestPrice(p(), 0), 1000);
    assert.equal(lowestPrice(p(), undefined), 1000);
    assert.equal(lowestPrice(p(), 10), 900);
    assert.equal(lowestPrice(p({ maxDiscountPercent: null }), 10), 900);
    assert.equal(lowestPrice(p({ maxDiscountPercent: 20 }), 10), 800);
    assert.equal(lowestPrice(p({ maxDiscountPercent: 0 }), 10), 1000);
  });
  test('never below cost, and never a price that gives the cost away', () => {
    assert.equal(lowestPrice(p(), 30), 700);
    assert.equal(lowestPrice(p(), 31), 1000);
    assert.equal(lowestPrice(p({ sellingPrice: 0 }), 10), 0);
  });
  test('the device and the server work out the same', async () => {
    const w = await web();
    for (let i = 1; i < 3000; i += 7) {
      const product = { sellingPrice: i * 1.37, costPrice: i, maxDiscountPercent: i % 3 ? null : i % 90 };
      assert.equal(w.lowestPrice(product, i % 40), lowestPrice(product, i % 40));
    }
    const item = { sellingPrice: 1000, lowestPrice: 900 };
    assert.ok(w.canBargain(item) && !w.canBargain({ sellingPrice: 1000 }));
    assert.deepEqual([undefined, 900, 1000, 899, 1001, null].map((bargain) => w.bargainOk({ ...item, bargain })), [true, true, true, false, false, false]);
  });
});

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
describe('Bargained prices (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const User = require('../models/User');
  const Product = require('../models/Product');
  const Sale = require('../models/Sale');
  const Worker = require('../models/Worker');
  const Transaction = require('../models/Transaction');
  const { getWorkerResults } = require('../services/workerResults');
  let server, base, shop, n = 0;
  const token = (extra) => jwt.sign({ id: shop._id, ...extra }, process.env.JWT_SECRET);
  const call = async (method, url, data, extra) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token(extra)}` }, body: data && JSON.stringify(data) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const add = (extra) => Product.create({ userId: shop._id, productName: `P${++n}`, costPrice: 1000, sellingPrice: 1350, stock: 10, quantity: 10, unitType: 'pieces', ...extra });
  const pay = (items, extra) => call('POST', '/sales/checkout', { items, paymentMethod: 'cash', ...extra });
  const stockOf = async (p) => (await Product.findById(p._id)).stock;

  before(async () => {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    await Promise.all([Sale.init(), Product.init()]);
    const app = express();
    app.use(express.json());
    // The worker guard looks at the full path
    for (const r of ['sales', 'products', 'auth', 'reports']) app.use(`/api/${r}`, require(`../routes/${r}`));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
    shop = await User.create({ name: 'Deal Shop', email: `deal${Date.now()}@example.com`, password: 'QaTest!2345', licenseStatus: 'active' });
  });
  beforeEach(async () => {
    await Promise.all([Product, Sale, Transaction, Worker].map((m) => m.deleteMany({ userId: shop._id })));
    await User.updateOne({ _id: shop._id }, { maxDiscountPercent: 20 });
  });
  after(async () => {
    if (shop) await Promise.all([Product, Sale, Transaction, Worker].map((m) => m.deleteMany({ userId: shop._id })).concat(User.deleteOne({ _id: shop._id })));
    server?.close();
    await mongoose.disconnect();
  });

  test('a lower price is charged, and the discount and real profit are recorded', async () => {
    const [a, b] = [await add(), await add()];
    const r = await pay([{ productId: a._id, quantity: 2, bargainPrice: 1200 }, { productId: b._id, quantity: 1 }]);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual([r.data.totalAmount, r.data.totalProfit, r.data.discount], [3750, 750, 300]);
    const sale = await Sale.findById(r.data._id).lean();
    assert.deepEqual([sale.revenue, sale.profit], [3750, 750]);
    assert.deepEqual([sale.items[0].unitPrice, sale.items[0].listPrice, sale.items[0].discount], [1200, 1350, 300]);
    assert.equal(sale.items[1].listPrice, undefined);
    const rows = (await call('GET', '/sales')).data;
    assert.deepEqual(rows.map((x) => x.discount || 0).sort((x, y) => x - y), [0, 300]);
    assert.equal(rows.reduce((s, x) => s + x.revenue, 0), 3750);
  });

  test('below the limit is refused and no stock is lost', async () => {
    const [a, b] = [await add(), await add()];
    const r = await pay([{ productId: a._id, quantity: 1 }, { productId: b._id, quantity: 1, bargainPrice: 1079 }]);
    assert.deepEqual([r.status, r.data.code, r.data.lowestPrice], [400, 'PRICE_TOO_LOW', 1080]);
    assert.deepEqual([await stockOf(a), await stockOf(b), await Sale.countDocuments({ userId: shop._id })], [10, 10, 0]);
    assert.equal((await pay([{ productId: b._id, quantity: 1, bargainPrice: 1080 }])).status, 201);
    assert.equal((await pay([{ productId: b._id, quantity: 1, bargainPrice: 0 }])).status, 400);
    assert.equal((await pay([{ productId: b._id, quantity: 1, bargainPrice: -5 }])).status, 400);
  });

  test('without a limit nothing can be lowered, and a price is never raised', async () => {
    await User.updateOne({ _id: shop._id }, { maxDiscountPercent: 0 });
    const a = await add();
    assert.equal((await pay([{ productId: a._id, quantity: 1, bargainPrice: 1349 }])).status, 400);
    const r = await pay([{ productId: a._id, quantity: 1, bargainPrice: 5000, unitPrice: 1 }]);
    assert.deepEqual([r.data.totalAmount, r.data.discount], [1350, undefined]);
  });

  test('an offline sale keeps the price the customer paid, once', async () => {
    const a = await add({ unitType: 'kg' });
    const body = { soldAt: new Date(Date.now() - 60000).toISOString(), offlineSyncId: 'deal-1' };
    const items = [{ productId: a._id, quantity: 0.5, unitPrice: 1200, listPrice: 1350, bargainPrice: 1200 }];
    await User.updateOne({ _id: shop._id }, { maxDiscountPercent: 0 });
    const r = await pay(items, body);
    assert.deepEqual([r.data.totalAmount, r.data.discount], [600, 75]);
    await pay(items, body);
    assert.deepEqual([await Sale.countDocuments({ userId: shop._id }), await stockOf(a)], [1, 9.5]);
  });

  test('worker devices get the lowest price but no cost, and cannot change limits', async () => {
    const a = await add();
    await add({ costPrice: 1300 });
    const list = await call('GET', '/products', null, { mode: 'worker' });
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.map((p) => p.lowestPrice).sort(), [1080, 1350]);
    assert.ok(!JSON.stringify(list.data).toLowerCase().includes('cost'));
    const ok = await call('POST', '/sales/checkout', { items: [{ productId: a._id, quantity: 1, bargainPrice: 1100 }], paymentMethod: 'cash' }, { mode: 'worker' });
    assert.deepEqual([ok.status, ok.data.totalAmount, ok.data.totalProfit], [201, 1100, undefined]);
    assert.equal((await call('PUT', '/auth/profile', { maxDiscountPercent: 90 }, { mode: 'worker' })).status, 403);
    assert.equal((await call('PUT', `/products/${a._id}`, { maxDiscountPercent: 90 }, { mode: 'worker' })).status, 403);
  });

  test('the owner sets the limits; results show who gave discounts', async () => {
    assert.equal((await call('PUT', '/auth/profile', { maxDiscountPercent: 91 })).status, 400);
    assert.equal((await call('PUT', '/auth/profile', { maxDiscountPercent: 5 })).data.user.maxDiscountPercent, 5);
    assert.equal((await call('PUT', '/auth/profile', { storeName: 'X' })).data.user.maxDiscountPercent, 5);
    const made = await call('POST', '/products', { productName: 'Own limit', costPrice: 500, sellingPrice: 1000, quantity: 5, maxDiscountPercent: 25 });
    assert.deepEqual([made.data.maxDiscountPercent, made.data.lowestPrice], [25, 750]);
    const put = (v) => call('PUT', `/products/${made.data._id}`, { maxDiscountPercent: v });
    assert.equal((await put(0)).data.lowestPrice, 1000);
    assert.equal((await call('PUT', `/products/${made.data._id}`, { lowStockThreshold: 3 })).data.maxDiscountPercent, 0);
    assert.equal((await put(null)).data.lowestPrice, 950);
    assert.equal((await put(95)).status, 400);

    const w = await Worker.create({ userId: shop._id, name: 'Aline', nameKey: 'aline', pin: { hash: 'x', salt: 'x', iterations: 1 } });
    const sold = await pay([{ productId: made.data._id, quantity: 2, bargainPrice: 960 }], { workerId: w._id });
    assert.equal(sold.status, 201, JSON.stringify(sold.data));
    const rows = await getWorkerResults(shop._id, { start: new Date(Date.now() - 60000), end: new Date(Date.now() + 60000) });
    const row = rows.find((r) => r.name === 'Aline');
    assert.deepEqual([row.revenue, row.discounts, row.profit], [1920, 80, 920]);
  });
});
