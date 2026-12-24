const express = require('express');
const { body, param } = require('express-validator');
const { protect } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/subscriptionAuth');
const { validate } = require('../middleware/validate');
const { saleWorkerFields } = require('../services/workerService');
const { getDebts, getPayments, recordPayment, cancelPayment } = require('../services/debtService');

const router = express.Router();
router.use(protect);
router.use(requireEntitlement('CHECKOUT'));

const fail = (res, err) => {
  console.error('Debts error:', err);
  res.status(500).json({ message: 'Something went wrong with the customer debts. Please try again.' });
};
const KEY = /^[\w-]{8,100}$/;

// GET /api/debts - who owes what. Past payments are for the owner only.
router.get('/', async (req, res) => {
  try {
    const [debts, payments] = await Promise.all([
      getDebts(req.user._id),
      req.workerMode ? undefined : getPayments(req.user._id),
    ]);
    res.json({ ...debts, payments });
  } catch (err) {
    fail(res, err);
  }
});

// POST /api/debts/payments - a customer pays all or a part. `key` is made on
// the device and reused on a retry, so a payment is never counted twice.
router.post('/payments', [
  body('customerKey').isString().isLength({ min: 1, max: 1000 }).withMessage('Choose a customer.'),
  body('amount').isFloat({ min: 0.01, max: 1e12 }).withMessage('Enter the amount.').toFloat(),
  body('method').isIn(['cash', 'momo', 'card', 'bank']).withMessage('Invalid payment method'),
  body('key').isString().matches(KEY).withMessage('Invalid payment'),
  validate,
], async (req, res) => {
  try {
    const { customerKey, method, key } = req.body;
    const amount = Math.round(req.body.amount * 100) / 100;
    const seller = await saleWorkerFields(req.user._id, req.body);
    const result = await recordPayment(req.user._id, { customerKey, amount, method, key, seller });
    if (result.error === 'TOO_MUCH') {
      return res.status(400).json({ code: 'TOO_MUCH', owed: result.owed, message: `This customer owes ${result.owed.toLocaleString('en-US')}.` });
    }
    if (result.error) return res.status(404).json({ code: 'NO_DEBT', message: 'This customer owes nothing now.' });
    res.status(201).json(result);
  } catch (err) {
    fail(res, err);
  }
});

// DELETE /api/debts/payments/:key - undo a mistake (owner only: worker mode
// devices are refused by middleware/workerMode.js)
router.delete('/payments/:key', [param('key').matches(KEY).withMessage('Invalid payment'), validate], async (req, res) => {
  try {
    if (!(await cancelPayment(req.user._id, req.params.key))) return res.status(404).json({ message: 'Payment not found.' });
    res.json({ message: 'Payment cancelled.' });
  } catch (err) {
    fail(res, err);
  }
});

module.exports = router;
