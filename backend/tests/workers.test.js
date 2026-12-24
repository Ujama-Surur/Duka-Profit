const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { hashPin, pinMatches, pinProblem, verifyPin, MAX_ATTEMPTS, LOCK_MS } = require('../services/workerService');
const { periodRange } = require('../services/workerResults');
const { workerModeAllows, withoutSecrets } = require('../middleware/workerMode');
const fs = require('fs');
const path = require('path');

describe('Worker PINs', () => {
  test('only 6 digits that are not easy to guess', () => {
    for (const bad of ['12345', '1234567', '12a456', '', null, 482913, '111111', '123456']) assert.ok(pinProblem(bad), String(bad));
    assert.equal(pinProblem('482913'), null);
  });
  test('the hash matches only its own PIN and is salted', async () => {
    const [a, b] = await Promise.all([hashPin('482913'), hashPin('482913')]);
    assert.notEqual(a.hash, b.hash);
    assert.equal(await pinMatches('482913', a), true);
    assert.equal(await pinMatches('482914', a), false);
  });
  test('the browser method gives the same hash (offline check)', async () => {
    const stored = await hashPin('482913');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('482913'), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from(stored.salt, 'base64'), iterations: stored.iterations }, key, 256
    );
    assert.equal(Buffer.from(bits).toString('base64'), stored.hash);
  });
});

describe('Worker results: period', () => {
  const iso = (r) => [r.start.toISOString(), r.end.toISOString()];
  // Thursday 24 Dec 2026, 00:30 in Kigali (UTC+2) but still the 23rd in UTC
  const now = Date.parse('2026-12-23T22:30:00Z');
  test("today, week and month follow the shop's clock", () => {
    const r = (period) => iso(periodRange('Africa/Kigali', { period }, now));
    assert.deepEqual(r('today'), ['2026-12-23T22:00:00.000Z', '2026-12-24T22:00:00.000Z']);
    assert.deepEqual(r('week'), ['2026-12-20T22:00:00.000Z', '2026-12-24T22:00:00.000Z']);
    assert.deepEqual(r('month'), ['2026-11-30T22:00:00.000Z', '2026-12-24T22:00:00.000Z']);
  });
  test('custom dates include the last day; wrong dates are refused', () => {
    const r = (from, to) => periodRange('Africa/Kigali', { period: 'custom', from, to }, now);
    assert.deepEqual(iso(r('2026-12-01', '2026-12-02')), ['2026-11-30T22:00:00.000Z', '2026-12-02T22:00:00.000Z']);
    assert.ok(r('2024-01-01', '2024-12-31')); // a leap year is 366 days
    for (const [a, b] of [['2026-12-02', '2026-12-01'], ['2026-02-31', '2026-03-05'], ['x', '2026-12-01'], [undefined, undefined], ['2024-01-01', '2025-01-01']]) {
      assert.equal(r(a, b), null, `${a} ${b}`);
    }
  });
});

describe('Worker mode rules', () => {
  test('of all the routes of the server, only selling is allowed', () => {
    const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    const mounts = [...server.matchAll(/app\.use\("(\/api[^"]*)", require\("(\.\/routes\/[^"]+)"\)\)/g)];
    assert.ok(mounts.length >= 20);
    const allowed = [];
    let total = 0;
    for (const [, base, file] of mounts) {
      for (const { route } of require(path.join(__dirname, '..', file)).stack) {
        if (!route) continue;
        for (const method of Object.keys(route.methods)) {
          total += 1;
          const full = (base + route.path).replace(/\/$/, '');
          if (workerModeAllows(method.toUpperCase(), full)) allowed.push(`${method.toUpperCase()} ${full}`);
        }
      }
    }
    assert.ok(total > 80, `only ${total} routes found`);
    assert.deepEqual(allowed.sort(), [
      'GET /api/auth/me', 'GET /api/currency/rate/current', 'GET /api/currency/settings', 'GET /api/debts',
      'GET /api/products', 'GET /api/products/barcode/:code', 'GET /api/sales', 'GET /api/scanner/pairing-qr',
      'GET /api/shifts/current/:workerId', 'GET /api/workers/roster', 'GET /api/workers/today/:id',
      'POST /api/auth/worker-mode/exit', 'POST /api/debts/payments', 'POST /api/sales', 'POST /api/sales/batch-sync',
      'POST /api/sales/checkout', 'POST /api/workers/:id/verify', 'PUT /api/shifts/:key',
    ]);
  });
  test('other spellings of a path are not let through', () => {
    for (const p of ['/api/reports', '/api/products/../reports', '/api/products/barcode/a/b', '/api/salesx', '/x/api/sales']) {
      assert.equal(workerModeAllows('GET', p), false, p);
    }
    assert.equal(workerModeAllows('DELETE', '/api/sales'), false);
    assert.equal(workerModeAllows('GET', '/api/products/'), true);
  });
  test('every cost and profit field of a product is removed', () => {
    const Product = require('../models/Product');
    const p = new Product({ userId: new mongoose.Types.ObjectId(), productName: 'Sugar', costPrice: 60, sellingPrice: 100, stock: 5,
      pricingMode: 'currency_protected', baseCost: 1, purchaseExchangeRate: 60, currentReplacementCost: 61, targetMargin: 40 });
    const safe = withoutSecrets(JSON.parse(JSON.stringify(p)));
    assert.equal(safe.sellingPrice, 100);
    assert.equal(safe.stock, 5);
    assert.deepEqual(Object.keys(safe).filter((k) => /cost|profit|margin|rate|gap|suggest/i.test(k)), []);
  });
});

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
// Everything they create belongs to random users and is deleted afterwards.
describe('Workers (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const User = require('../models/User');
  const Worker = require('../models/Worker');
  const Product = require('../models/Product');
  const Sale = require('../models/Sale');
  const Shift = require('../models/Shift');
  const Transaction = require('../models/Transaction');
  const shops = [];
  let server, base, shop, other, oldSecret;

  const asDevice = (token) => async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const makeShop = async (licenseStatus = 'active') => {
    const user = await User.create({
      name: 'Worker Test', email: `workers.${new mongoose.Types.ObjectId()}@example.com`, password: 'QaTest!2345', licenseStatus,
    });
    shops.push(user._id);
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '1h' });
    return { id: user._id, email: user.email, call: asDevice(token) };
  };
  const addWorker = async (s, name, pin = '482913') => {
    const r = await s.call('POST', '/workers', { name, pin });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data;
  };

  before(async () => {
    oldSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'workers-test-secret';
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    await Promise.all([Worker.init(), Sale.init(), Shift.init()]);
    const app = express();
    app.use(express.json());
    for (const r of ['auth', 'workers', 'sales', 'products', 'reports', 'dashboard', 'transactions', 'shifts']) app.use(`/api/${r}`, require(`../routes/${r}`));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
  });
  after(async () => {
    await Promise.all([Worker, Product, Sale, Shift, Transaction].map((m) => m.deleteMany({ userId: { $in: shops } })));
    await User.deleteMany({ _id: { $in: shops } });
    await mongoose.disconnect();
    server.closeAllConnections();
    server.close();
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });
  beforeEach(async () => { [shop, other] = await Promise.all([makeShop(), makeShop()]); });

  test('add, rename and switch off; the PIN hash is only in the roster', async () => {
    const w = await addWorker(shop, ' Aline ');
    assert.equal(w.name, 'Aline');
    assert.ok(!('pin' in w));
    assert.ok(!('pin' in (await shop.call('GET', '/workers')).data[0]));
    assert.ok((await shop.call('GET', '/workers/roster')).data[0].pin.hash);

    assert.equal((await shop.call('POST', '/workers', { name: 'ALINE', pin: '482913' })).status, 409);
    assert.equal((await shop.call('POST', '/workers', { name: 'Eric', pin: '111111' })).status, 400);
    assert.equal((await shop.call('PUT', `/workers/${w._id}`, { name: 'Aline K', isActive: false })).data.name, 'Aline K');
    assert.deepEqual((await shop.call('GET', '/workers/roster')).data, []);
    assert.equal((await shop.call('POST', `/workers/${w._id}/verify`, { pin: '482913' })).status, 404);
  });

  test('another shop cannot see, change or use a worker', async () => {
    const w = await addWorker(shop, 'Aline');
    assert.deepEqual((await other.call('GET', '/workers')).data, []);
    assert.equal((await other.call('PUT', `/workers/${w._id}`, { pin: '739164' })).status, 404);
    assert.equal((await other.call('POST', `/workers/${w._id}/verify`, { pin: '482913' })).status, 404);
  });

  test('the free plan has no workers', async () => {
    const free = await makeShop('unlicensed');
    assert.equal((await free.call('GET', '/workers')).status, 403);
    assert.equal((await free.call('GET', '/workers/results')).status, 403);
    assert.equal((await free.call('POST', '/workers', { name: 'Aline', pin: '482913' })).status, 403);
  });

  test('at most 10 active workers', async () => {
    const pin = await hashPin('482913');
    await Worker.create(Array.from({ length: 10 }, (_, i) => ({ userId: shop.id, name: `W${i}`, nameKey: `w${i}`, pin })));
    assert.equal((await shop.call('POST', '/workers', { name: 'One more', pin: '482913' })).status, 400);
  });

  test('wrong PINs lock the worker, even many at once, then the lock ends', async () => {
    const w = await addWorker(shop, 'Aline');
    const tries = await Promise.all(Array.from({ length: 20 }, () => shop.call('POST', `/workers/${w._id}/verify`, { pin: '000001' })));
    assert.equal(tries.filter((r) => r.status === 400).length, MAX_ATTEMPTS - 1);
    assert.equal(tries.filter((r) => r.status === 423).length, 20 - (MAX_ATTEMPTS - 1));
    assert.equal((await shop.call('POST', `/workers/${w._id}/verify`, { pin: '482913' })).status, 423);

    const later = new Date(Date.now() + LOCK_MS + 1000);
    assert.deepEqual(await verifyPin(shop.id, w._id, '000001', later), { status: 'wrong', attemptsLeft: MAX_ATTEMPTS - 1 });
    assert.equal((await verifyPin(shop.id, w._id, '482913', later)).status, 'ok');
  });

  test('a correct PIN resets the count, and a new PIN lifts a lock', async () => {
    const w = await addWorker(shop, 'Aline');
    const attempt = (pin) => shop.call('POST', `/workers/${w._id}/verify`, { pin });
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) await attempt('000001');
    assert.equal((await attempt('482913')).status, 200);
    assert.equal((await attempt('000001')).data.attemptsLeft, MAX_ATTEMPTS - 1);
    for (let i = 0; i < MAX_ATTEMPTS; i++) await attempt('000001');
    assert.equal((await attempt('482913')).status, 423);
    await shop.call('PUT', `/workers/${w._id}`, { pin: '739164' });
    assert.equal((await attempt('739164')).status, 200);
  });

  test('every kind of sale records the worker, and the sales list shows it', async () => {
    const w = await addWorker(shop, 'Aline');
    const p = await Product.create({ userId: shop.id, productName: 'Sugar', costPrice: 50, sellingPrice: 100, stock: 100 });
    const productId = String(p._id);
    const single = await shop.call('POST', '/sales', { productId, quantity: 1, workerId: w._id });
    const basket = await shop.call('POST', '/sales/checkout', { items: [{ productId, quantity: 2 }], workerId: w._id });
    assert.deepEqual([single.status, basket.status], [201, 201]);

    // Sold offline, synced after the worker was switched off
    await shop.call('PUT', `/workers/${w._id}`, { isActive: false });
    const sync = await shop.call('POST', '/sales/batch-sync', {
      sales: [{ productId, quantity: 3, workerId: w._id, offlineSyncId: 'k1', soldAt: new Date(Date.now() - 60000) }],
    });
    assert.equal(sync.data.success, 1);

    const list = (await shop.call('GET', '/sales')).data;
    assert.deepEqual(list.map((s) => s.workerName), ['Aline', 'Aline', 'Aline']);
    assert.equal(await Sale.countDocuments({ userId: shop.id, workerId: w._id }), 3);
  });

  test('results per worker: money, profit, cancelled, credit, not assigned', async () => {
    const [aline, eric, idle, off] = await Promise.all(['Aline', 'Eric', 'Idle', 'Off'].map((n) => addWorker(shop, n)));
    await shop.call('PUT', `/workers/${off._id}`, { isActive: false });
    const p = await Product.create({ userId: shop.id, productName: 'Sugar', costPrice: 60, sellingPrice: 100, stock: 100 });
    const productId = String(p._id);
    const sell = async (quantity, workerId, extra = {}) => {
      const r = await shop.call('POST', '/sales', { productId, quantity, workerId, ...extra });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return r.data;
    };
    const credit = { paymentMethod: 'credit', customerName: 'Jean', customerPhone: '0780000000' };
    await sell(1, aline._id);
    await shop.call('POST', '/sales/checkout', { items: [{ productId, quantity: 2 }], paymentMethod: 'momo', workerId: aline._id });
    await sell(3, aline._id, credit);
    const paid = await sell(1, aline._id, credit);
    await Sale.updateOne({ _id: paid._id }, { paymentStatus: 'paid' });
    const mistake = await sell(4, aline._id);
    assert.equal((await shop.call('DELETE', `/sales/${mistake._id}`)).status, 200);
    await sell(9, eric._id);
    await sell(5);
    // Outside today: must not count
    const old = await sell(7, eric._id);
    await Sale.collection.updateOne({ _id: new mongoose.Types.ObjectId(old._id) }, { $set: { createdAt: new Date(Date.now() - 3 * 86400000) } });

    const { status, data } = await shop.call('GET', '/workers/results');
    assert.equal(status, 200);
    // Best first, no switched-off worker without sales, not assigned last
    assert.deepEqual(data.rows.map((r) => [r.name, r.sales, r.revenue, r.profit]), [
      ['Eric', 1, 900, 360], ['Aline', 4, 700, 280], ['Idle', 0, 0, 0], [null, 1, 500, 200],
    ]);
    const a = data.rows[1];
    assert.deepEqual(a.byMethod, { cash: 100, momo: 200, card: 0, bank: 0, credit: 400 });
    assert.deepEqual([a.cancelled, a.cancelledAmount, a.unpaidCredit], [1, 400, 300]);

    // The rows add up to all of the shop's sales
    const all = await Sale.find({ userId: shop.id, createdAt: { $gte: new Date(Date.now() - 86400000) } });
    assert.equal(data.rows.reduce((s, r) => s + r.revenue, 0), all.reduce((s, x) => s + x.revenue, 0));

    // A wider range includes the old sale; another shop sees nothing
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const wide = await shop.call('GET', `/workers/results?period=custom&from=${day(Date.now() - 6 * 86400000)}&to=${day(Date.now() + 86400000)}`);
    assert.equal(wide.data.rows.find((r) => r.name === 'Eric').sales, 2);
    assert.deepEqual((await other.call('GET', '/workers/results')).data.rows, []);
    assert.equal((await shop.call('GET', '/workers/results?period=custom')).status, 400);
  });

  test('worker mode: sell only, no cost or profit, owner unlocks with the password', async () => {
    assert.equal((await shop.call('POST', '/auth/worker-mode')).status, 400); // no workers yet
    const [aline, eric] = await Promise.all([addWorker(shop, 'Aline'), addWorker(shop, 'Eric')]);
    const p = await Product.create({ userId: shop.id, productName: 'Sugar', costPrice: 60, sellingPrice: 100, stock: 100, barcode: 'B1' });
    const productId = String(p._id);
    const ownerSale = await shop.call('POST', '/sales', { productId, quantity: 1 });

    const locked = await shop.call('POST', '/auth/worker-mode');
    assert.equal(locked.status, 200);
    const device = asDevice(locked.data.token);
    const answers = [locked];
    const ask = async (...args) => { const r = await device(...args); answers.push(r); return r; };

    // Selling works
    assert.equal((await ask('GET', '/products')).data[0].sellingPrice, 100);
    assert.equal((await ask('GET', '/products/barcode/B1')).data.found, true);
    assert.equal((await ask('POST', `/workers/${aline._id}/verify`, { pin: '482913' })).status, 200);
    assert.equal((await ask('POST', '/sales', { productId, quantity: 2, workerId: aline._id })).status, 201);
    assert.equal((await ask('POST', '/sales/checkout', { items: [{ productId, quantity: 3 }], workerId: aline._id })).status, 201);
    assert.equal((await ask('POST', '/sales/batch-sync', { sales: [{ productId, quantity: 4, workerId: eric._id, offlineSyncId: 'w1' }] })).data.success, 1);
    assert.deepEqual((await ask('GET', `/workers/today/${aline._id}`)).data, { sales: 2, revenue: 500 });

    // A worker's own sales, today only
    const old = await shop.call('POST', '/sales', { productId, quantity: 1, workerId: aline._id });
    await Sale.collection.updateOne({ _id: new mongoose.Types.ObjectId(old.data._id) }, { $set: { createdAt: new Date(Date.now() - 2 * 86400000) } });
    const mine = await ask('GET', `/sales?workerId=${aline._id}&from=2020-01-01`);
    assert.deepEqual(mine.data.map((s) => s.workerName), ['Aline', 'Aline']);
    assert.deepEqual((await ask('GET', '/sales')).data, []);
    assert.deepEqual((await ask('GET', '/sales?workerId[$ne]=x')).data, []);

    // Nothing sent to the device shows cost, profit or the owner's email
    const me = await ask('GET', '/auth/me');
    assert.equal(me.data.workerMode, true);
    const everything = JSON.stringify(answers.map((r) => r.data));
    assert.doesNotMatch(everything, /"[^"]*(cost|profit|margin)[^"]*":/i);
    assert.ok(!everything.includes(shop.email));

    // Everything else is refused
    for (const [method, url, body] of [
      ['GET', '/reports'], ['GET', '/dashboard'], ['GET', '/transactions'], ['GET', '/workers'], ['GET', '/workers/results'], ['GET', '/shifts'],
      ['PUT', `/workers/${aline._id}`, { pin: '739164' }], ['POST', '/workers', { name: 'X', pin: '739164' }],
      ['DELETE', `/sales/${ownerSale.data._id}`], ['GET', '/sales/voided'], ['PUT', `/products/${productId}`, { sellingPrice: 1 }],
      ['PUT', '/auth/profile', { email: 'x@example.com' }], ['PUT', '/auth/change-password', { currentPassword: 'QaTest!2345', newPassword: 'abcdef1' }],
      ['POST', '/auth/worker-mode'],
    ]) {
      const r = await device(method, url, body);
      assert.deepEqual([r.status, r.data.code], [403, 'WORKER_MODE'], `${method} ${url}`);
    }

    // The owner's password gives full access back; a wrong one does not
    const wrong = await device('POST', '/auth/worker-mode/exit', { password: 'nope' });
    assert.deepEqual([wrong.status, wrong.data.token], [400, undefined]);
    const open = await device('POST', '/auth/worker-mode/exit', { password: 'QaTest!2345' });
    assert.equal(open.status, 200);
    assert.ok(!open.data.user.workerMode && !open.data.user.password);
    assert.equal((await asDevice(open.data.token)('GET', '/reports')).status, 200);

    // Changing the account password ends worker mode on every device
    await User.updateOne({ _id: shop.id }, { passwordChangedAt: new Date(Date.now() + 2000) });
    assert.equal((await device('GET', '/products')).status, 401);
  });

  test('shifts: expected cash, difference, cancelled and late offline sales', async () => {
    const aline = await addWorker(shop, 'Aline');
    const p = await Product.create({ userId: shop.id, productName: 'Sugar', costPrice: 60, sellingPrice: 100, stock: 100 });
    const productId = String(p._id);
    const shiftKey = 'shift-aline-1';
    const seller = { workerId: aline._id, shiftKey };
    const sell = async (quantity, extra) => (await shop.call('POST', '/sales', { productId, quantity, ...seller, ...extra })).data;
    const put = (key, data, by = shop) => by.call('PUT', `/shifts/${key}`, { workerId: aline._id, openingCash: 1000, ...data });
    const list = async () => (await shop.call('GET', '/shifts')).data;

    assert.equal((await put(shiftKey, {})).status, 201);
    assert.equal((await put(shiftKey, {})).status, 200); // repeated request
    const second = await put('shift-aline-2', {});
    assert.deepEqual([second.status, second.data.code, second.data.shift.key], [409, 'SHIFT_OPEN', shiftKey]);

    await sell(2);
    await shop.call('POST', '/sales/checkout', { items: [{ productId, quantity: 3 }], ...seller });
    await sell(4, { paymentMethod: 'momo' });
    const early = await sell(5);
    await shop.call('DELETE', `/sales/${early._id}`);
    const late = await sell(1);
    await sell(6, { shiftKey: undefined }); // sold with no shift
    let r = await list();
    assert.deepEqual([r.shifts[0].isOpen, r.shifts[0].expectedCash, r.shifts[0].difference, r.cashOutsideShifts], [true, 1600, null, 600]);

    const end = await put(shiftKey, { closingCash: 1550, note: ' Bought bread ' });
    assert.equal(end.status, 200);
    assert.ok(!JSON.stringify(end.data).match(/expected|difference/)); // counted blind
    assert.equal((await put(shiftKey, { closingCash: 1550 })).data.alreadyEnded, false);
    assert.equal((await put(shiftKey, { closingCash: 1600 })).data.alreadyEnded, true); // count can't be changed
    await shop.call('DELETE', `/sales/${late._id}`); // cancelled after the count
    r = await list();
    const s = r.shifts[0];
    assert.deepEqual([s.cashSales, s.expectedCash, s.closingCash, s.difference, s.note, s.sales], [600, 1600, 1550, -50, 'Bought bread', 4]);

    // An offline sale of that shift arrives after it ended
    await shop.call('POST', '/sales/batch-sync', { sales: [{ productId, quantity: 1, ...seller, offlineSyncId: 'late-1', soldAt: new Date(Date.now() - 1000) }] });
    assert.equal((await list()).shifts[0].difference, -150);

    // A whole shift worked offline is recorded in one request
    const opened = new Date(Date.now() - 3600000).toISOString();
    const offline = await put('shift-offline', { openingCash: 0, closingCash: 0, openedAt: opened, closedAt: new Date(Date.now() - 60000).toISOString() });
    assert.deepEqual([offline.status, offline.data.openedAt, offline.data.isOpen], [201, opened, false]);

    // Others, and bad amounts
    assert.equal((await put('shift-aline-9', {}, other)).status, 404);
    assert.deepEqual((await other.call('GET', '/shifts')).data.shifts, []);
    for (const bad of [{ openingCash: -1 }, { openingCash: 'x' }, { closingCash: -5 }, { closingCash: null }]) assert.equal((await put('shift-aline-3', bad)).status, 400, JSON.stringify(bad));
  });

  test('shifts: a worker device cannot pose as the owner; two starts at once give one shift', async () => {
    const [aline, eric] = await Promise.all([addWorker(shop, 'Aline'), addWorker(shop, 'Eric')]);
    const starts = await Promise.all(Array.from({ length: 8 }, (_, i) => shop.call('PUT', `/shifts/race-shift-${i}`, { workerId: aline._id, openingCash: 5 })));
    assert.deepEqual(starts.map((x) => x.status).sort(), [201, 409, 409, 409, 409, 409, 409, 409]);
    const device = asDevice((await shop.call('POST', '/auth/worker-mode')).data.token);
    assert.equal((await device('PUT', '/shifts/shift-eric-1', { workerId: eric._id, openingCash: 10 })).status, 201);
    const cur = (await device('GET', `/shifts/current/${eric._id}`)).data;
    assert.deepEqual([cur.shift.key, cur.othersOpen], ['shift-eric-1', ['Aline']]);
    await device('PUT', '/shifts/shift-eric-1', { workerId: eric._id, openingCash: 10, closingCash: 10, byOwner: true });
    await shop.call('PUT', `/shifts/${starts.find((x) => x.status === 201).data.key}`, { workerId: aline._id, openingCash: 5, closingCash: 5, byOwner: true });
    const rows = (await shop.call('GET', '/shifts')).data.shifts;
    assert.deepEqual(rows.map((x) => [x.workerName, x.closedByOwner]).sort(), [['Aline', true], ['Eric', false]]);
  });

  test('a missing, invalid or foreign worker never blocks a sale', async () => {
    const foreign = await addWorker(other, 'Eric');
    const p = await Product.create({ userId: shop.id, productName: 'Sugar', costPrice: 50, sellingPrice: 100, stock: 100 });
    for (const workerId of [undefined, 'nonsense', { $ne: null }, foreign._id]) {
      const r = await shop.call('POST', '/sales', { productId: String(p._id), quantity: 1, workerId, workerName: 'Fake' });
      assert.equal(r.status, 201);
      assert.equal(r.data.workerName, undefined);
    }
  });
});
