const mongoose = require('mongoose');
const Sale = require('../models/Sale');
const Transaction = require('../models/Transaction');

// What customers owe. A payment is stored inside the credit sale it pays
// (Sale.payments), oldest sale first; one payment can cover several sales and
// then has the same `key` in each. Every change touches one sale in one atomic
// step, and the key makes a repeated request safe.

const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const owedOn = (sale) => (sale.paymentMethod === 'credit' && sale.paymentStatus !== 'paid'
  ? Math.max(0, money((sale.revenue || 0) - (sale.paidAmount || 0)))
  : 0);

const cleanName = (name) => String(name || '').trim().replace(/\s+/g, ' ');
// 0788 123 456 and +250 788 123 456 are the same phone
const cleanPhone = (phone) => String(phone || '').replace(/\D/g, '').slice(-9);

const unpaidSales = (userId) => Sale.find({ userId, paymentMethod: 'credit', paymentStatus: { $ne: 'paid' } })
  .select('customerName customerPhone createdAt revenue paidAmount paymentMethod paymentStatus items.productName items.quantity items.unitType productId quantity workerName')
  .populate('productId', 'productName unitType')
  .sort({ createdAt: 1, _id: 1 })
  .lean();

// Every name and phone used on a credit sale, paid ones too: the phone must
// not disappear from the list when the sale that had it is paid.
const contactsOf = (userId) => Sale.aggregate([
  { $match: { userId, paymentMethod: 'credit', customerPhone: { $nin: [null, ''] } } },
  { $sort: { createdAt: -1 } },
  { $group: { _id: { customerName: '$customerName', customerPhone: '$customerPhone' }, last: { $first: '$createdAt' } } },
  { $sort: { last: -1 } },
  { $project: { _id: 0, customerName: '$_id.customerName', customerPhone: '$_id.customerPhone' } },
]);
const openCustomers = async (userId) => {
  const [sales, contacts] = await Promise.all([unpaidSales(userId), contactsOf(userId)]);
  return { sales, customers: groupByCustomer(sales, contacts) };
};

// The shop types a name, and sometimes a phone, on each sale. The same name is
// the same customer, unless the phones differ.
function groupByCustomer(sales, contacts = []) {
  const phones = new Map();
  for (const s of [...contacts, ...sales]) {
    const name = cleanName(s.customerName).toLowerCase();
    if (!phones.has(name)) phones.set(name, new Map());
    if (cleanPhone(s.customerPhone)) phones.get(name).set(cleanPhone(s.customerPhone), s);
  }
  const customers = new Map();
  for (const s of sales) {
    const owed = owedOn(s);
    if (!(owed > 0)) continue;
    const name = cleanName(s.customerName).toLowerCase();
    const known = phones.get(name);
    const phone = cleanPhone(s.customerPhone) || (known.size === 1 ? [...known.keys()][0] : '');
    const key = `${name}|${phone}`;
    if (!customers.has(key)) customers.set(key, { key, name: cleanName(s.customerName), phone: known.get(phone)?.customerPhone || '', owed: 0, since: s.createdAt, sales: [] });
    const c = customers.get(key);
    c.owed = money(c.owed + owed);
    c.sales.push({
      _id: s._id,
      createdAt: s.createdAt,
      total: s.revenue,
      paid: s.paidAmount || 0,
      owed,
      workerName: s.workerName,
      items: s.items?.length
        ? s.items.map((i) => ({ productName: i.productName, quantity: i.quantity, unitType: i.unitType }))
        : [{ productName: s.productId?.productName, quantity: s.quantity, unitType: s.productId?.unitType }],
    });
  }
  return [...customers.values()].sort((a, b) => b.owed - a.owed);
}

async function getDebts(userId) {
  const { customers } = await openCustomers(userId);
  return { totalOwed: money(customers.reduce((sum, c) => sum + c.owed, 0)), customers };
}

// The latest payments, or only the one with this key
const getPayments = (userId, { key, limit = 50 } = {}) => Sale.aggregate([
  { $match: { userId, ...(key ? { 'payments.key': key } : { 'payments.0': { $exists: true } }) } },
  { $unwind: '$payments' },
  ...(key ? [{ $match: { 'payments.key': key } }] : []),
  { $group: {
    _id: '$payments.key',
    amount: { $sum: '$payments.amount' },
    method: { $first: '$payments.method' },
    at: { $first: '$payments.at' },
    workerName: { $first: '$payments.workerName' },
    cancelledAt: { $first: '$payments.cancelledAt' },
    owedAfter: { $first: '$payments.owedAfter' },
    customerName: { $first: '$customerName' },
    customerPhone: { $max: '$customerPhone' },
  } },
  { $sort: { at: -1, _id: 1 } },
  { $limit: limit },
  { $project: { _id: 0, key: '$_id', amount: { $round: ['$amount', 2] }, method: 1, at: 1, workerName: 1, cancelledAt: 1, owedAfter: 1, customerName: 1, customerPhone: 1 } },
]);

const paymentText = (sale) => `Payment from ${cleanName(sale.customerName) || 'customer'} for credit sale #${sale._id}`.slice(0, 500);

// Make the finance ledger say what the sale says: what is still owed waits,
// each payment is income on the day it was received. Safe to repeat.
async function syncLedger(userId, saleId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const sale = await Sale.findOne({ _id: saleId, userId }).lean();
    if (!sale) return;
    const owed = owedOn(sale);
    const mine = { userId, source: 'sale', referenceId: sale._id };
    const waiting = { ...mine, type: 'debit_waiting' };
    const payments = sale.payments || [];
    const cancelled = payments.filter((p) => p.cancelledAt).map((p) => p.key);
    const ops = payments.filter((p) => !p.cancelledAt).map((p) => ({
      updateOne: {
        filter: { ...mine, paymentKey: p.key },
        update: { $setOnInsert: { type: 'income', amount: p.amount, category: 'sales', description: paymentText(sale), date: p.at } },
        upsert: true,
      },
    }));
    if (cancelled.length) ops.push({ deleteMany: { filter: { ...mine, paymentKey: { $in: cancelled } } } });
    ops.push(owed > 0
      ? { updateOne: {
        filter: waiting,
        update: { $set: { amount: owed }, $setOnInsert: { category: 'sales', description: `Credit sale #${sale._id} to ${cleanName(sale.customerName)}`.slice(0, 500), date: sale.createdAt } },
        upsert: true,
      } }
      : { deleteMany: { filter: waiting } });
    try {
      await Transaction.bulkWrite(ops);
    } catch (err) {
      if (err.code !== 11000) throw err; // the same payment, written by a repeat of this request
      continue;
    }
    const now = await Sale.findOne({ _id: saleId, userId }).select('paidAmount').lean();
    if (now?.paidAmount === sale.paidAmount) return;
  }
}

// Record a payment for one customer, or for one sale. Without an amount, all
// that is owed. Answers { paid, owed, payment } or { error, owed }.
async function recordPayment(userId, { customerKey, saleId, amount, method, key, seller = {} }) {
  const at = new Date();
  let wanted = amount;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    // Sales first, then what this key already paid: the other way round, a
    // repeat of this request running now could be missed and counted twice.
    const { sales: open, customers } = await openCustomers(userId);
    const done = await Sale.find({ userId, 'payments.key': key }).select('payments').lean();
    const mine = done.map((s) => s.payments.find((p) => p.key === key));
    const paid = money(mine.reduce((sum, p) => sum + p.amount, 0));

    const list = saleId
      ? open.filter((s) => String(s._id) === String(saleId)).map((s) => ({ _id: s._id, owed: owedOn(s) })).filter((s) => s.owed > 0)
      : customers.find((c) => c.key === customerKey)?.sales || [];
    const owed = money(list.reduce((sum, s) => sum + s.owed, 0));

    if (done.length === 0) {
      if (list.length === 0) return { error: 'NOT_FOUND', owed: 0 };
      if (wanted === undefined) wanted = owed;
      if (wanted > owed) return { error: 'TOO_MUCH', owed };
    }
    const left = money((wanted ?? paid) - paid);
    const next = mine.some((p) => p.cancelledAt) ? null : list.find((s) => !done.some((d) => String(d._id) === String(s._id)));
    if (!(left > 0) || !next) {
      for (const s of done) await syncLedger(userId, s._id);
      if (saleId) return { paid, owed };
      // Read again: another request could have paid since the list was read
      const now = (await openCustomers(userId)).customers.find((c) => c.key === customerKey)?.owed || 0;
      // Kept with the payment, so a receipt printed later says the same
      await Sale.updateMany(
        { userId, 'payments.key': key },
        { $set: { 'payments.$[p].owedAfter': now } },
        { arrayFilters: [{ 'p.key': key, 'p.owedAfter': null }] }
      );
      const [payment] = await getPayments(userId, { key });
      return { paid, owed: now, payment };
    }

    const before = open.find((s) => String(s._id) === String(next._id));
    const part = Math.min(left, next.owed);
    const paidAmount = money((before.paidAmount || 0) + part);
    // Only if nobody paid on this sale since it was read; else look again
    await Sale.updateOne(
      { _id: next._id, userId, paymentStatus: { $ne: 'paid' }, paidAmount: before.paidAmount ?? null, 'payments.key': { $ne: key } },
      {
        $set: { paidAmount, paymentStatus: part >= next.owed ? 'paid' : 'unpaid' },
        $push: { payments: { key, amount: part, method, at, ...seller } },
      }
    );
  }
  throw new Error('The payment could not be recorded.');
}

// Undo a payment entered by mistake. It stays on the sale, marked cancelled.
async function cancelPayment(userId, key) {
  let found = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const sales = await Sale.find({ userId, 'payments.key': key }).select('payments paidAmount').lean();
    const sale = sales.find((s) => s.payments.some((p) => p.key === key && !p.cancelledAt));
    if (!sale) {
      for (const s of sales) await syncLedger(userId, s._id);
      return found || sales.length > 0;
    }
    found = true;
    const { amount } = sale.payments.find((p) => p.key === key);
    await Sale.updateOne(
      { _id: sale._id, userId, paidAmount: sale.paidAmount, payments: { $elemMatch: { key, cancelledAt: null } } },
      { $set: { paidAmount: Math.max(0, money(sale.paidAmount - amount)), paymentStatus: 'unpaid', 'payments.$.cancelledAt': new Date() } }
    );
  }
  throw new Error('The payment could not be cancelled.');
}

// Fields for a new credit sale when the customer pays a part straight away
function paidNowFields(paidNow, total, seller, at = new Date()) {
  const amount = Math.min(money(Number(paidNow?.amount) || 0), total);
  if (!(amount > 0)) return {};
  return {
    paidAmount: amount,
    paymentStatus: amount >= total ? 'paid' : 'unpaid',
    payments: [{ key: `now-${new mongoose.Types.ObjectId()}`, amount, method: paidNow.method || 'cash', at, ...seller }],
  };
}

module.exports = { owedOn, groupByCustomer, getDebts, getPayments, syncLedger, recordPayment, cancelPayment, paidNowFields };
