const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-debts';
const { groupByCustomer, paidNowFields } = require('../services/debtService');

describe('Customer debts: rules', () => {
  const sale = (customerName, customerPhone, extra) => ({ customerName, customerPhone, paymentMethod: 'credit', revenue: 100, createdAt: new Date(), ...extra });
  test('one customer per name, unless the phones differ', () => {
    const groups = (...s) => groupByCustomer(s).map((c) => c.owed).sort((a, b) => a - b);
    assert.deepEqual(groups(sale('Jean  Bosco', '0788123456'), sale(' jean bosco', '+250 788 123 456'), sale('Jean Bosco')), [300]);
    assert.deepEqual(groups(sale('Jean', '0788000001'), sale('Jean', '0788000002'), sale('Jean')), [100, 100, 100]);
    assert.deepEqual(groups(sale('Jean', '', { paidAmount: 40 }), sale('Jean', '', { paymentStatus: 'paid' })), [60]);
  });
  test('paying a part at the sale never passes the total', () => {
    assert.deepEqual(paidNowFields(undefined, 500, {}), {});
    assert.deepEqual(paidNowFields({ amount: 0 }, 500, {}), {});
    const f = paidNowFields({ amount: 900, method: 'momo' }, 500, { workerName: 'A' });
    assert.deepEqual([f.paidAmount, f.paymentStatus, f.payments[0].method, f.payments[0].workerName], [500, 'paid', 'momo', 'A']);
  });
});

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
describe('Customer debts (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const User = require('../models/User');
  const Product = require('../models/Product');
  const Sale = require('../models/Sale');
  const Worker = require('../models/Worker');
  const Shift = require('../models/Shift');
  const Transaction = require('../models/Transaction');
  const { getWorkerResults } = require('../services/workerResults');
  let server, base, shop, other, product, n = 0;
  const call = async (method, url, data, { mode, as = shop } = {}) => {
    const token = jwt.sign({ id: as._id, ...(mode ? { mode } : {}) }, process.env.JWT_SECRET);
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: data && JSON.stringify(data) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  // A credit sale of `qty` × 1,000
  const credit = async (customerName, qty, extra) => {
    const r = await call('POST', '/sales/checkout', { items: [{ productId: product._id, quantity: qty }], paymentMethod: 'credit', customerName, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data;
  };
  const pay = (customerKey, amount, extra, opts) => call('POST', '/debts/payments', { customerKey, amount, method: 'cash', key: `payment-${++n}`, ...extra }, opts);
  const debts = async () => (await call('GET', '/debts')).data;
  const ledger = async () => {
    const rows = await Transaction.find({ userId: shop._id }).lean();
    const sum = (type) => rows.filter((r) => r.type === type).reduce((s, r) => s + r.amount, 0);
    return [sum('income'), sum('debit_waiting')];
  };
  const makeWorker = (name) => Worker.create({ userId: shop._id, name, nameKey: name.toLowerCase(), pin: { hash: 'x', salt: 'x', iterations: 1 } });
  const all = [Product, Sale, Transaction, Worker, Shift];

  before(async () => {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    await Promise.all(all.map((m) => m.init()));
    const app = express();
    app.use(express.json());
    for (const r of ['sales', 'debts', 'transactions', 'shifts']) app.use(`/api/${r}`, require(`../routes/${r}`));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
    const make = (name) => User.create({ name, email: `${name}${Date.now()}@example.com`, password: 'QaTest!2345', licenseStatus: 'active' });
    [shop, other] = [await make('debts'), await make('neighbour')];
  });
  beforeEach(async () => {
    await Promise.all(all.map((m) => m.deleteMany({ userId: shop._id })));
    product = await Product.create({ userId: shop._id, productName: 'Soap', costPrice: 600, sellingPrice: 1000, stock: 1000, quantity: 1000, unitType: 'pieces' });
  });
  after(async () => {
    if (shop) await Promise.all(all.map((m) => m.deleteMany({ userId: shop._id })).concat(User.deleteMany({ _id: { $in: [shop._id, other._id] } })));
    server?.close();
    await mongoose.disconnect();
  });

  test('a payment covers the oldest sale first; the ledger always adds up', async () => {
    const a = await credit('Jean', 2);
    const b = await credit('Jean', 3);
    assert.deepEqual(await ledger(), [0, 5000]);
    const r = await pay('jean|', 2500);
    assert.deepEqual([r.status, r.data.paid, r.data.owed], [201, 2500, 2500], JSON.stringify(r.data));
    const [sa, sb] = [await Sale.findById(a._id), await Sale.findById(b._id)];
    assert.deepEqual([sa.paymentStatus, sa.paidAmount, sb.paymentStatus, sb.paidAmount], ['paid', 2000, 'unpaid', 500]);
    assert.deepEqual(await ledger(), [2500, 2500]);
    const d = await debts();
    assert.deepEqual([d.totalOwed, d.customers.length, d.customers[0].sales.length], [2500, 1, 1]);
    assert.deepEqual(d.payments.map((p) => [p.amount, p.customerName]), [[2500, 'Jean']]);
    assert.equal((await pay('jean|', 2501)).data.owed, 2500);
    assert.equal((await pay('jean|', 2500)).data.owed, 0);
    assert.equal((await debts()).totalOwed, 0);
    assert.deepEqual(await ledger(), [5000, 0]);
    assert.equal((await pay('jean|', 1)).status, 404);
  });

  test('a repeated or simultaneous request counts once', async () => {
    for (let i = 0; i < 4; i += 1) await credit('Jean', 1);
    const same = { key: 'payment-same' };
    const rs = await Promise.all(Array.from({ length: 6 }, () => pay('jean|', 2500, same)));
    assert.deepEqual(rs.map((r) => [r.status, r.data.paid]), Array(6).fill([201, 2500]), JSON.stringify(rs));
    assert.equal((await debts()).totalOwed, 1500);
    assert.deepEqual(await ledger(), [2500, 1500]);
    // Different payments at the same moment never take more than is owed
    const many = await Promise.all(Array.from({ length: 5 }, () => pay('jean|', 500)));
    const taken = many.filter((r) => r.status === 201).reduce((s, r) => s + r.data.paid, 0);
    const left = (await debts()).totalOwed;
    assert.deepEqual([taken + left, left], [1500, 0]);
    assert.deepEqual(await ledger(), [4000, 0]);
  });

  test('one payment covers sales with and without the phone', async () => {
    await credit('Jean', 1, { customerPhone: '0788123456' });
    await credit('Jean', 2);
    const r = await pay('jean|788123456', 1500);
    assert.deepEqual([r.data.paid, r.data.owed], [1500, 1500]);
    // The sale that had the phone is paid, the phone stays
    assert.deepEqual((await debts()).customers.map((c) => [c.key, c.phone]), [['jean|788123456', '0788123456']]);
    assert.equal((await pay('jean|788123456', 1500)).data.owed, 0);
  });

  test('a cancelled payment is owed again, and stays in the list', async () => {
    await credit('Jean', 2);
    await credit('Jean', 2);
    await pay('jean|', 3000, { key: 'payment-oops' });
    assert.equal((await call('DELETE', '/debts/payments/payment-oops')).status, 200);
    assert.equal((await call('DELETE', '/debts/payments/payment-oops')).status, 200);
    assert.equal((await call('DELETE', '/debts/payments/payment-none')).status, 404);
    const d = await debts();
    assert.equal(d.totalOwed, 4000);
    assert.ok(d.payments[0].cancelledAt);
    assert.deepEqual(await ledger(), [0, 4000]);
    await pay('jean|', 3000, { key: 'payment-oops' }); // a late repeat does nothing
    assert.equal((await debts()).totalOwed, 4000);
    assert.equal((await pay('jean|', 4000)).data.owed, 0);
    assert.deepEqual(await ledger(), [4000, 0]);
  });

  test('a part paid at checkout, also offline and sent twice', async () => {
    const s = await credit('Aline', 5, { paidNow: { amount: 2000, method: 'momo' }, offlineSyncId: 'credit-1', soldAt: new Date(Date.now() - 3600000).toISOString() });
    assert.deepEqual([s.paidAmount, s.paymentStatus, s.totalAmount], [2000, 'unpaid', 5000]);
    await call('POST', '/sales/checkout', { items: [{ productId: product._id, quantity: 5 }], paymentMethod: 'credit', customerName: 'Aline', paidNow: { amount: 2000 }, offlineSyncId: 'credit-1' });
    assert.equal((await debts()).totalOwed, 3000);
    assert.deepEqual(await ledger(), [2000, 3000]);
    // Paid sales ignore it
    const cash = await call('POST', '/sales/checkout', { items: [{ productId: product._id, quantity: 1 }], paymentMethod: 'cash', paidNow: { amount: 200 } });
    assert.equal(cash.data.paidAmount, undefined);
    assert.equal((await call('GET', '/sales')).data.find((x) => x.customerName === 'Aline').paidAmount, 2000);
  });

  test('a sale with payments is not cancelled by accident', async () => {
    const s = await credit('Jean', 2, { paidNow: { amount: 500 } });
    const no = await call('DELETE', `/sales/${s._id}`);
    assert.deepEqual([no.status, no.data.code], [400, 'HAS_PAYMENTS']);
    await call('DELETE', `/debts/payments/${s.payments[0].key}`);
    assert.equal((await call('DELETE', `/sales/${s._id}`)).status, 200);
    assert.deepEqual([(await debts()).totalOwed, await ledger()], [0, [0, 0]]);
    assert.equal((await Product.findById(product._id)).stock, 1000);
  });

  test('"mark as paid" on the finance page pays what is left, once', async () => {
    await credit('Jean', 2, { paidNow: { amount: 500 } });
    const row = await Transaction.findOne({ userId: shop._id, type: 'debit_waiting' });
    assert.equal(row.amount, 1500);
    const rs = await Promise.all(Array.from({ length: 8 }, () => call('PATCH', `/transactions/${row._id}/pay`)));
    assert.equal(rs.filter((r) => r.status === 200).length, 1);
    assert.deepEqual([(await debts()).totalOwed, await ledger()], [0, [2000, 0]]);
  });

  test('a tap between the payment and the ledger does not book the income twice', async () => {
    const s = await credit('Jean', 2);
    const row = await Transaction.findOne({ userId: shop._id, type: 'debit_waiting' });
    await Sale.updateOne({ _id: s._id }, { paidAmount: 2000, paymentStatus: 'paid', payments: [{ key: 'payment-mid', amount: 2000, method: 'cash', at: new Date() }] });
    assert.equal((await call('PATCH', `/transactions/${row._id}/pay`)).status, 400);
    assert.deepEqual(await ledger(), [2000, 0]);
  });

  test('sales marked paid before this feature owe nothing; old unpaid ones do', async () => {
    const old = (paymentStatus) => Sale.create({ userId: shop._id, productId: product._id, quantity: 1, sellingPriceSnapshot: 1000, costPriceSnapshot: 600, revenue: 1000, profit: 400, paymentMethod: 'credit', customerName: 'Old', paymentStatus });
    await old('paid');
    await old('unpaid');
    const d = await debts();
    assert.equal(d.totalOwed, 1000);
    assert.equal(d.customers[0].sales[0].items[0].productName, 'Soap');
    assert.equal((await pay('old|', 400)).data.owed, 600);
  });

  test('cash paid back counts in the shift of the worker who took it', async () => {
    const [w, v] = [await makeWorker('Aline'), await makeWorker('Eric')];
    const key = 'shift-debts-1';
    await call('PUT', `/shifts/${key}`, { workerId: w._id, openingCash: 1000 });
    const by = { workerId: w._id, shiftKey: key };
    await credit('Jean', 5, { ...by, paidNow: { amount: 1000, method: 'cash' } });
    await pay('jean|', 700, by);
    await pay('jean|', 300, { ...by, method: 'momo' });
    await pay('jean|', 200, { workerId: v._id });
    await pay('jean|', 100, { ...by, key: 'payment-wrong' });
    await call('DELETE', '/debts/payments/payment-wrong');
    const report = async () => (await call('GET', '/shifts?period=today')).data;
    let r = await report();
    assert.deepEqual([r.shifts[0].cashSales, r.shifts[0].cashDebts, r.shifts[0].expectedCash, r.cashOutsideShifts], [0, 1700, 2700, 200]);
    // Cancelled after the count: the cash was still in the drawer
    await pay('jean|', 50, { ...by, key: 'payment-late' });
    await call('PUT', `/shifts/${key}`, { workerId: w._id, openingCash: 1000, closingCash: 2750 });
    await call('DELETE', '/debts/payments/payment-late');
    r = await report();
    assert.deepEqual([r.shifts[0].expectedCash, r.shifts[0].difference], [2750, 0]);
    const rows = await getWorkerResults(shop._id, { start: new Date(Date.now() - 60000), end: new Date(Date.now() + 60000) });
    assert.equal(rows.find((x) => x.name === 'Aline').unpaidCredit, 2800);
  });

  test('the receipt says the same later, whatever happens after', async () => {
    await credit('Jean', 2, { customerPhone: '0788123456' });
    await credit('Jean', 3);
    const first = (await pay('jean|788123456', 2500, { key: 'payment-r1', method: 'momo' })).data.payment;
    assert.deepEqual([first.amount, first.owedAfter, first.method, first.customerName, first.customerPhone], [2500, 2500, 'momo', 'Jean', '0788123456']);
    assert.equal((await pay('jean|788123456', 2500)).data.payment.owedAfter, 0);
    await credit('Jean', 4);
    // A late repeat, and the list, both still show the first receipt
    assert.deepEqual((await pay('jean|788123456', 2500, { key: 'payment-r1', method: 'momo' })).data.payment, first);
    assert.deepEqual((await debts()).payments.find((p) => p.key === 'payment-r1'), first);
    // Sent several times at once: one amount, the right one
    const rs = await Promise.all(Array.from({ length: 5 }, () => pay('jean|788123456', 1000, { key: 'payment-r2' })));
    assert.deepEqual(rs.map((r) => r.data.payment.owedAfter), Array(5).fill(3000));
  });

  test('worker devices can take a payment, not cancel one or see past ones; shops are separate', async () => {
    await credit('Jean', 2);
    const worker = { mode: 'worker' };
    const list = await call('GET', '/debts', null, worker);
    assert.deepEqual([list.status, list.data.totalOwed, list.data.payments], [200, 2000, undefined]);
    const paid = await pay('jean|', 500, { key: 'payment-w1' }, worker);
    assert.deepEqual([paid.status, paid.data.payment.owedAfter], [201, 1500]);
    assert.equal((await call('DELETE', '/debts/payments/payment-w1', null, worker)).status, 403);
    assert.equal((await call('GET', '/debts', null, { as: other })).data.totalOwed, 0);
    assert.equal((await pay('jean|', 500, {}, { as: other })).status, 404);
    assert.equal((await call('DELETE', '/debts/payments/payment-w1', null, { as: other })).status, 404);
    for (const bad of [{ amount: 0 }, { amount: -5 }, { method: 'credit' }, { key: 'x' }, { customerKey: { $ne: 1 } }]) {
      assert.equal((await pay('jean|', 100, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await debts()).totalOwed, 1500);
  });
});
