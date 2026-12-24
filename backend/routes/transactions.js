const express = require('express');
const mongoose = require('mongoose');
const escapeRegex = require('../utils/escapeRegex');
const { body, query, param } = require('express-validator');
const Transaction = require('../models/Transaction');
const Sale = require('../models/Sale');
const Order = require('../models/Order');
const { protect } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/subscriptionAuth');
const { validate } = require('../middleware/validate');
const { recordPayment, owedOn, syncLedger } = require('../services/debtService');

const router = express.Router();

// Apply auth middleware to all financial endpoints
router.use(protect);
// Pro feature: blocked for the free plan on the server, not only in the UI
router.use(requireEntitlement('FINANCE'));

// One-time backward compatibility seeding helper.
// The finance page fires several requests at once; each used to see "no
// transactions yet" and seed, so old sales were counted two or three times.
// Now one seed runs per user at a time (the API runs as a single process),
// and each record is an upsert keyed on what it records, so even a second
// run can't duplicate it.
const seedingByUser = new Map();
function seedHistoricalTransactions(userId) {
  const key = String(userId);
  if (!seedingByUser.has(key)) {
    seedingByUser.set(key, runHistoricalSeed(userId).finally(() => seedingByUser.delete(key)));
  }
  return seedingByUser.get(key);
}

async function runHistoricalSeed(userId) {
  try {
    const count = await Transaction.countDocuments({ userId });
    if (count > 0) return; // Has transactions, no need to seed

    console.log(`[Finance Seeder] Seeding historical records for user: ${userId}...`);

    // 1. Migrate Sales to Income
    const sales = await Sale.find({ userId })
      .populate('productId', 'productName')
      .lean();
    
    const saleTransactions = [];
    for (const sale of sales) {
      const isCreditUnpaid = sale.paymentMethod === 'credit' && sale.paymentStatus === 'unpaid';
      const type = isCreditUnpaid ? 'debit_waiting' : 'income';

      if (sale.items && sale.items.length > 0) {
        saleTransactions.push({
          userId,
          type,
          amount: sale.totalAmount || sale.revenue || 0,
          category: 'sales',
          source: 'sale',
          referenceId: sale._id,
          description: `Checkout sale #${sale._id} (${sale.items.length} items)`,
          date: sale.createdAt || new Date(),
        });
      } else {
        const prodName = sale.productId?.productName || 'Unknown Product';
        saleTransactions.push({
          userId,
          type,
          amount: sale.revenue || 0,
          category: 'sales',
          source: 'sale',
          referenceId: sale._id,
          description: `Sale of ${prodName} (x${sale.quantity || 1})`,
          date: sale.createdAt || new Date(),
        });
      }
    }

    // 2. Migrate Approved Orders to Expenses
    const orders = await Order.find({ userId, status: 'approved' }).lean();
    const orderTransactions = orders.map(order => ({
      userId,
      type: 'expense',
      amount: order.totalBuyingCost || 0,
      category: 'replenishment',
      source: 'order',
      referenceId: order._id,
      description: `Approved stock replenishment order ${order.orderNumber}`,
      date: order.approvedAt || order.createdAt || new Date(),
    }));

    const allTransactions = [...saleTransactions, ...orderTransactions];
    if (allTransactions.length > 0) {
      await Transaction.bulkWrite(
        allTransactions.map((t) => ({
          updateOne: {
            filter: { userId, source: t.source, referenceId: t.referenceId },
            update: { $setOnInsert: t },
            upsert: true,
          },
        })),
        { ordered: false }
      );
      console.log(`[Finance Seeder] Seeding finished. Inserted ${allTransactions.length} items.`);
    }
  } catch (err) {
    console.error('[Finance Seeder] Seeding error:', err.message);
  }
}

// GET /api/transactions
router.get('/', [
  query('from').optional().isISO8601().withMessage('Invalid start date format'),
  query('to').optional().isISO8601().withMessage('Invalid end date format'),
  query('type').optional().isIn(['income', 'expense', 'debit_waiting']).withMessage('Invalid transaction type'),
  query('category').optional().trim(),
  query('minAmount').optional().isFloat({ min: 0 }).toFloat(),
  query('maxAmount').optional().isFloat({ min: 0 }).toFloat(),
  query('search').optional().trim(),
  query('sortBy').optional().isIn(['date_desc', 'date_asc', 'amount_desc', 'amount_asc']),
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
  validate,
], async (req, res, next) => {
  try {
    const userId = req.user._id;

    // Run historical migration seeder
    await seedHistoricalTransactions(userId);

    const { from, to, type, category, minAmount, maxAmount, search, sortBy = 'date_desc', page = 1, limit = 50 } = req.query;

    const filter = { userId };

    // Date range filter
    if (from || to) {
      filter.date = {};
      if (from) filter.date.$gte = new Date(from);
      if (to) filter.date.$lte = new Date(to);
    }

    // Type filter
    if (type) {
      filter.type = type;
    }

    // Category filter
    if (category) {
      filter.category = new RegExp(escapeRegex(category), 'i');
    }

    // Amount bounds filter
    if (minAmount !== undefined || maxAmount !== undefined) {
      filter.amount = {};
      if (minAmount !== undefined) filter.amount.$gte = minAmount;
      if (maxAmount !== undefined) filter.amount.$lte = maxAmount;
    }

    // Keyword search in memo
    if (search) {
      filter.description = new RegExp(escapeRegex(search), 'i');
    }

    // Sorting rule configuration
    let sortRule = { date: -1 };
    if (sortBy === 'date_asc') sortRule = { date: 1 };
    else if (sortBy === 'amount_desc') sortRule = { amount: -1 };
    else if (sortBy === 'amount_asc') sortRule = { amount: 1 };

    const skip = (page - 1) * limit;

    // Fetch matching logs and the all-time totals. The totals are summed in
    // the database: loading every transaction a shop ever made on each page
    // view got slower every day.
    const [transactions, totalCount, totalsByType] = await Promise.all([
      Transaction.find(filter).sort(sortRule).skip(skip).limit(limit).lean(),
      Transaction.countDocuments(filter),
      Transaction.aggregate([
        { $match: { userId } },
        { $group: { _id: '$type', total: { $sum: '$amount' } } },
      ]),
    ]);

    const totalOf = (type) => totalsByType.find((t) => t._id === type)?.total || 0;
    const totalIncome = totalOf('income');
    const totalExpense = totalOf('expense');
    const totalReceivables = totalOf('debit_waiting');

    res.json({
      transactions,
      pagination: {
        total: totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
      summary: {
        totalIncome,
        totalExpense,
        totalReceivables,
        netCashFlow: totalIncome - totalExpense,
      }
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/transactions/:id/pay
router.patch('/:id/pay', [
  param('id').isMongoId().withMessage('Invalid transaction ID'),
  validate,
], async (req, res, next) => {
  try {
    // A credit sale: record a payment of all that is still owed
    const waiting = await Transaction.findOne({ _id: req.params.id, userId: req.user._id, type: 'debit_waiting', source: 'sale' }).lean();
    const sale = waiting?.referenceId && await Sale.findOne({ _id: waiting.referenceId, userId: req.user._id }).lean();
    if (sale && (owedOn(sale) > 0 || sale.payments?.length)) {
      const { error } = await recordPayment(req.user._id, { saleId: sale._id, method: 'cash', key: `all-${new mongoose.Types.ObjectId()}` });
      // Paid by another tap a moment ago: that payment is already the income
      if (error) await syncLedger(req.user._id, sale._id);
      if (error) return res.status(400).json({ message: 'Only transactions waiting for payment can be marked as paid.' });
      return res.json({ message: 'Transaction marked as paid successfully.' });
    }

    // Atomic: two taps on "mark paid" must not both apply
    const transaction = await Transaction.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id, type: 'debit_waiting' },
      [{ $set: { type: 'income', description: { $concat: ['[PAID] ', { $ifNull: ['$description', ''] }] } } }],
      { new: true, updatePipeline: true }
    );
    if (!transaction) {
      const exists = await Transaction.exists({ _id: req.params.id, userId: req.user._id });
      if (!exists) {
        return res.status(404).json({ message: 'Transaction not found.' });
      }
      return res.status(400).json({ message: 'Only transactions waiting for payment can be marked as paid.' });
    }

    // If it has a referenceId pointing to a Sale, update the Sale's paymentStatus to 'paid'
    if (transaction.referenceId && transaction.source === 'sale') {
      await Sale.findOneAndUpdate(
        { _id: transaction.referenceId, userId: req.user._id },
        { paymentStatus: 'paid' }
      );
    }

    res.json({ message: 'Transaction marked as paid successfully.', transaction });
  } catch (err) {
    next(err);
  }
});

// POST /api/transactions
router.post('/', [
  body('type').isIn(['income', 'expense']).withMessage('Transaction type must be income or expense'),
  body('amount').isFloat({ min: 0.01 }).withMessage('Amount must be greater than 0'),
  body('category').trim().notEmpty().withMessage('Category is required'),
  body('description').optional().trim().isLength({ max: 500 }).withMessage('Memo description cannot exceed 500 characters'),
  body('date').optional({ values: 'falsy' }).isISO8601().withMessage('Must be a valid ISO8601 date'),
  validate,
], async (req, res, next) => {
  try {
    const { type, amount, category, description, date } = req.body;

    const transaction = await Transaction.create({
      userId: req.user._id,
      type,
      amount: parseFloat(amount),
      category: category.toLowerCase(),
      source: 'manual',
      description: description || `Manual ${type} entry`,
      date: date ? new Date(date) : new Date(),
    });

    res.status(201).json(transaction);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/transactions/:id  (void a manual transaction)
router.delete('/:id', [
  param('id').isMongoId().withMessage('Invalid transaction ID'),
  validate,
], async (req, res, next) => {
  try {
    const transaction = await Transaction.findOne({ _id: req.params.id, userId: req.user._id });
    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found.' });
    }

    if (transaction.source !== 'manual') {
      return res.status(400).json({ message: 'Only manual transactions can be deleted. Sales or Replenishment transactions are managed by their original files.' });
    }

    await transaction.deleteOne();
    res.json({ message: 'Manual transaction record voided successfully.' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
