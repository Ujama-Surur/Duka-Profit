const { startOfDay, startOfWeek, startOfMonth, addDays } = require('date-fns');
const Sale = require('../models/Sale');
const Worker = require('../models/Worker');
const { inZone, zonedDay, dayKey } = require('../utils/shopTime');

const METHODS = ['cash', 'momo', 'card', 'bank', 'credit'];
const MAX_DAYS = 366;

const money = (n) => Math.round((n || 0) * 100) / 100;
// Mongo stores plain dates; a TZDate only carries the zone for the maths
const plain = (d) => new Date(d.getTime());

// First moment of the period and first moment after it, on the shop's clock.
// Every period ends today, except a custom one. Null when the dates are wrong.
function periodRange(tz, { period = 'today', from, to }, now = Date.now()) {
  const today = inZone(tz, now);
  let start;
  let last = startOfDay(today);
  if (period === 'custom') {
    const day = (text) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text || '')) return null;
      const date = zonedDay(tz, ...text.split('-').map(Number));
      return dayKey(tz, date) === text ? date : null; // refuses 2026-02-31
    };
    start = day(from);
    last = day(to);
    if (!start || !last || start > last || addDays(start, MAX_DAYS) <= last) return null;
  } else if (period === 'month') start = startOfMonth(today);
  else if (period === 'week') start = startOfWeek(today, { weekStartsOn: 1 });
  else start = last;
  return { start: plain(start), end: plain(addDays(last, 1)), from: dayKey(tz, start), to: dayKey(tz, last) };
}

const emptyRow = (worker) => ({
  workerId: worker ? worker._id : null,
  name: worker ? worker.name : null,
  isActive: worker ? worker.isActive : null,
  sales: 0,
  revenue: 0,
  profit: 0,
  unpaidCredit: 0,
  discounts: 0,
  cancelled: 0,
  cancelledAmount: 0,
  byMethod: Object.fromEntries(METHODS.map((m) => [m, 0])),
});

// One row per worker, best revenue first. Active workers without sales are
// listed with zeros; the "not assigned" row (workerId null) comes last.
async function getWorkerResults(userId, { start, end }) {
  const createdAt = { $gte: start, $lt: end };
  const [workers, sold, cancelled] = await Promise.all([
    Worker.find({ userId }).select('name isActive').lean(),
    // Cancelled sales are left out by the Sale model
    Sale.aggregate([
      { $match: { userId, createdAt } },
      {
        $group: {
          _id: { worker: '$workerId', method: { $ifNull: ['$paymentMethod', 'cash'] } },
          sales: { $sum: 1 },
          revenue: { $sum: '$revenue' },
          profit: { $sum: '$profit' },
          discounts: { $sum: '$discount' },
          unpaid: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'unpaid'] }, { $subtract: ['$revenue', { $ifNull: ['$paidAmount', 0] }] }, 0] } },
        },
      },
    ]),
    Sale.aggregate([
      { $match: { userId, createdAt, voidedAt: { $ne: null } } },
      { $group: { _id: '$workerId', count: { $sum: 1 }, amount: { $sum: '$revenue' } } },
    ]),
  ]);

  const known = new Map(workers.map((w) => [String(w._id), w]));
  const rows = new Map();
  const rowFor = (workerId) => {
    const worker = workerId ? known.get(String(workerId)) : undefined;
    const key = worker ? String(worker._id) : 'none';
    if (!rows.has(key)) rows.set(key, emptyRow(worker));
    return rows.get(key);
  };
  for (const w of workers) if (w.isActive) rowFor(w._id);
  for (const g of sold) {
    const row = rowFor(g._id.worker);
    row.sales += g.sales;
    row.revenue += g.revenue;
    row.profit += g.profit;
    row.discounts += g.discounts;
    row.byMethod[g._id.method] += g.revenue;
    // Cash sales are also stored as "unpaid": only credit is really owed
    if (g._id.method === 'credit') row.unpaidCredit += g.unpaid;
  }
  for (const g of cancelled) {
    const row = rowFor(g._id);
    row.cancelled += g.count;
    row.cancelledAmount += g.amount;
  }

  const list = [...rows.values()];
  for (const row of list) {
    for (const key of ['revenue', 'profit', 'discounts', 'unpaidCredit', 'cancelledAmount']) row[key] = money(row[key]);
    for (const m of METHODS) row.byMethod[m] = money(row.byMethod[m]);
  }
  return list.sort((a, b) =>
    (a.workerId === null) - (b.workerId === null) || b.revenue - a.revenue || (a.name || '').localeCompare(b.name || ''));
}

module.exports = { periodRange, getWorkerResults, MAX_DAYS };
