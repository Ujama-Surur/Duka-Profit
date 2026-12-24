const express = require('express');
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Product = require('../models/Product');
const { toQty, partProblem, stockChange } = require('../utils/quantity');
const exchangeRateService = require('../services/exchangeRateService');
const { protect } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/subscriptionAuth');

const router = express.Router();

// Apply auth protection to all routes
router.use(protect);
// Pro feature: blocked for the free plan on the server, not only in the UI
router.use(requireEntitlement('STOCK_IN'));

// GET all orders for the user
router.get('/', async (req, res, next) => {
  try {
    const filter = { userId: req.user._id };
    if (req.query.status) {
      // A string only: ?status[$ne]=x must not become a query operator
      filter.status = String(req.query.status);
    }
    const orders = await Order.find(filter).sort({ createdAt: -1 });
    res.json(orders);
  } catch (err) {
    next(err);
  }
});

// GET single order
router.get('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Order not found' });
    }
    const order = await Order.findOne({ _id: req.params.id, userId: req.user._id }).populate('items.product');
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    res.json(order);
  } catch (err) {
    next(err);
  }
});

// POST create order
router.post('/', async (req, res, next) => {
  try {
    const { items, notes } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'Order must contain at least one item' });
    }
    if (items.length > 500) {
      return res.status(400).json({ message: 'An order can contain at most 500 items' });
    }

    // Every line must point at one of this shop's own products
    const productIds = [...new Set(items.map(item => String(item.product || '')))];
    if (productIds.some(id => !mongoose.isValidObjectId(id))) {
      return res.status(400).json({ message: 'Each item must reference a valid product' });
    }
    const owned = await Product.find({ _id: { $in: productIds }, userId: req.user._id }).select('productName unitType').lean();
    const ownedById = new Map(owned.map(p => [String(p._id), p]));
    if (owned.length !== productIds.length) {
      return res.status(400).json({ message: 'One or more products were not found in your shop' });
    }

    // Approving an order adds its quantities to stock, so a negative
    // quantity, half a phone or a negative price would quietly corrupt stock
    // and cost figures. Reject the order instead of guessing.
    const isMoney = (v) => v === undefined || v === null || v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1e12);
    for (const [index, item] of items.entries()) {
      const qty = toQty(item.quantity);
      if (!(qty > 0 && qty <= 1000000)) {
        return res.status(400).json({ message: `Line ${index + 1}: quantity must be more than 0 and at most 1,000,000` });
      }
      const problem = partProblem(ownedById.get(String(item.product)), qty);
      if (problem) return res.status(400).json({ message: `Line ${index + 1}: ${problem}` });
      if (!isMoney(item.buyingPrice) || !isMoney(item.sellingPrice) || !isMoney(item.baseCost)) {
        return res.status(400).json({ message: `Line ${index + 1}: prices must be 0 or more` });
      }
      if (item.exchangeRate !== undefined && item.exchangeRate !== null && item.exchangeRate !== '' &&
          !(Number.isFinite(Number(item.exchangeRate)) && Number(item.exchangeRate) > 0)) {
        return res.status(400).json({ message: `Line ${index + 1}: exchange rate must be greater than 0` });
      }
      if (item.expiryDate && Number.isNaN(new Date(item.expiryDate).getTime())) {
        return res.status(400).json({ message: `Line ${index + 1}: invalid expiry date` });
      }
    }
    if (notes !== undefined && notes !== null && typeof notes !== 'string') {
      return res.status(400).json({ message: 'Notes must be text' });
    }

    const orderItems = items.map(item => ({
      product: item.product,
      productName: String(item.productName || '').trim().slice(0, 200),
      quantity: toQty(item.quantity),
      buyingPrice: parseFloat(item.buyingPrice) || 0,
      sellingPrice: parseFloat(item.sellingPrice) || 0,
      purchaseCurrency: item.purchaseCurrency ? String(item.purchaseCurrency).toUpperCase() : undefined,
      baseCost: item.baseCost ? parseFloat(item.baseCost) : undefined,
      exchangeRate: item.exchangeRate ? parseFloat(item.exchangeRate) : 1,
      barcode: item.barcode ? String(item.barcode).trim().slice(0, 100) : undefined,
      expiryDate: item.expiryDate ? new Date(item.expiryDate) : undefined,
    }));

    const shopRate = await exchangeRateService.getShopRate(req.user._id);

    // Retry on the (very unlikely) chance of a duplicate random order number
    for (let attempt = 1; ; attempt++) {
      try {
        const order = new Order({
          userId: req.user._id,
          items: orderItems,
          shopRate: shopRate.rate ? shopRate : undefined,
          notes: notes ? notes.trim().slice(0, 1000) : notes,
        });
        await order.save();
        return res.status(201).json(order);
      } catch (err) {
        if (err.code === 11000 && attempt < 3) continue;
        throw err;
      }
    }
  } catch (err) {
    next(err);
  }
});

// PUT approve order
// The pending -> approved transition is claimed atomically, so a double click
// or two tabs cannot add the same stock twice. Stock is changed with $inc,
// so concurrent sales are never overwritten by a stale read.
router.put('/:id/approve', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const pendingOrder = await Order.findOne({ _id: req.params.id, userId: req.user._id });
    if (!pendingOrder) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (pendingOrder.status !== 'pending') {
      return res.status(400).json({ message: `Cannot approve order with status: ${pendingOrder.status}` });
    }

    // Validate every line before touching any stock
    const productIds = [...new Set(pendingOrder.items.map(item => String(item.product)))];
    const products = await Product.find({ _id: { $in: productIds }, userId: req.user._id });
    const productsById = new Map(products.map(p => [String(p._id), p]));
    const missing = pendingOrder.items.filter(item => !productsById.has(String(item.product)));
    if (missing.length > 0) {
      return res.status(400).json({
        message: `Cannot approve: these products no longer exist: ${missing.map(i => i.productName).join(', ')}`,
      });
    }

    // Claim the order. Only one request can win this update.
    const order = await Order.findOneAndUpdate(
      { _id: pendingOrder._id, userId: req.user._id, status: 'pending' },
      { $set: { status: 'approved', approvedAt: new Date(), approvedBy: req.user._id } },
      { new: true }
    );
    if (!order) {
      return res.status(409).json({ message: 'This order was already processed.' });
    }

    const settings = await exchangeRateService.getCurrencySettings(req.user._id);
    const currentRate = await exchangeRateService.getShopRate(req.user._id);
    // Orders made before shopRate was recorded: look the rate up by date
    const orderRate = order.shopRate?.rate
      ? order.shopRate
      : await exchangeRateService.getShopRate(req.user._id, order.createdAt);
    const applied = [];

    try {
      for (const item of order.items) {
        const product = productsById.get(String(item.product));
        const line = exchangeRateService.repriceOrderLine(item, {
          orderRate, currentRate, roundingRule: settings.roundingRule,
        });
        const set = {
          costPrice: item.buyingPrice,
          sellingPrice: line.price,
        };
        if (line.held) set.priceReviewRequired = true;
        if (item.purchaseCurrency) set.currency = item.purchaseCurrency;
        if (item.baseCost) set.baseCost = item.baseCost;
        if (item.exchangeRate) set.purchaseExchangeRate = item.exchangeRate;
        if (item.expiryDate) set.expirationDate = item.expiryDate;

        // Recalculate replacement cost if the product has a base cost
        const baseCost = set.baseCost ?? product.baseCost;
        if (baseCost > 0) {
          const currency = set.currency || product.currency || 'USD';
          const currentRate = await exchangeRateService.getCurrentRate(
            req.user._id,
            currency,
            settings.sellingCurrency || 'SSP'
          );
          const effectiveRate = currentRate?.rate || set.purchaseExchangeRate || product.purchaseExchangeRate || 1;
          set.currentReplacementCost = exchangeRateService.roundPrice(baseCost * effectiveRate, settings.roundingRule);
          set.suggestedSellingPrice = exchangeRateService.roundPriceUp(
            set.currentReplacementCost * (1 + exchangeRateService.marginOrDefault(product.targetMargin) / 100),
            settings.roundingRule
          );
          if (product.pricingMode !== 'fixed') {
            set.priceReviewRequired = line.held || set.sellingPrice < set.currentReplacementCost;
          }
        }

        const result = await Product.updateOne(
          { _id: product._id, userId: req.user._id },
          stockChange(item.quantity, { counter: true, set }),
          { updatePipeline: true }
        );
        if (result.matchedCount === 0) {
          throw new Error(`Product ${item.productName} was removed during approval`);
        }
        applied.push(item);
      }
    } catch (applyErr) {
      // Undo the stock already added and release the order back to pending
      await Promise.all(applied.map(item => Product.updateOne(
        { _id: item.product, userId: req.user._id },
        stockChange(-item.quantity, { counter: true }),
        { updatePipeline: true }
      ).catch(() => {})));
      await Order.updateOne(
        { _id: order._id },
        { $set: { status: 'pending' }, $unset: { approvedAt: 1, approvedBy: 1 } }
      ).catch(() => {});
      throw applyErr;
    }

    // Create automatic Financial expense transaction log
    const Transaction = require('../models/Transaction');
    await Transaction.create({
      userId: req.user._id,
      type: 'expense',
      amount: order.totalBuyingCost || 0,
      category: 'replenishment',
      source: 'order',
      referenceId: order._id,
      description: `Approved stock replenishment order ${order.orderNumber}`,
      date: order.approvedAt || new Date(),
    });

    // Open tills and price lists reload the new prices
    req.app.get('io')?.to(`merchant_${req.user._id}`).emit('prices:updated', { at: Date.now() });
    res.json(order);
  } catch (err) {
    next(err);
  }
});

// PUT reject order
router.put('/:id/reject', async (req, res, next) => {
  try {
    const { rejectionReason } = req.body;
    if (typeof rejectionReason !== 'string' || rejectionReason.trim() === '') {
      return res.status(400).json({ message: 'Rejection reason is required' });
    }

    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Order not found' });
    }

    // Atomic: only a still-pending order can be rejected
    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id, status: 'pending' },
      { $set: { status: 'rejected', rejectedAt: new Date(), rejectionReason: rejectionReason.trim().slice(0, 1000) } },
      { new: true }
    );
    if (!order) {
      const existing = await Order.findOne({ _id: req.params.id, userId: req.user._id }).select('status');
      if (!existing) return res.status(404).json({ message: 'Order not found' });
      return res.status(400).json({ message: `Cannot reject order with status: ${existing.status}` });
    }
    res.json(order);
  } catch (err) {
    next(err);
  }
});

// DELETE order
router.delete('/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Order not found' });
    }
    // Atomic: an order approved a moment ago (stock already added) is never deleted
    const deleted = await Order.findOneAndDelete({ _id: req.params.id, userId: req.user._id, status: 'pending' });
    if (!deleted) {
      const order = await Order.findOne({ _id: req.params.id, userId: req.user._id }).select('status');
      if (!order) {
        return res.status(404).json({ message: 'Order not found' });
      }
      return res.status(400).json({ message: 'Only pending orders can be deleted' });
    }

    res.json({ message: 'Order deleted successfully' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
