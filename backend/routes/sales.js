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
const { getCurrencySettings } = require('../services/exchangeRateService');
const { toQty, lineTotal, lineProfit, itemProfit, partProblem, quantityRule, stockChange } = require('../utils/quantity');
const { lowestPrice } = require('../utils/discount');
const { paidNowFields, syncLedger } = require('../services/debtService');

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
    .populate('productId', 'productName category unitType costPrice sellingPrice')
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
        .populate('productId', 'productName category unitType costPrice sellingPrice')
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
            unitType: item.unitType,
            revenue: item.subtotal,
            listPrice: item.listPrice,
            discount: item.discount,
            profit: itemProfit(item),
            costPriceSnapshot: item.costPrice,
            sellingPriceSnapshot: item.unitPrice,
            paymentMethod: sale.paymentMethod,
            customerName: sale.customerName,
            customerPhone: sale.customerPhone,
            paymentStatus: sale.paymentStatus,
            paidAmount: sale.paidAmount,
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
          unitType: sale.productId?.unitType,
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

// Part quantities of things sold whole (half a phone) are refused. Returns
// the reason, or null. Costs nothing for the usual whole quantities.
const findPartProblem = async (userId, lines) => {
  const parts = lines.filter((l) => !Number.isInteger(toQty(l.quantity)));
  if (!parts.length) return null;
  const products = await Product.find({ _id: { $in: parts.map((l) => l.productId) }, userId }).select('productName unitType').lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));
  for (const line of parts) {
    const product = byId.get(String(line.productId)); // missing ones are reported later
    const problem = product && partProblem(product, toQty(line.quantity));
    if (problem) return problem;
  }
  return null;
};

// Money of a sale with one product
const singleTotals = (price, costPrice, qty, currency) => {
  const revenue = lineTotal(price, qty, currency);
  return { revenue, profit: lineProfit(revenue, costPrice, qty) };
};

// The price a checkout line is sold at, and the normal price.
const linePrices = (item, product, soldAt, shopPercent) => {
  const normal = product.sellingPrice;
  if (soldAt) {
    // Already sold offline: what the customer paid stands
    const paid = chargedPrice(item.unitPrice) ?? normal;
    return { unitPrice: paid, listPrice: Math.max(chargedPrice(item.listPrice) ?? paid, paid) };
  }
  const agreed = chargedPrice(item.bargainPrice);
  if (agreed === undefined || agreed >= normal) return { unitPrice: normal, listPrice: normal };
  const lowest = lowestPrice(product, shopPercent);
  if (agreed < lowest) {
    return { failure: {
      status: 400,
      code: 'PRICE_TOO_LOW',
      message: lowest < normal
        ? `${product.productName} can't be sold below ${lowest.toLocaleString('en-US')}.`
        : `The price of ${product.productName} can't be lowered.`,
      productId: product._id,
      lowestPrice: lowest,
    } };
  }
  return { unitPrice: agreed, listPrice: normal };
};

// Only part quantities are rounded by currency, so only they need to know it
const currencyFor = async (userId, lines) => (lines.some((l) => !Number.isInteger(toQty(l.quantity)))
  ? (await getCurrencySettings(userId)).sellingCurrency
  : undefined);

// POST /api/sales
router.post('/', [
  body('productId').isMongoId().withMessage('Invalid product ID'),
  quantityRule('quantity'),
  syncKeyRule('offlineSyncId'),
  validate,
], async (req, res) => {
  let product = null;
  let sale = null;
  let recorded = false;
  const parsedQuantity = toQty(req.body.quantity);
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

    const problem = await findPartProblem(req.user._id, [req.body]);
    if (problem) return res.status(400).json({ message: problem });
    const currency = await currencyFor(req.user._id, [req.body]);
    const seller = await saleWorkerFields(req.user._id, req.body);

    // Atomically decrement stock if sufficient stock exists
    product = await Product.findOneAndUpdate(
      { _id: productId, userId: req.user._id, isActive: true, stock: { $gte: parsedQuantity } },
      stockChange(-parsedQuantity),
      { new: true, updatePipeline: true }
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
      ...singleTotals(product.sellingPrice, product.costPrice, parsedQuantity, currency),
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
      .populate('productId', 'productName category unitType costPrice sellingPrice')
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
      await Product.findByIdAndUpdate(product._id, stockChange(parsedQuantity), { updatePipeline: true }).catch(() => {});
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
  quantityRule('items.*.quantity'),
  body('paymentMethod').optional().isIn(['cash', 'momo', 'card', 'bank', 'credit']).withMessage('Invalid payment method'),
  syncKeyRule('offlineSyncId'),
  body('soldAt').optional({ values: 'falsy' }).isISO8601().withMessage('Invalid sale time'),
  body(['items.*.unitPrice', 'items.*.listPrice', 'items.*.bargainPrice']).optional({ values: 'null' }).isFloat({ min: 0 }).withMessage('Invalid unit price'),
  body('paidNow.amount').optional({ values: 'falsy' }).isFloat({ min: 0, max: 1e12 }).withMessage('Invalid amount paid'),
  body('paidNow.method').optional().isIn(['cash', 'momo', 'card', 'bank']).withMessage('Invalid payment method'),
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

     // An offline sale already happened, so it is recorded as it was made
     const problem = soldAt ? null : await findPartProblem(req.user._id, items);
     if (problem) return res.status(400).json({ message: problem });
     const currency = await currencyFor(req.user._id, items);
     const seller = await saleWorkerFields(req.user._id, req.body);

     // Atomically decrement stock item by item to prevent race conditions & overselling
     let failureReason = null;
     for (const item of items) {
       const qty = toQty(item.quantity);
       const updatedProduct = await Product.findOneAndUpdate(
         { _id: item.productId, userId: req.user._id, isActive: true, stock: { $gte: qty } },
         stockChange(-qty),
         { new: true, updatePipeline: true }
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

       const prices = linePrices(item, updatedProduct, soldAt, req.user.maxDiscountPercent);
       decrementedItems.push({ productId: item.productId, quantity: qty, product: updatedProduct, ...prices });
       if (prices.failure) {
         failureReason = prices.failure;
         break;
       }
     }

     // If any item failed stock verification, rollback previously decremented items
     if (failureReason) {
       for (const dec of decrementedItems) {
         await Product.findByIdAndUpdate(dec.productId, stockChange(dec.quantity), { updatePipeline: true }).catch(() => {});
       }
       return res.status(failureReason.status).json(failureReason);
     }

     // Calculate totals using the verified products
     let totalAmount = 0;
     let totalProfit = 0;
     let totalDiscount = 0;
     const saleItems = decrementedItems.map(item => {
       const product = item.product;
       const { unitPrice, listPrice } = item;
       const subtotal = lineTotal(unitPrice, item.quantity, currency);
       const discount = toQty(lineTotal(listPrice, item.quantity, currency) - subtotal);
       totalDiscount = toQty(totalDiscount + discount);
       totalAmount = toQty(totalAmount + subtotal);
       totalProfit = toQty(totalProfit + lineProfit(subtotal, product.costPrice, item.quantity));
       return {
         productId: product._id,
         productName: product.productName,
         category: product.category,
         unitType: product.unitType,
         quantity: item.quantity,
         unitPrice,
         costPrice: product.costPrice,
         subtotal,
         ...(listPrice > unitPrice ? { listPrice, discount } : {}),
       };
     });

     // Create sale record with all items
     sale = await Sale.create({
       userId: req.user._id,
       items: saleItems,
       totalAmount,
       totalProfit,
       ...(totalDiscount > 0 ? { discount: totalDiscount } : {}),
       offlineSyncId: saleKey,
       ...seller,
       ...(soldAt ? { createdAt: soldAt } : {}),
       paymentMethod,
       customerName: paymentMethod === 'credit' ? customerName : undefined,
       customerPhone: paymentMethod === 'credit' ? customerPhone : undefined,
       ...(paymentMethod === 'credit' ? paidNowFields(req.body.paidNow, totalAmount, seller, soldAt) : {}),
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
     if (sale.paidAmount > 0) await syncLedger(req.user._id, sale._id);

    res.status(201).json(sale);
  } catch (err) {
    // Rollback stock for all decremented items if creation fails
    if (decrementedItems.length > 0) {
      for (const dec of decrementedItems) {
        await Product.findByIdAndUpdate(dec.productId, stockChange(dec.quantity), { updatePipeline: true }).catch(() => {});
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
  quantityRule('sales.*.quantity'),
  body('sales.*.soldAt').optional({ values: 'falsy' }).isISO8601().withMessage('Invalid sale time'),
  body('sales.*.unitPrice').optional({ values: 'null' }).isFloat({ min: 0 }).withMessage('Invalid unit price'),
  validate,
], async (req, res) => {
  try {
    const { sales } = req.body;
    const currency = await currencyFor(req.user._id, sales);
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
            .populate('productId', 'productName category unitType costPrice sellingPrice')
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

        const qty = toQty(quantity);
        const problem = soldAt ? null : await findPartProblem(req.user._id, [saleData]);
        if (problem) {
          errors.push({ sale: saleData, error: problem });
          continue;
        }
        const seller = await saleWorkerFields(req.user._id, saleData);

        // Atomically check-and-decrement stock (same as POST /sales), so two
        // devices syncing at once can never drive stock negative.
        const product = await Product.findOneAndUpdate(
          { _id: productId, userId: req.user._id, isActive: true, stock: { $gte: qty } },
          stockChange(-qty),
          { new: true, updatePipeline: true }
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
            ...singleTotals(paidPrice !== undefined ? paidPrice : product.sellingPrice, product.costPrice, qty, currency),
          });
        } catch (createErr) {
          await Product.findByIdAndUpdate(product._id, stockChange(qty), { updatePipeline: true }).catch(() => {});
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
          ? `Offline Sync: Credit Sale of ${product.productName} (x${qty}) to ${customerName}`
          : `Offline Sync: Sale of ${product.productName} (x${qty}) [${paymentMethod.toUpperCase()}]`;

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
          .populate('productId', 'productName category unitType costPrice sellingPrice')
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

    // The customer's payments must be given back first, on purpose
    const paidBack = { code: 'HAS_PAYMENTS', message: 'The customer already paid a part of this sale. Cancel that payment on the Customer Debts page first.' };
    if (sale.paidAmount > 0) return res.status(400).json(paidBack);

    // Atomically mark it voided first: only the request that actually voids
    // it restores stock (prevents double-restore on double-click/retry).
    const voided = await Sale.findOneAndUpdate(
      { _id: sale._id, userId: req.user._id, voidedAt: null, paidAmount: { $not: { $gt: 0 } } },
      { $set: { voidedAt: new Date(), voidedBy: req.user._id, voidReason: req.body.reason || undefined } },
      { new: true }
    );
    if (!voided) return res.status(404).json({ message: 'Sale not found.' });

    // Restore product stock upon voiding
    if (sale.productId && sale.quantity) {
      await Product.findByIdAndUpdate(sale.productId, stockChange(sale.quantity), { updatePipeline: true }).catch(err => console.error('Error restoring stock on void:', err));
    } else if (sale.items && sale.items.length > 0) {
      for (const item of sale.items) {
        if (item.productId && item.quantity) {
          await Product.findByIdAndUpdate(item.productId, stockChange(item.quantity), { updatePipeline: true }).catch(err => console.error('Error restoring checkout stock on void:', err));
        }
      }
    }

    // Take the sale's income out of the finance ledger
    const Transaction = require('../models/Transaction');
    await Transaction.deleteMany({ referenceId: sale._id, userId: req.user._id });

    res.json({ message: 'Sale voided successfully.' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to void sale.' });
  }
});

module.exports = router;
