const express = require('express');
const { body, param, query } = require('express-validator');
const Worker = require('../models/Worker');
const { protect } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/subscriptionAuth');
const { validate } = require('../middleware/validate');
const { hashPin, pinProblem, verifyPin, MAX_ACTIVE_WORKERS } = require('../services/workerService');
const { periodRange, getWorkerResults, MAX_DAYS } = require('../services/workerResults');
const { getShopTimeZone } = require('../utils/shopTime');

const router = express.Router();
router.use(protect);
// Pro feature: comes with every plan that includes the POS checkout
router.use(requireEntitlement('CHECKOUT'));

// Never send the PIN hash except in /roster
const publicWorker = (w) => ({ _id: w._id, name: w.name, isActive: w.isActive, createdAt: w.createdAt });

const nameRule = (chain) => chain.isString().trim().isLength({ min: 1, max: 60 }).withMessage('Enter a name of up to 60 characters.');
const pinRule = (chain) => chain.custom((pin) => {
  const problem = pinProblem(pin);
  if (problem) throw new Error(problem);
  return true;
});
const idRule = param('id').isMongoId().withMessage('Invalid worker ID');

const tooMany = async (userId) => (await Worker.countDocuments({ userId, isActive: true })) >= MAX_ACTIVE_WORKERS;
const TOO_MANY = `A shop can have up to ${MAX_ACTIVE_WORKERS} active workers. Switch one off first.`;

const fail = (res, err, message) => {
  if (err?.code === 11000) {
    return res.status(409).json({ message: 'A worker with this name already exists. Switched-off workers count too.' });
  }
  console.error('Workers error:', err);
  return res.status(500).json({ message });
};

// GET /api/workers
router.get('/', async (req, res) => {
  try {
    const workers = await Worker.find({ userId: req.user._id }).sort({ isActive: -1, nameKey: 1 }).lean();
    res.json(workers.map(publicWorker));
  } catch (err) {
    fail(res, err, 'Failed to load workers.');
  }
});

// GET /api/workers/roster - active workers with their PIN hashes, kept on the
// shop's device so PINs can be checked without internet
router.get('/roster', async (req, res) => {
  try {
    const workers = await Worker.find({ userId: req.user._id, isActive: true }).sort({ nameKey: 1 }).lean();
    res.set('Cache-Control', 'no-store');
    res.json(workers.map((w) => ({ _id: w._id, name: w.name, pin: w.pin })));
  } catch (err) {
    fail(res, err, 'Failed to load workers.');
  }
});

// GET /api/workers/results?period=today|week|month
// GET /api/workers/results?period=custom&from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/results', [
  query('period').optional().isIn(['today', 'week', 'month', 'custom']).withMessage('Invalid period'),
  query(['from', 'to']).optional().isString().withMessage('Invalid date'),
  validate,
], async (req, res) => {
  try {
    const range = periodRange(getShopTimeZone(req), req.query);
    if (!range) return res.status(400).json({ message: `Choose a start and end date, at most ${MAX_DAYS} days.` });
    res.json({ from: range.from, to: range.to, rows: await getWorkerResults(req.user._id, range) });
  } catch (err) {
    fail(res, err, 'Failed to load the results.');
  }
});

// GET /api/workers/today/:id - what one worker sold today. The worker sees this
// on a device in worker mode, where the results above are refused.
router.get('/today/:id', [idRule, validate], async (req, res) => {
  try {
    const range = periodRange(getShopTimeZone(req), { period: 'today' });
    const row = (await getWorkerResults(req.user._id, range)).find((r) => String(r.workerId) === req.params.id);
    if (!row) return res.status(404).json({ message: 'Worker not found.' });
    res.json({ sales: row.sales, revenue: row.revenue });
  } catch (err) {
    fail(res, err, 'Failed to load the sales.');
  }
});

// POST /api/workers
router.post('/', [nameRule(body('name')), pinRule(body('pin')), validate], async (req, res) => {
  try {
    if (await tooMany(req.user._id)) return res.status(400).json({ message: TOO_MANY });
    const { name, pin } = req.body;
    const worker = await Worker.create({
      userId: req.user._id, name, nameKey: name.toLowerCase(), pin: await hashPin(pin),
    });
    res.status(201).json(publicWorker(worker));
  } catch (err) {
    fail(res, err, 'Failed to add the worker.');
  }
});

// PUT /api/workers/:id - rename, change the PIN, or switch on/off
router.put('/:id', [
  idRule,
  nameRule(body('name').optional()),
  pinRule(body('pin').optional()),
  body('isActive').optional().isBoolean({ strict: true }).withMessage('Invalid status'),
  validate,
], async (req, res) => {
  try {
    const filter = { _id: req.params.id, userId: req.user._id };
    const worker = await Worker.findOne(filter).select('isActive').lean();
    if (!worker) return res.status(404).json({ message: 'Worker not found.' });

    const { name, pin, isActive } = req.body;
    if (isActive && !worker.isActive && await tooMany(req.user._id)) {
      return res.status(400).json({ message: TOO_MANY });
    }
    const changes = {};
    if (name !== undefined) Object.assign(changes, { name, nameKey: name.toLowerCase() });
    if (isActive !== undefined) changes.isActive = isActive;
    // A new PIN also lifts a lock left by wrong attempts
    if (pin !== undefined) Object.assign(changes, { pin: await hashPin(pin), failedAttempts: 0, lockUntil: null });

    const updated = await Worker.findOneAndUpdate(filter, { $set: changes }, { new: true }).lean();
    if (!updated) return res.status(404).json({ message: 'Worker not found.' });
    res.json(publicWorker(updated));
  } catch (err) {
    fail(res, err, 'Failed to update the worker.');
  }
});

// POST /api/workers/:id/verify - check a PIN.
// Never answers 401: the app signs the whole shop out on that status.
router.post('/:id/verify', [
  idRule,
  body('pin').isString().isLength({ max: 20 }).withMessage('Enter the PIN.'),
  validate,
], async (req, res) => {
  try {
    const result = await verifyPin(req.user._id, req.params.id, req.body.pin);
    if (result.status === 'ok') return res.json({ worker: publicWorker(result.worker) });
    if (result.status === 'not_found') {
      return res.status(404).json({ code: 'WORKER_NOT_FOUND', message: 'This worker no longer exists or is switched off.' });
    }
    if (result.status === 'locked') {
      const minutes = Math.max(1, Math.ceil((new Date(result.until) - Date.now()) / 60000));
      return res.status(423).json({ code: 'PIN_LOCKED', minutes, message: `Too many wrong PINs. Try again in ${minutes} minute(s).` });
    }
    return res.status(400).json({ code: 'WRONG_PIN', attemptsLeft: result.attemptsLeft, message: 'Wrong PIN.' });
  } catch (err) {
    fail(res, err, 'Failed to check the PIN.');
  }
});

module.exports = router;
