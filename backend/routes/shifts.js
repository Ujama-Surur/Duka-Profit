const express = require('express');
const { body, param, query } = require('express-validator');
const Shift = require('../models/Shift');
const Worker = require('../models/Worker');
const Sale = require('../models/Sale');
const { protect } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/subscriptionAuth');
const { validate } = require('../middleware/validate');
const { periodRange, MAX_DAYS } = require('../services/workerResults');
const { getShopTimeZone } = require('../utils/shopTime');

const router = express.Router();
router.use(protect);
router.use(requireEntitlement('CHECKOUT'));

const MAX_LISTED = 200;
const YEAR_MS = 366 * 24 * 60 * 60 * 1000;
const money = (n) => Math.round((n || 0) * 100) / 100;

// What the worker's device may know. It never gets the expected cash: the
// worker counts without knowing what the drawer should hold.
const view = (s) => ({
  key: s.key, workerId: s.workerId, workerName: s.workerName, isOpen: s.isOpen,
  openedAt: s.openedAt, openingCash: s.openingCash, closedAt: s.closedAt, closingCash: s.closingCash,
});

// Times come from the device only for shifts started or ended offline. A
// clock that is ahead, or a time that makes no sense, becomes now.
const timeOr = (value) => {
  const t = value ? new Date(value).getTime() : NaN;
  const now = Date.now();
  return new Date(t <= now && t > now - YEAR_MS ? t : now);
};

const cashRule = (field) => body(field).isFloat({ min: 0, max: 1e12 }).withMessage('Enter the cash amount.').toFloat();
const fail = (res, err) => {
  console.error('Shifts error:', err);
  res.status(500).json({ message: 'Something went wrong with the shift. Please try again.' });
};

// GET /api/shifts?period=... - for the owner: expected cash and difference
router.get('/', [
  query('period').optional().isIn(['today', 'week', 'month', 'custom']).withMessage('Invalid period'),
  query(['from', 'to']).optional().isString().withMessage('Invalid date'),
  validate,
], async (req, res) => {
  try {
    const range = periodRange(getShopTimeZone(req), req.query);
    if (!range) return res.status(400).json({ message: `Choose a start and end date, at most ${MAX_DAYS} days.` });
    const userId = req.user._id;
    const inRange = { $gte: range.start, $lt: range.end };

    const [shifts, outside] = await Promise.all([
      Shift.aggregate([
        // Open shifts are always listed, so a forgotten one is noticed
        { $match: { userId, $or: [{ openedAt: inRange }, { isOpen: true }] } },
        { $sort: { isOpen: -1, openedAt: -1 } },
        { $limit: MAX_LISTED + 1 },
        {
          $lookup: {
            from: Sale.collection.name,
            let: { key: '$key', worker: '$workerId', closedAt: '$closedAt' },
            pipeline: [
              { $match: { $expr: { $and: [{ $eq: ['$userId', userId] }, { $eq: ['$shiftKey', '$$key'] }] } } },
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$workerId', '$$worker'] },
                      // Cancelled during the shift: the money went back. Cancelled
                      // after the count: it was still in the drawer.
                      { $or: [
                        { $eq: [{ $ifNull: ['$voidedAt', null] }, null] },
                        { $and: [{ $ne: ['$$closedAt', null] }, { $gt: ['$voidedAt', '$$closedAt'] }] },
                      ] },
                    ],
                  },
                },
              },
              { $group: {
                _id: null,
                count: { $sum: 1 },
                cash: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$paymentMethod', 'cash'] }, 'cash'] }, '$revenue', 0] } },
              } },
            ],
            as: 'sold',
          },
        },
      ]),
      // Cash that no count covers
      Sale.aggregate([
        { $match: { userId, createdAt: inRange, workerId: { $ne: null }, shiftKey: null, paymentMethod: 'cash' } },
        { $group: { _id: null, cash: { $sum: '$revenue' } } },
      ]),
    ]);

    // Credit paid back in cash also goes into the drawer. A payment cancelled
    // after the count was still in it, like a cancelled sale above.
    const debtCash = await Sale.aggregate([
      // Naming voidedAt keeps voided sales in (see models/Sale.js)
      { $match: { userId, voidedAt: { $ne: 0 }, $or: [{ 'payments.shiftKey': { $in: shifts.map((s) => s.key) } }, { 'payments.at': inRange }] } },
      { $unwind: '$payments' },
      { $match: { 'payments.method': 'cash', 'payments.workerId': { $ne: null } } },
      { $replaceRoot: { newRoot: '$payments' } },
    ]);
    const paidBackIn = (s) => debtCash
      .filter((p) => p.shiftKey === s.key && String(p.workerId) === String(s.workerId)
        && (!p.cancelledAt || (s.closedAt && p.cancelledAt > s.closedAt)))
      .reduce((sum, p) => sum + p.amount, 0);
    const paidBackOutside = debtCash
      .filter((p) => !p.shiftKey && !p.cancelledAt && p.at >= range.start && p.at < range.end)
      .reduce((sum, p) => sum + p.amount, 0);

    res.json({
      more: shifts.length > MAX_LISTED,
      cashOutsideShifts: money((outside[0]?.cash || 0) + paidBackOutside),
      shifts: shifts.slice(0, MAX_LISTED).map((s) => {
        const cashSales = money(s.sold[0]?.cash);
        const cashDebts = money(paidBackIn(s));
        const expectedCash = money(s.openingCash + cashSales + cashDebts);
        return {
          ...view(s),
          closedByOwner: s.closedByOwner,
          note: s.note,
          sales: s.sold[0]?.count || 0,
          cashSales,
          cashDebts,
          expectedCash,
          difference: s.isOpen ? null : money(s.closingCash - expectedCash),
        };
      }),
    });
  } catch (err) {
    fail(res, err);
  }
});

// GET /api/shifts/current/:workerId - the worker's open shift, and who else
// has one open (they may be sharing the drawer)
router.get('/current/:workerId', [param('workerId').isMongoId(), validate], async (req, res) => {
  try {
    const open = await Shift.find({ userId: req.user._id, isOpen: true }).lean();
    const mine = open.find((s) => String(s.workerId) === req.params.workerId);
    res.json({ shift: mine ? view(mine) : null, othersOpen: open.filter((s) => s !== mine).map((s) => s.workerName) });
  } catch (err) {
    fail(res, err);
  }
});

// PUT /api/shifts/:key - start a shift, or end it when closingCash is given.
// Safe to repeat. Ending carries the start too, so a shift that was never
// uploaded is recorded in one go. A saved count can't be changed afterwards.
router.put('/:key', [
  param('key').matches(/^[\w-]{8,100}$/).withMessage('Invalid shift'),
  body('workerId').isMongoId().withMessage('Invalid worker ID'),
  cashRule('openingCash'),
  cashRule('closingCash').optional(),
  body('note').optional().isString().trim().isLength({ max: 300 }).withMessage('The note is too long.'),
  body(['openedAt', 'closedAt']).optional().isISO8601().withMessage('Invalid time'),
  validate,
], async (req, res) => {
  try {
    const userId = req.user._id;
    const { key } = req.params;
    const { workerId, openingCash, closingCash, note } = req.body;
    const ending = closingCash !== undefined;
    const endFields = (openedAt) => ({
      isOpen: false,
      closedAt: new Date(Math.max(timeOr(req.body.closedAt), openedAt)),
      closingCash,
      note: note || undefined,
      closedByOwner: req.body.byOwner === true && !req.workerMode,
    });

    let shift = await Shift.findOne({ userId, key });
    if (!shift) {
      const worker = await Worker.findOne({ _id: workerId, userId }).select('name').lean();
      if (!worker) return res.status(404).json({ message: 'Worker not found.' });
      const openedAt = timeOr(req.body.openedAt);
      try {
        shift = await Shift.create({
          userId, key, workerId, workerName: worker.name, openedAt, openingCash,
          ...(ending ? endFields(openedAt) : {}),
        });
        return res.status(201).json(view(shift));
      } catch (err) {
        if (err.code !== 11000) throw err;
        shift = await Shift.findOne({ userId, key }); // the same request, sent twice
        if (!shift) {
          const open = await Shift.findOne({ userId, workerId, isOpen: true }).lean();
          return res.status(409).json({ code: 'SHIFT_OPEN', message: 'This worker already has an open shift.', shift: open && view(open) });
        }
      }
    }
    if (String(shift.workerId) !== workerId) return res.status(404).json({ message: 'Shift not found.' });
    if (!ending) return res.json(view(shift));

    const ended = await Shift.findOneAndUpdate(
      { _id: shift._id, isOpen: true },
      { $set: endFields(shift.openedAt) },
      { returnDocument: 'after', runValidators: true }
    );
    if (ended) return res.json(view(ended));
    // Already ended: a repeat of the same request, or by someone else
    const saved = await Shift.findById(shift._id);
    res.json({ ...view(saved), alreadyEnded: saved.closingCash !== closingCash });
  } catch (err) {
    fail(res, err);
  }
});

module.exports = router;
