const express = require('express');
const { body, query, param } = require('express-validator');
const mongoose = require('mongoose');
const { startOfDay } = require('date-fns');
const Sale = require('../models/Sale');
const Product = require('../models/Product');
const { protect } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { getShopTimeZone, dayKey, inZone } = require('../utils/shopTime');
const { premiumOrAdmin } = require('../middleware/premiumAuth');
const { saleWorkerFields } = require('../services/workerService');

const router = express.Router();

router.use(protect);

// Idempotency: the client sends one key (offlineSyncId) per sale and reuses it
// on every retry. A request whose response was lost (timeout on a slow
// network) and is then retried must not record the sale or take stock twice.
// The unique index { userId, offlineSyncId } settles two concurrent retries.
const syncKeyRule = (field) =>
  body(field).optional({ values: 'falsy' }).isString().trim().isLength({ max: 100 })
    .withMessage('Invalid sale key');

const cleanKey = (key) => (typeof key === 'string' && key.trim() ? key.trim() : undefined);

async function findSingleSaleByKey(userId, key) {
  const existing = await Sale.findOne({ userId, offlineSyncId: key })
    .setOptions({ includeVoided: true })
    .populate('productId', 'productName category costPrice sellingPrice')
    .lean();
  return existing ? { ...existing, product: existing.productId, alreadySynced: true } : null;
}

// Sales made offline are uploaded later. They carry the time they were made
// (soldAt) and the price the customer was charged, so reports put them on the
// right day at the right amount instead of the sync time and today's price.
// A time in the future (device clock ahead) becomes now; anything older than
// a year is ignored (sync time is used).
const DAY_MS = 24 * 60 * 60 * 1000;
function resolveSoldAt(value) {
  if (!value) return undefined;
  const t = new Date(value);
  if (Number.isNaN(t.getTime())) return undefined;
  const now = Date.now();
  if (t.getTime() > now) return new Date(now);
  if (t.getTime() < now - 366 * DAY_MS) return undefined;
  return t;
}
const chargedPrice = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

const isDuplicateKeyError = (err) => err && err.code === 11000 && err.keyPattern && err.keyPattern.offlineSyncId;

// GET /api/sales
router.get('/', [
  query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('from').optional().isISO8601(),
  query('to').optional().isISO8601(),
  validate,
], async (req, res) => {
  try {
    const { limit = 50, page = 1, from, to } = req.query;
    const skip = (page - 1) * limit;

    const filter = { userId: req.user._id };
    if (from || to) {
      filter.createdAt = {};
      if (from) filter.createdAt.$gte = new Date(from);
      if (to) filter.createdAt.$lte = new Date(to);
    }

    // On a device in worker mode: only the chosen worker's sales, only today
    if (req.workerMode) {
      const { workerId } = req.query;
      if (typeof workerId !== 'string' || !mongoose.isObjectIdOrHexString(workerId)) return res.json([]);
      const today = new Date(startOfDay(inZone(getShopTimeZone(req))).getTime());
      filter.workerId = workerId;
      if (!(filter.createdAt?.$gte > today)) filter.createdAt = { ...filter.createdAt, $gte: today };
    }

    const [sales, total] = await Promise.all([
      Sale.find(filter)
        .populate('productId', 'productName category costPrice sellingPrice')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Sale.countDocuments(filter),
    ]);

    // Normalize sales data - handle both single-item and checkout sales
    const normalizedSales = [];
    for (const sale of sales) {
      if (sale.items && sale.items.length > 0) {
        // Checkout sale with multiple items - expand into individual sale records
        for (const item of sale.items) {
          normalizedSales.push({
            _id: sale._id,
            createdAt: sale.createdAt,
            productId: item.productId || null,
            productName: item.productName,
            category: item.category || 'other',
            costPrice: item.costPrice,
            sellingPrice: item.unitPrice,
            quantity: item.quantity,
            revenue: item.subtotal,
            profit: (item.unitPrice - item.costPrice) * item.quantity,
            costPriceSnapshot: item.costPrice,
            sellingPriceSnapshot: item.unitPrice,
            paymentMethod: sale.paymentMethod,
            customerName: sale.customerName,
            customerPhone: sale.customerPhone,
            workerId: sale.workerId,
            workerName: sale.workerName,
            isCheckout: true,
          });
        }
      } else {
        // Single-item sale
        normalizedSales.push({
          ...sale,
          productName: sale.productId?.productName,
          category: sale.productId?.category,
          isCheckout: false,
        });
      }
    }

    // Remap for frontend convenience
    const mapped = normalizedSales.map(s => ({
      ...s,
      product: {
        _id: s.productId,
        productName: s.productName,
        category: s.category,
        costPrice: s.costPrice,
        sellingPrice: s.sellingPrice,
      },
      productId: s.productId,
    }));

    res.json(mapped);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch sales.' });
  }
});

// POST /api/sales
router.post('/', [
  body('productId').isMongoId().withMessage('Invalid product ID'),
  body('quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1'),
  syncKeyRule('offlineSyncId'),
  validate,
], async (req, res) => {
  let product = null;
  let sale = null;
  let recorded = false;
  const parsedQuantity = parseInt(req.body.quantity);
  const saleKey = cleanKey(req.body.offlineSyncId);
  try {
    const { productId, paymentMethod = 'cash', customerName, customerPhone } = req.body;

    if (saleKey) {
      const existing = await findSingleSaleByKey(req.user._id, saleKey);
      if (existing) return res.status(200).json(existing);
    }

    if (!['cash', 'momo', 'card', 'bank', 'credit'].includes(paymentMethod)) {
      return res.status(400).json({ message: 'Invalid payment method.' });
    }

    if (paymentMethod === 'credit' && (!customerName || !customerName.trim())) {
      return res.status(400).json({ message: 'Customer name is required for credit sales.' });
    }

    const seller = await saleWorkerFields(req.user._id, req.body.workerId);

    // Atomically decrement stock if sufficient stock exists
    product = await Product.findOneAndUpdate(
      { _id: productId, userId: req.user._id, isActive: true, stock: { $gte: parsedQuantity } },
      { $inc: { stock: -parsedQuantity } },
      { new: true }
    );

    if (!product) {
      const existingProduct = await Product.findOne({ _id: productId, userId: req.user._id, isActive: true });
      if (!existingProduct) return res.status(404).json({ message: 'Product not found.' });

      return res.status(400).json({ 
        message: 'Insufficient stock.',
        availableStock: existingProduct.stock,
        requestedQuantity: parsedQuantity
      });
    }

    // Create sale
    sale = await Sale.create({
      userId: req.user._id,
      productId: product._id,
      quantity: parsedQuantity,
      costPriceSnapshot: product.costPrice,
      sellingPriceSnapshot: product.sellingPrice,
      paymentMethod,
      customerName: paymentMethod === 'credit' ? customerName : undefined,
      customerPhone: paymentMethod === 'credit' ? customerPhone : undefined,
      offlineSyncId: saleKey,
      ...seller,
      profit: 0,   // calculated in pre-save
      revenue: 0,  // calculated in pre-save
    });

    const transactionDesc = paymentMethod === 'credit'
      ? `Credit Sale of ${product.productName} (x${parsedQuantity}) to ${customerName}`
      : `Sale of ${product.productName} (x${parsedQuantity}) [${paymentMethod.toUpperCase()}]`;

    // Create automatic Financial income transaction log
    const Transaction = require('../models/Transaction');
    await Transaction.create({
      userId: req.user._id,
      type: paymentMethod === 'credit' ? 'debit_waiting' : 'income',
      amount: sale.revenue || (product.sellingPrice * parsedQuantity),
      category: 'sales',
      source: 'sale',
      referenceId: sale._id,
      description: transactionDesc,
      date: sale.createdAt || new Date(),
    });
    recorded = true;

    // Re-fetch with product populated
    const populated = await Sale.findById(sale._id)
      .populate('productId', 'productName category costPrice sellingPrice')
      .lean();

    res.status(201).json({ 
      ...populated, 
      product: populated.productId,
      remainingStock: product.stock
    });
  } catch (err) {
    // Sale, stock and finance entry are all saved; only the reply failed
    if (recorded) {
      return res.status(201).json({ ...sale.toObject(), remainingStock: product.stock });
    }
    if (product) {
      await Product.findByIdAndUpdate(product._id, {
        $inc: { stock: parsedQuantity }
      }).catch(() => {});
    }
    // Stock was given back, so the sale must not stay recorded either
    if (sale) {
      await Sale.deleteOne({ _id: sale._id }).catch(() => {});
    }
    // A concurrent retry with the same key won the race: return its sale
    if (saleKey && isDuplicateKeyError(err)) {
      const existing = await findSingleSaleByKey(req.user._id, saleKey).catch(() => null);
      if (existing) return res.status(200).json(existing);
    }
    console.error('Sale error:', err);
    res.status(500).json({ message: 'Failed to record sale.' });
  }
});

// POST /api/sales/checkout (multi-item checkout)
router.post('/checkout', premiumOrAdmin, [
  body('items').isArray().withMessage('Items must be an array'),
  body('items.*.productId').isMongoId().withMessage('Invalid product ID'),
  body('items.*.quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1'),
  body('paymentMethod').optional().isIn(['cash', 'momo', 'card', 'bank', 'credit']).withMessage('Invalid payment method'),
  syncKeyRule('offlineSyncId'),
  body('soldAt').optional({ values: 'falsy' }).isISO8601().withMessage('Invalid sale time'),
  body('items.*.unitPrice').optional({ values: 'null' }).isFloat({ min: 0 }).withMessage('Invalid unit price'),
  validate,
 ], async (req, res) => {
   const decrementedItems = [];
   let sale = null;
   const saleKey = cleanKey(req.body.offlineSyncId);
   // Only an offline sale being uploaded carries soldAt; its prices are the
   // ones the customer actually paid. Live sales always use current prices.
   const soldAt = resolveSoldAt(req.body.soldAt);
   try {
     const { items, paymentMethod = 'cash', customerName, customerPhone } = req.body;

     if (saleKey) {
       const existing = await Sale.findOne({ userId: req.user._id, offlineSyncId: saleKey }).setOptions({ includeVoided: true });
       if (existing) return res.status(200).json(existing);
     }

     if (paymentMethod === 'credit' && (!customerName || !customerName.trim())) {
       return res.status(400).json({ message: 'Customer name is required for credit checkout.' });
     }

     const seller = await saleWorkerFields(req.user._id, req.body.workerId);

     // Atomically decrement stock item by item to prevent race conditions & overselling
     let failureReason = null;
     for (const item of items) {
       const qty = parseInt(item.quantity);
       const updatedProduct = await Product.findOneAndUpdate(
         { _id: item.productId, userId: req.user._id, isActive: true, stock: { $gte: qty } },
         { $inc: { stock: -qty } },
         { new: true }
       );

       if (!updatedProduct) {
         const existingProduct = await Product.findOne({ _id: item.productId, userId: req.user._id, isActive: true });
         if (!existingProduct) {
           failureReason = { status: 404, message: `Product ${item.productId} not found.` };
         } else {
           failureReason = {
             status: 400,
             message: `Insufficient stock for ${existingProduct.productName}.`,
             availableStock: existingProduct.stock,
             requestedQuantity: qty,
           };
         }
         break;
       }

       decrementedItems.push({
         productId: item.productId,
         quantity: qty,
         product: updatedProduct,
         chargedPrice: soldAt ? chargedPrice(item.unitPrice) : undefined,
       });
     }

     // If any item failed stock verification, rollback previously decremented items
     if (failureReason) {
       for (const dec of decrementedItems) {
         await Product.findByIdAndUpdate(dec.productId, {
           $inc: { stock: dec.quantity }
         }).catch(() => {});
       }
       return res.status(failureReason.status).json(failureReason);
     }

     // Calculate totals using the verified products
     let totalAmount = 0;
     let totalProfit = 0;
     const saleItems = decrementedItems.map(item => {
       const product = item.product;
       const unitPrice = item.chargedPrice !== undefined ? item.chargedPrice : product.sellingPrice;
       const subtotal = unitPrice * item.quantity;
       const profit = (unitPrice - product.costPrice) * item.quantity;
       totalAmount += subtotal;
       totalProfit += profit;
       return {
         productId: product._id,
         productName: product.productName,
         category: product.category,
         unitType: product.unitType,
         quantity: item.quantity,
         unitPrice,
         costPrice: product.costPrice,
         subtotal,
       };
     });

     // Create sale record with all items
     sale = await Sale.create({
       userId: req.user._id,
       items: saleItems,
       totalAmount,
       totalProfit,
       offlineSyncId: saleKey,
       ...seller,
       ...(soldAt ? { createdAt: soldAt } : {}),
       paymentMethod,
       customerName: paymentMethod === 'credit' ? customerName : undefined,
       customerPhone: paymentMethod === 'credit' ? customerPhone : undefined,
       profit: totalProfit,
       revenue: totalAmount,
     });

     const transactionDesc = paymentMethod === 'credit'
       ? `Credit Checkout sale #${sale._id} (${saleItems.length} items) to ${customerName}`
       : `Checkout sale #${sale._id} (${saleItems.length} items) [${paymentMethod.toUpperCase()}]`;

     // Create automatic Financial income transaction log
     const Transaction = require('../models/Transaction');
     await Transaction.create({
       userId: req.user._id,
       type: paymentMethod === 'credit' ? 'debit_waiting' : 'income',
       amount: totalAmount,
       category: 'sales',
       source: 'sale',
       referenceId: sale._id,
       description: transactionDesc,
       date: sale.createdAt || new Date(),
     });

    res.status(201).json(sale);
  } catch (err) {
    // Rollback stock for all decremented items if creation fails
    if (decrementedItems.length > 0) {
      for (const dec of decrementedItems) {
        await Product.findByIdAndUpdate(dec.productId, {
          $inc: { stock: dec.quantity }
        }).catch(() => {});
      }
    }
    // Stock was given back, so the sale must not stay recorded either
    if (sale) {
      await Sale.deleteOne({ _id: sale._id }).catch(() => {});
    }
    // A concurrent retry with the same key won the race: return its sale
    if (saleKey && isDuplicateKeyError(err)) {
      const existing = await Sale.findOne({ userId: req.user._id, offlineSyncId: saleKey }).setOptions({ includeVoided: true }).catch(() => null);
      if (existing) return res.status(200).json(existing);
    }
    console.error('Checkout error:', err);
    res.status(500).json({ message: 'Failed to complete checkout.' });
  }
});

// POST /api/sales/batch-sync (sync multiple offline sales)
router.post('/batch-sync', [
  body('sales').isArray({ max: 500 }).withMessage('Sales must be an array of at most 500 items'),
  body('sales.*.productId').isMongoId().withMessage('Invalid product ID'),
  body('sales.*.quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1'),
  body('sales.*.soldAt').optional({ values: 'falsy' }).isISO8601().withMessage('Invalid sale time'),
  body('sales.*.unitPrice').optional({ values: 'null' }).isFloat({ min: 0 }).withMessage('Invalid unit price'),
  validate,
], async (req, res) => {
  try {
    const { sales } = req.body;
    const results = [];
    const errors = [];

    // Process each sale
    for (const saleData of sales) {
      try {
        const { productId, quantity, paymentMethod = 'cash', customerName, customerPhone, offlineSyncId } = saleData;
        const soldAt = resolveSoldAt(saleData.soldAt);
        const paidPrice = soldAt ? chargedPrice(saleData.unitPrice) : undefined;

        // Idempotency check for offline sync
        if (offlineSyncId) {
          const existingSale = await Sale.findOne({ userId: req.user._id, offlineSyncId })
            .populate('productId', 'productName category costPrice sellingPrice')
            .lean();
          if (existingSale) {
            results.push({
              ...existingSale,
              product: existingSale.productId,
              alreadySynced: true,
            });
            continue;
          }
        }

        if (!['cash', 'momo', 'card', 'bank', 'credit'].includes(paymentMethod)) {
          errors.push({ 
            sale: saleData, 
            error: 'Invalid payment method' 
          });
          continue;
        }

        if (paymentMethod === 'credit' && (!customerName || !customerName.trim())) {
          errors.push({ 
            sale: saleData, 
            error: 'Customer name is required for credit sales.' 
          });
          continue;
        }

        const qty = parseInt(quantity, 10);
        const seller = await saleWorkerFields(req.user._id, saleData.workerId);

        // Atomically check-and-decrement stock (same as POST /sales), so two
        // devices syncing at once can never drive stock negative.
        const product = await Product.findOneAndUpdate(
          { _id: productId, userId: req.user._id, isActive: true, stock: { $gte: qty } },
          { $inc: { stock: -qty } },
          { new: true }
        );
        if (!product) {
          const existing = await Product.findOne({ _id: productId, userId: req.user._id, isActive: true });
          errors.push(existing
            ? { sale: saleData, error: 'Insufficient stock', availableStock: existing.stock, requestedQuantity: qty }
            : { sale: saleData, error: 'Product not found' });
          continue;
        }

        // Create sale; if this fails, give the stock back.
        let sale;
        try {
          sale = await Sale.create({
            userId: req.user._id,
            productId: product._id,
            quantity: qty,
            costPriceSnapshot: product.costPrice,
            sellingPriceSnapshot: paidPrice !== undefined ? paidPrice : product.sellingPrice,
            paymentMethod,
            customerName: paymentMethod === 'credit' ? customerName : undefined,
            customerPhone: paymentMethod === 'credit' ? customerPhone : undefined,
            offlineSyncId: offlineSyncId || undefined,
            ...seller,
            ...(soldAt ? { createdAt: soldAt } : {}),
            profit: 0,
            revenue: 0,
          });
        } catch (createErr) {
          await Product.findByIdAndUpdate(product._id, { $inc: { stock: qty } }).catch(() => {});
          // Another sync of the same sale got there first: it is synced
          if (offlineSyncId && isDuplicateKeyError(createErr)) {
            const existing = await findSingleSaleByKey(req.user._id, offlineSyncId);
            if (existing) {
              results.push(existing);
              continue;
            }
          }
          throw createErr;
        }

        const transactionDesc = paymentMethod === 'credit'
          ? `Offline Sync: Credit Sale of ${product.productName} (x${quantity}) to ${customerName}`
          : `Offline Sync: Sale of ${product.productName} (x${quantity}) [${paymentMethod.toUpperCase()}]`;

        // Create automatic Financial income transaction log
        const Transaction = require('../models/Transaction');
        await Transaction.create({
          userId: req.user._id,
          type: paymentMethod === 'credit' ? 'debit_waiting' : 'income',
          amount: sale.revenue,
          category: 'sales',
          source: 'sale',
          referenceId: sale._id,
          description: transactionDesc,
          date: sale.createdAt || new Date(),
        });

        // Re-fetch with product populated
        const populated = await Sale.findById(sale._id)
          .populate('productId', 'productName category costPrice sellingPrice')
          .lean();

        results.push({ 
          ...populated, 
          product: populated.productId,
          remainingStock: product.stock
        });
      } catch (err) {
        errors.push({ 
          sale: saleData, 
          error: err.message 
        });
      }
    }

    res.json({ 
      success: results.length,
      failed: errors.length,
      results,
      errors
    });
  } catch (err) {
    console.error('Batch sync error:', err);
    res.status(500).json({ message: 'Failed to sync sales.' });
  }
});

// GET /api/sales/voided  — the void audit trail (most recent first)
router.get('/voided', [
  query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
  validate,
], async (req, res) => {
  try {
    const sales = await Sale.find({ userId: req.user._id, voidedAt: { $ne: null } })
      .populate('productId', 'productName')
      .populate('voidedBy', 'name email')
      .sort({ voidedAt: -1 })
      .limit(req.query.limit || 50)
      .lean();
    res.json(sales);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch voided sales.' });
  }
});

// DELETE /api/sales/:id  (void a sale)
// The sale is kept and marked voided (who, when, why) so voids can be audited;
// it disappears from reports and its stock is returned.
router.delete('/:id', [
  param('id').isMongoId(),
  body('reason').optional().isString().trim().isLength({ max: 200 }).withMessage('Reason is too long'),
  validate,
], async (req, res) => {
  try {
    const sale = await Sale.findOne({ _id: req.params.id, userId: req.user._id });
    if (!sale) return res.status(404).json({ message: 'Sale not found.' });

    // Only allow voiding sales from today (the shop's today, not the server's)
    const tz = getShopTimeZone(req);
    if (dayKey(tz, sale.createdAt) !== dayKey(tz, new Date())) {
      return res.status(400).json({ message: 'Can only void sales from today.' });
    }

    // Atomically mark it voided first: only the request that actually voids
    // it restores stock (prevents double-restore on double-click/retry).
    const voided = await Sale.findOneAndUpdate(
      { _id: sale._id, userId: req.user._id, voidedAt: null },
      { $set: { voidedAt: new Date(), voidedBy: req.user._id, voidReason: req.body.reason || undefined } },
      { new: true }
    );
    if (!voided) return res.status(404).json({ message: 'Sale not found.' });

    // Restore product stock upon voiding
    if (sale.productId && sale.quantity) {
      await Product.findByIdAndUpdate(sale.productId, {
        $inc: { stock: sale.quantity }
      }).catch(err => console.error('Error restoring stock on void:', err));
    } else if (sale.items && sale.items.length > 0) {
      for (const item of sale.items) {
        if (item.productId && item.quantity) {
          await Product.findByIdAndUpdate(item.productId, {
            $inc: { stock: item.quantity }
          }).catch(err => console.error('Error restoring checkout stock on void:', err));
        }
      }
    }

    // Take the sale's income out of the finance ledger
    const Transaction = require('../models/Transaction');
    await Transaction.deleteOne({ referenceId: sale._id, userId: req.user._id });

    res.json({ message: 'Sale voided successfully.' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to void sale.' });
  }
});

module.exports = router;
