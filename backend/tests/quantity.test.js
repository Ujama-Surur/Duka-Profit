const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-quantities';
const q = require('../utils/quantity');

describe('Part quantities: rules', () => {
  test('weight, volume and length can be split; things that are counted cannot', () => {
    for (const u of ['kg', 'Kilogram', ' KG ', 'Liter', 'litre', 'Meter', 'ikiro', 'lita']) assert.ok(q.sellsInParts(u), u);
    for (const u of ['pieces', 'Box', 'Whole Sack', 'pack', '', undefined, 'kgx']) assert.ok(!q.sellsInParts(u), String(u));
  });
  test('part lines cost an amount that can be paid; whole lines are exact', () => {
    assert.equal(q.lineTotal(1500, 0.5, 'RWF'), 750);
    assert.equal(q.lineTotal(1000, 0.333, 'RWF'), 333);
    assert.equal(q.lineTotal(1350, 0.75, 'SSP'), 1013); // 1012.5
    assert.equal(q.lineTotal(2.99, 0.5, 'USD'), 1.5);
    assert.equal(q.lineTotal(12.5, 3, 'RWF'), 37.5); // as before
    assert.equal(q.lineTotal(40, 0.001, 'RWF'), 1); // never free
    assert.equal(q.lineTotal(0, 0.5, 'RWF'), 0);
  });
  test('the device and the server work out the same', async () => {
    const web = await import(pathToFileURL(path.join(__dirname, '../../frontend/src/utils/quantity.js')));
    for (const unit of ['kg', 'Kilogram', 'g', 'L', 'ml', 'm', 'mètre', 'ibiro', 'box', 'pieces', 'sack']) {
      assert.equal(web.sellsInParts(unit), q.sellsInParts(unit), unit);
    }
    for (const currency of ['RWF', 'SSP', 'USD', undefined]) {
      for (let i = 1; i < 4000; i += 7) {
        const [price, qty] = [(i * 37) % 9973 / 4, i / 1000];
        assert.equal(web.lineTotal(price, qty, currency || null), q.lineTotal(price, qty, currency), `${price} x ${qty} ${currency}`);
        assert.equal(web.toQty(qty * 3.3333), q.toQty(qty * 3.3333));
      }
    }
    assert.equal(web.readQty('0.5', 'kg'), 0.5);
    for (const [text, unit] of [['0.5', 'pieces'], ['', 'kg'], ['0', 'kg'], ['.', 'kg'], ['abc', 'kg']]) assert.equal(web.readQty(text, unit), null, text);
    assert.deepEqual([web.qtyText(0.5, 'Kilogram'), web.qtyText(2, 'Liter'), web.qtyText(1.5, 'ibiro'), web.qtyText(3, 'Box')], ['0.5 kg', '2 L', '1.5 ibiro', '3']);
    assert.equal(web.itemCount([{ quantity: 1.5, unitType: 'kg' }, { quantity: 3, unitType: 'box' }]), 4);
  });
});

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
describe('Part quantities (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const User = require('../models/User');
  const Product = require('../models/Product');
  const Sale = require('../models/Sale');
  const Transaction = require('../models/Transaction');
  const Order = require('../models/Order');
  let server, base, shop, headers, n = 0;

  const call = async (method, url, data) => {
    const res = await fetch(base + url, { method, headers, body: data && JSON.stringify(data) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const add = (extra) => Product.create({ userId: shop._id, productName: `P${++n}`, costPrice: 1000, sellingPrice: 1500, stock: 10, quantity: 10, unitType: 'kg', ...extra });
  const stockOf = async (p) => (await Product.findById(p._id)).stock;

  before(async () => {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    await Promise.all([Sale.init(), Product.init()]);
    const app = express();
    app.use(express.json());
    for (const r of ['sales', 'products', 'orders', 'reports', 'dashboard']) app.use(`/${r}`, require(`../routes/${r}`));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    shop = await User.create({ name: 'Qty Shop', storeName: 'Qty Shop', email: `qty${Date.now()}@example.com`, password: 'QaTest!2345', licenseStatus: 'active' });
    headers = { 'content-type': 'application/json', authorization: `Bearer ${jwt.sign({ id: shop._id }, process.env.JWT_SECRET)}` };
  });
  beforeEach(() => Promise.all([Product, Sale, Transaction, Order].map((m) => m.deleteMany({ userId: shop._id }))));
  after(async () => {
    if (shop) await Promise.all([Product, Sale, Transaction, Order].map((m) => m.deleteMany({ userId: shop._id })).concat(User.deleteOne({ _id: shop._id })));
    server?.close();
    await mongoose.disconnect();
  });

  test('single sale of 0.5 kg: stock, revenue, profit, finance, then cancelled', async () => {
    const p = await add();
    const r = await call('POST', '/sales', { productId: p._id, quantity: 0.5 });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual([r.data.quantity, r.data.revenue, r.data.profit, r.data.remainingStock], [0.5, 750, 250, 9.5]);
    assert.equal((await Transaction.findOne({ userId: shop._id })).amount, 750);
    const [row] = (await call('GET', '/sales')).data;
    assert.deepEqual([row.quantity, row.unitType], [0.5, 'kg']);
    assert.equal((await call('DELETE', `/sales/${r.data._id}`)).status, 200);
    assert.equal(await stockOf(p), 10);
  });

  test('stock does not drift, and the last 0.1 can be sold', async () => {
    const p = await add({ stock: 1, quantity: 1 });
    for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/sales', { productId: p._id, quantity: 0.1 })).status, 201, `sale ${i + 1}`);
    assert.equal(await stockOf(p), 0);
    assert.equal((await call('POST', '/sales', { productId: p._id, quantity: 0.001 })).status, 400);
    // at once: 1 kg, 20 people want 0.1
    await Product.updateOne({ _id: p._id }, { $set: { stock: 1 } });
    const all = await Promise.all(Array.from({ length: 20 }, () => call('POST', '/sales', { productId: p._id, quantity: 0.1 })));
    assert.equal(all.filter((x) => x.status === 201).length, 10);
    assert.equal(await stockOf(p), 0);
  });

  test('checkout: mixed cart, rounded line, reports and dashboard agree; rollback', async () => {
    const rice = await add({ sellingPrice: 1350 });
    const soap = await add({ unitType: 'pieces', costPrice: 200, sellingPrice: 300 });
    const r = await call('POST', '/sales/checkout', { items: [{ productId: rice._id, quantity: 0.75 }, { productId: soap._id, quantity: 2 }] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual([r.data.totalAmount, r.data.totalProfit, r.data.items[0].subtotal, r.data.items[0].unitType], [1613, 463, 1013, 'kg']);
    const { summary } = (await call('GET', '/reports?period=week')).data;
    assert.deepEqual([summary.totalRevenue, summary.totalProfit], [1613, 463]);
    const listed = (await call('GET', '/sales')).data;
    assert.equal(listed.reduce((s, x) => s + x.profit, 0), 463);
    const dash = await call('GET', '/dashboard');
    assert.equal(dash.status, 200);
    assert.deepEqual(dash.data.stats.bestProduct, { name: rice.productName, profit: 263, sold: 0.75 }); // 1013 - 750
    const bad = await call('POST', '/sales/checkout', { items: [{ productId: rice._id, quantity: 0.25 }, { productId: soap._id, quantity: 99 }] });
    assert.equal(bad.status, 400);
    assert.equal(await stockOf(rice), 9.25);
  });

  test('half a phone is refused everywhere, and bad numbers too', async () => {
    const phone = await add({ unitType: 'pieces' });
    const rice = await add();
    const id = phone._id;
    const tries = [
      ['POST', '/sales', { productId: id, quantity: 0.5 }],
      ['POST', '/sales/checkout', { items: [{ productId: id, quantity: 1.5 }] }],
      ['PATCH', `/products/${id}/adjust-stock`, { delta: 0.5 }],
      ['PUT', `/products/${id}`, { stock: 2.5 }],
      ['POST', '/products', { productName: 'Half', costPrice: 1, sellingPrice: 2, stock: 1.5 }],
      ['POST', '/orders', { items: [{ product: id, productName: 'x', quantity: 1.5, buyingPrice: 1, sellingPrice: 2 }] }],
      ...[0, -1, 'abc', null, 0.0001].map((quantity) => ['POST', '/sales', { productId: rice._id, quantity }]),
    ];
    for (const [m, u, d] of tries) assert.equal((await call(m, u, d)).status, 400, `${u} ${JSON.stringify(d)}`);
    assert.deepEqual([await stockOf(phone), await stockOf(rice)], [10, 10]);
    assert.match((await call(...tries[0])).data.message, /whole pieces/);
  });

  test('stock in, product edit, unit change and orders take parts', async () => {
    const p = await add();
    assert.equal((await call('PATCH', `/products/${p._id}/adjust-stock`, { delta: 2.25 })).data.stock, 12.25);
    assert.equal((await call('PATCH', `/products/${p._id}/adjust-stock`, { delta: -0.05 })).data.stock, 12.2);
    const edited = await call('PUT', `/products/${p._id}`, { stock: 12.3, stockBefore: 12.2 });
    assert.deepEqual([edited.status, edited.data.stock], [200, 12.3]);
    assert.equal((await call('PUT', `/products/${p._id}`, { unitType: 'pieces' })).status, 400); // 12.3 pieces
    const order = await call('POST', '/orders', { items: [{ product: p._id, productName: p.productName, quantity: 25.5, buyingPrice: 1100, sellingPrice: 1600, barcode: '$x' }] });
    assert.equal(order.status, 201, JSON.stringify(order.data));
    assert.equal(order.data.totalBuyingCost, 28050);
    const before = (await Product.findById(p._id)).updatedAt;
    assert.equal((await call('PUT', `/orders/${order.data._id}/approve`)).status, 200);
    const now = await Product.findById(p._id);
    assert.deepEqual([now.stock, now.costPrice, now.sellingPrice], [37.8, 1100, 1600]);
    assert.ok(now.updatedAt > before); // still kept up to date
    assert.equal((await call('POST', '/products', { productName: 'Milk', costPrice: 1, sellingPrice: 2, stock: 1.5, unitType: 'Liter' })).data.stock, 1.5);
  });

  test('offline sales keep the amount charged, and are never lost over a unit change', async () => {
    const p = await add({ sellingPrice: 1350 });
    const soldAt = new Date(Date.now() - 60000).toISOString();
    const one = await call('POST', '/sales/batch-sync', { sales: [{ productId: p._id, quantity: 0.75, unitPrice: 1350, soldAt, offlineSyncId: 'qty-offline-1' }] });
    assert.deepEqual([one.data.success, one.data.results[0].revenue], [1, 1013]);
    const cart = await call('POST', '/sales/checkout', { soldAt, offlineSyncId: 'qty-offline-2', items: [{ productId: p._id, quantity: 0.75, unitPrice: 1400 }] });
    assert.equal(cart.data.totalAmount, 1050);
    await Product.updateOne({ _id: p._id }, { $set: { unitType: 'pieces' } });
    const late = await call('POST', '/sales/batch-sync', { sales: [{ productId: p._id, quantity: 0.5, unitPrice: 1350, soldAt, offlineSyncId: 'qty-offline-3' }] });
    assert.equal(late.data.success, 1, JSON.stringify(late.data));
    assert.equal(await stockOf(p), 8);
  });
});
