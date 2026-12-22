const mongoose = require('mongoose');
const CurrencySettings = require('../models/CurrencySettings');
const ExchangeRate = require('../models/ExchangeRate');
const PriceChangeHistory = require('../models/PriceChangeHistory');
const Product = require('../models/Product');

const SUPPORTED_CURRENCIES = [
  { code: 'USD', name: 'US Dollar', symbol: '$', defaultRounding: 'none' },
  { code: 'SSP', name: 'South Sudanese Pound', symbol: 'SSP', defaultRounding: '100' },
  { code: 'RWF', name: 'Rwandan Franc', symbol: 'RWF', defaultRounding: '50' },
  { code: 'UGX', name: 'Ugandan Shilling', symbol: 'UGX', defaultRounding: '100' },
  { code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh', defaultRounding: '5' },
  { code: 'EUR', name: 'Euro', symbol: '€', defaultRounding: 'none' },
  { code: 'GBP', name: 'British Pound', symbol: '£', defaultRounding: 'none' },
];


// Selling prices round UP to the rounding step. Rounding to the nearest step
// could put a suggestion below cost (1,495 -> 1,000 with the 1,000 rule).
function roundPriceUp(amount, roundingRule = 'none') {
  const num = Number(amount);
  if (isNaN(num)) return 0;
  const rule = String(roundingRule).toLowerCase();
  const step = ['1', '5', '10', '50', '100', '500', '1000'].includes(rule) ? Number(rule) : 0.01;
  // The small epsilon keeps exact multiples (e.g. 1500.0000001) from jumping a step
  const rounded = Math.ceil(num / step - 1e-9) * step;
  return step < 1 ? Math.round(rounded * 100) / 100 : rounded;
}

// A margin of 0 is a real choice; only a missing margin falls back to 15%
function marginOrDefault(value, fallback = 15) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}
/**
 * Round a monetary amount according to the configured rounding rule
 */
function roundPrice(amount, roundingRule = 'none') {
  const num = Number(amount);
  if (isNaN(num)) return 0;

  switch (String(roundingRule).toLowerCase()) {
    case '1':
      return Math.round(num);
    case '5':
      return Math.round(num / 5) * 5;
    case '10':
      return Math.round(num / 10) * 10;
    case '50':
      return Math.round(num / 50) * 50;
    case '100':
      return Math.round(num / 100) * 100;
    case '500':
      return Math.round(num / 500) * 500;
    case '1000':
      return Math.round(num / 1000) * 1000;
    case 'none':
    default:
      return Math.round(num * 100) / 100;
  }
}

/**
 * Retrieve or create default currency settings for a user
 */
async function getCurrencySettings(userId) {
  let settings = await CurrencySettings.findOne({ userId });
  if (!settings) {
    try {
      settings = await CurrencySettings.findOneAndUpdate(
        { userId, branchId: 'main' },
        {
          $setOnInsert: {
            userId,
            branchId: 'main',
            isEnabled: false,
            baseCurrency: 'USD',
            sellingCurrency: 'SSP',
            exchangeRateMode: 'manual',
            rateSource: 'manual',
            minProtectionMargin: 0,
            roundingRule: '100',
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (err) {
      // In case of duplicate key race condition, retrieve the created document
      settings = await CurrencySettings.findOne({ userId });
    }
  }
  return settings;
}

/**
 * Update currency settings for a user
 */
async function updateCurrencySettings(userId, updateData) {
  const allowed = [
    'isEnabled',
    'baseCurrency',
    'sellingCurrency',
    'exchangeRateMode',
    'rateSource',
    'minProtectionMargin',
    'roundingRule',
  ];

  const update = {};
  for (const key of allowed) {
    if (updateData[key] !== undefined) {
      update[key] = updateData[key];
    }
  }

  // Validate currencies if provided
  if (update.baseCurrency && !SUPPORTED_CURRENCIES.some(c => c.code === update.baseCurrency.toUpperCase())) {
    throw new Error(`Unsupported base currency: ${update.baseCurrency}`);
  }
  if (update.sellingCurrency && !SUPPORTED_CURRENCIES.some(c => c.code === update.sellingCurrency.toUpperCase())) {
    throw new Error(`Unsupported selling currency: ${update.sellingCurrency}`);
  }

  if (update.baseCurrency) update.baseCurrency = update.baseCurrency.toUpperCase();
  if (update.sellingCurrency) update.sellingCurrency = update.sellingCurrency.toUpperCase();

  const settings = await CurrencySettings.findOneAndUpdate(
    { userId, branchId: 'main' },
    { $set: update },
    { new: true, upsert: true, runValidators: true }
  );

  return settings;
}

/**
 * Get active exchange rate for a given currency pair
 */
async function getCurrentRate(userId, baseCurrency = 'USD', targetCurrency = 'SSP') {
  const base = baseCurrency.toUpperCase();
  const target = targetCurrency.toUpperCase();

  if (base === target) {
    return {
      rate: 1,
      baseCurrency: base,
      targetCurrency: target,
      status: 'active',
      changePercent: 0,
      effectiveDate: new Date(),
      isIdentical: true,
    };
  }

  const activeRate = await ExchangeRate.findOne({
    userId,
    baseCurrency: base,
    targetCurrency: target,
    status: 'active',
  }).sort({ effectiveDate: -1 });

  return activeRate;
}

/**
 * Round a repriced selling price. Uses the shop's rounding step, but never a
 * step bigger than 10% of the price: with a 100 step, a 50 SSP sweet would
 * otherwise jump to 100 on a 1% rate change.
 */
function roundRepriced(amount, roundingRule = 'none') {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const rule = Number(roundingRule) || 0;
  const step = [1000, 500, 100, 50, 10, 5, 1].find(s => s <= rule && s <= num / 10);
  return roundPrice(num, step ? String(step) : 'none');
}

/**
 * Work out a product's selling price after the rate moves from oldRate to newRate.
 *
 * The price moves by the same percentage as the rate. `rateAnchor` remembers
 * the exact (unrounded) foreign price behind the last automatic price, so
 * rounding never builds up over many changes, and correcting a mistyped rate
 * brings (rounded) prices back to where they were. A price edited since then no longer matches
 * the anchor, and the edited price becomes the new starting point.
 *
 * A fall to or below cost price is not applied: the price is held.
 * Returns null when the product has no price to move.
 */
function computeRepricedValue(product, { pair, oldRate, newRate, roundingRule }) {
  const current = Number(product.sellingPrice);
  if (!(current > 0) || !(oldRate > 0) || !(newRate > 0)) return null;

  const anchor = product.rateAnchor;
  const anchorValid = anchor && anchor.pair === pair && anchor.localPrice === current && anchor.foreignPrice > 0;
  const foreignPrice = anchorValid ? anchor.foreignPrice : current / oldRate;

  let price = oldRate === newRate ? current : roundRepriced(foreignPrice * newRate, roundingRule);
  if (!(price > 0)) price = current;
  // Rounding must not push a price the opposite way to the rate
  if ((newRate > oldRate && price < current) || (newRate < oldRate && price > current)) price = current;

  const cost = Number(product.costPrice) || 0;
  const held = price < current && cost > 0 && price <= cost;
  if (held) price = current;

  return { price, held, rateAnchor: { pair, foreignPrice, localPrice: price } };
}

/**
 * The rate of the shop's own currency pair: the active one, or the one in
 * force at a past date. Returns { pair, rate }; rate is null when none was set.
 */
async function getShopRate(userId, at = null) {
  const settings = await getCurrencySettings(userId);
  const base = settings.baseCurrency || 'USD';
  const target = settings.sellingCurrency || 'SSP';
  const found = await ExchangeRate.findOne({
    userId,
    baseCurrency: base,
    targetCurrency: target,
    ...(at ? { effectiveDate: { $lte: at } } : { status: 'active' }),
  }).sort({ effectiveDate: -1 }).lean();
  return { pair: `${base}/${target}`, rate: found?.rate || null };
}

/**
 * The selling price an order line should set today. Its price was entered at
 * `orderRate`; if the rate has moved since, the price moves with it, like
 * every product price did. Without both rates the entered price is used.
 */
function repriceOrderLine(item, { orderRate, currentRate, roundingRule }) {
  const comparable = orderRate?.rate && currentRate?.rate && orderRate.pair === currentRate.pair;
  const moved = comparable && computeRepricedValue(
    { sellingPrice: item.sellingPrice, costPrice: item.buyingPrice },
    { pair: currentRate.pair, oldRate: orderRate.rate, newRate: currentRate.rate, roundingRule }
  );
  return moved ? { price: moved.price, held: moved.held } : { price: item.sellingPrice, held: false };
}

/**
 * Run `work` so that either all of its writes are kept or none are.
 * Uses a MongoDB transaction. A standalone MongoDB (a local install without a
 * replica set) has none, so there each write registers an undo step instead.
 */
async function runAllOrNothing(work) {
  try {
    return await mongoose.connection.transaction(session => work(session, () => {}));
  } catch (err) {
    const unsupported = err?.code === 20 || /Transaction numbers are only allowed/i.test(err?.message || '');
    if (!unsupported) throw err;
  }

  const undoSteps = [];
  try {
    return await work(null, step => undoSteps.push(step));
  } catch (err) {
    for (const undo of undoSteps.reverse()) {
      await undo().catch(e => console.error('Exchange rate rollback error:', e));
    }
    throw err;
  }
}

/**
 * Record a new exchange rate and move the shop's selling prices with it.
 * The rate, every product price and the price history are saved together:
 * if any of it fails, none of it is kept.
 */
async function saveRate(userId, { baseCurrency, targetCurrency, rate, source = 'manual', user = null, offlineSyncId = null, effectiveDate = null, notes = '' }) {
  const numericRate = Number(rate === '' || rate === null ? NaN : rate);
  if (!Number.isFinite(numericRate) || numericRate < 0.000001) {
    throw new Error('Exchange rate must be a strictly positive number.');
  }

  const base = String(baseCurrency || 'USD').toUpperCase().trim();
  const target = String(targetCurrency || 'SSP').toUpperCase().trim();
  if (base === target) {
    throw new Error('Choose two different currencies in Settings before setting a rate.');
  }

  // Creates the default settings if needed, outside the transaction
  const settings = await getCurrencySettings(userId);

  const { newRate, summary } = await runAllOrNothing(async (session, onUndo) => {
    const currentActive = await ExchangeRate.findOne({
      userId,
      baseCurrency: base,
      targetCurrency: target,
      status: 'active',
    }).sort({ effectiveDate: -1 }).session(session);

    const previousRate = currentActive?.rate || null;
    const changePercent = previousRate
      ? parseFloat((((numericRate - previousRate) / previousRate) * 100).toFixed(2))
      : 0;

    if (currentActive) {
      onUndo(() => ExchangeRate.updateOne({ _id: currentActive._id }, { $set: { status: 'active' } }));
      await ExchangeRate.updateOne({ _id: currentActive._id }, { $set: { status: 'superseded' } }, { session });
    }

    const rateDoc = new ExchangeRate({
      userId,
      baseCurrency: base,
      targetCurrency: target,
      rate: numericRate,
      previousRate,
      changePercent,
      source,
      status: 'active',
      createdBy: user?._id || userId,
      offlineSyncId: offlineSyncId || null,
      effectiveDate: effectiveDate ? new Date(effectiveDate) : new Date(),
      notes,
    });
    onUndo(() => ExchangeRate.deleteOne({ _id: rateDoc._id }));
    await rateDoc.save({ session });

    onUndo(() => CurrencySettings.updateOne({ _id: settings._id }, { $set: { lastRateUpdateAt: settings.lastRateUpdateAt } }));
    await CurrencySettings.updateOne(
      { _id: settings._id },
      { $set: { lastRateUpdateAt: rateDoc.effectiveDate } },
      { session }
    );

    const result = await recalculateProductCosts(userId, base, target, numericRate, {
      previousRate, settings, session, onUndo, user,
    });
    return { newRate: rateDoc, summary: result };
  });

  return {
    rate: newRate,
    impactedProductsCount: summary.impactedCount,
    belowReplacementCount: summary.belowReplacementCount,
    pricesUpdatedCount: summary.pricesUpdatedCount,
    pricesHeldCount: summary.pricesHeldCount,
  };
}

/**
 * Apply a rate to the shop's products.
 *
 * - The shop's own pair (Settings) moves the selling price of every active
 *   product by the same percentage as the rate, whatever its pricing mode.
 *   The first rate ever set has nothing to compare with, so it moves nothing.
 * - Products with a cost in `baseCurrency` also get a new replacement cost
 *   and suggested price.
 */
async function recalculateProductCosts(userId, baseCurrency, targetCurrency, rate, {
  previousRate = null, settings = null, session = null, onUndo = () => {}, user = null,
} = {}) {
  const config = settings || await getCurrencySettings(userId);
  const roundingRule = config.roundingRule || '100';
  const minProtectionMargin = config.minProtectionMargin || 0;
  const pair = `${baseCurrency}/${targetCurrency}`;
  const movePrices =
    previousRate > 0 && previousRate !== rate &&
    pair === `${config.baseCurrency || 'USD'}/${config.sellingCurrency || 'SSP'}`;

  const products = await Product.find({ userId, isActive: true }).session(session).lean();

  let impactedCount = 0;
  let belowReplacementCount = 0;
  let pricesUpdatedCount = 0;
  let pricesHeldCount = 0;
  const updates = [];
  const undoUpdates = [];
  const history = [];
  const now = new Date();

  for (const product of products) {
    const set = {};
    const currentPrice = Number(product.sellingPrice) || 0;
    const moved = movePrices
      ? computeRepricedValue(product, { pair, oldRate: previousRate, newRate: rate, roundingRule })
      : null;
    const sellingPrice = moved ? moved.price : currentPrice;

    if (moved) {
      set.rateAnchor = moved.rateAnchor;
      if (moved.held) pricesHeldCount++;
      if (sellingPrice !== currentPrice) {
        set.sellingPrice = sellingPrice;
        pricesUpdatedCount++;
      }
      // Only a held price needs a decision; costs below may still raise the flag
      set.priceReviewRequired = moved.held;
    }

    const baseCost = Number(product.baseCost) || 0;
    const costCurrency = String(product.currency || baseCurrency).toUpperCase();
    if (baseCost > 0 && costCurrency === baseCurrency) {
      const replacementCost = roundPrice(baseCost * rate, roundingRule);
      const suggested = roundPriceUp(replacementCost * (1 + marginOrDefault(product.targetMargin) / 100), roundingRule);

      const isBelowReplacement = sellingPrice < replacementCost;
      const isBelowSafeMargin = sellingPrice < replacementCost * (1 + minProtectionMargin / 100);
      // A price that just moved with the rate is up to date; only prices that
      // did not move are compared with the suggestion
      const isCurrencyLinkedDiscrepancy =
        !moved && product.pricingMode === 'currency_linked' && sellingPrice !== suggested;

      set.currentReplacementCost = replacementCost;
      set.suggestedSellingPrice = suggested;
      set.priceReviewRequired = Boolean(
        moved?.held || isBelowReplacement || isBelowSafeMargin || isCurrencyLinkedDiscrepancy
      );
      if (isBelowReplacement) belowReplacementCount++;
    }

    if (Object.keys(set).length === 0) continue;
    if (set.priceReviewRequired) impactedCount++;

    updates.push({ updateOne: { filter: { _id: product._id, userId }, update: { $set: set } } });

    const undoSet = {};
    const undoUnset = {};
    for (const key of Object.keys(set)) {
      if (product[key] === undefined) undoUnset[key] = 1;
      else undoSet[key] = product[key];
    }
    undoUpdates.push({
      updateOne: {
        filter: { _id: product._id, userId, sellingPrice },
        update: {
          ...(Object.keys(undoSet).length ? { $set: undoSet } : {}),
          ...(Object.keys(undoUnset).length ? { $unset: undoUnset } : {}),
        },
      },
    });

    if (set.sellingPrice !== undefined) {
      history.push({
        _id: new mongoose.Types.ObjectId(),
        userId,
        productId: product._id,
        productName: product.productName,
        previousSellingPrice: currentPrice,
        newSellingPrice: sellingPrice,
        costPrice: product.costPrice || 0,
        replacementCost: set.currentReplacementCost ?? product.currentReplacementCost ?? 0,
        exchangeRate: rate,
        currencyPair: pair,
        reason: `Exchange rate changed ${pair}: ${previousRate} → ${rate}`,
        changedBy: user?._id || userId,
        changedAt: now,
      });
    }
  }

  // One batch for the whole shop, so a large catalogue takes a few round trips
  if (updates.length > 0) {
    onUndo(() => Product.bulkWrite(undoUpdates, { ordered: false }));
    await Product.bulkWrite(updates, { session });
  }
  if (history.length > 0) {
    onUndo(() => PriceChangeHistory.deleteMany({ _id: { $in: history.map(h => h._id) } }));
    await PriceChangeHistory.insertMany(history, { session });
  }

  return { impactedCount, belowReplacementCount, pricesUpdatedCount, pricesHeldCount };
}

/**
 * Get products that currently require price review or are below replacement cost
 */
async function getProductsForReview(userId) {
  const products = await Product.find({
    userId,
    isActive: true,
    $or: [
      { priceReviewRequired: true },
      {
        pricingMode: { $in: ['currency_linked', 'replacement_protected'] },
        currentReplacementCost: { $gt: 0 },
      },
    ],
  }).sort({ currentReplacementCost: -1 });

  return products
    .filter(p => {
      const replacementCost = p.currentReplacementCost || 0;
      const sellingPrice = p.sellingPrice || 0;
      return p.priceReviewRequired || (replacementCost > 0 && sellingPrice < replacementCost);
    })
    .map(p => {
      const obj = p.toObject();
    const replacementCost = p.currentReplacementCost || 0;
    const sellingPrice = p.sellingPrice || 0;
    const costPrice = p.costPrice || 0;

    return {
      ...obj,
      isBelowReplacementCost: replacementCost > 0 && sellingPrice < replacementCost,
      replacementGap: replacementCost > sellingPrice ? replacementCost - sellingPrice : 0,
      accountingProfit: sellingPrice - costPrice,
      accountingMargin: sellingPrice > 0 ? (((sellingPrice - costPrice) / sellingPrice) * 100).toFixed(1) : 0,
      replacementAdjustedMargin: sellingPrice > 0 && replacementCost > 0
        ? (((sellingPrice - replacementCost) / sellingPrice) * 100).toFixed(1)
        : null,
    };
  });
}

/**
 * Batch apply approved price changes
 * Atomically updates Product.sellingPrice, clears priceReviewRequired, and logs to PriceChangeHistory
 */
async function applyPriceApprovals(userId, approvals, reason = 'Price review approval', user = null) {
  if (!Array.isArray(approvals) || approvals.length === 0) {
    throw new Error('Approvals array must not be empty.');
  }

  const settings = await getCurrencySettings(userId);
  const targetCurrency = settings.sellingCurrency || 'SSP';

  const results = [];
  const errors = [];

  for (const item of approvals) {
    try {
      const { productId, newPrice } = item;
      const parsedPrice = parseFloat(newPrice);

      if (isNaN(parsedPrice) || parsedPrice <= 0) {
        errors.push({ productId, error: 'Approved price must be a positive number.' });
        continue;
      }

      const product = await Product.findOne({ _id: productId, userId, isActive: true });
      if (!product) {
        errors.push({ productId, error: 'Product not found.' });
        continue;
      }

      // Ensure new selling price is strictly greater than historical cost price
      if (parsedPrice <= product.costPrice && product.costPrice > 0) {
        errors.push({ productId, error: `Approved price (${parsedPrice}) must exceed cost price (${product.costPrice}).` });
        continue;
      }

      const oldSellingPrice = product.sellingPrice;
      product.sellingPrice = parsedPrice;
      product.priceReviewRequired = false;
      product.lastPriceReviewAt = new Date();

      await product.save();

      // Get current exchange rate for audit log
      const activeRate = await getCurrentRate(userId, product.currency || settings.baseCurrency || 'USD', targetCurrency);

      // Create PriceChangeHistory record
      const historyRecord = await PriceChangeHistory.create({
        userId,
        productId: product._id,
        productName: product.productName,
        previousSellingPrice: oldSellingPrice,
        newSellingPrice: parsedPrice,
        costPrice: product.costPrice,
        replacementCost: product.currentReplacementCost,
        exchangeRate: activeRate?.rate || 1,
        currencyPair: `${product.currency || settings.baseCurrency || 'USD'}/${activeRate?.targetCurrency || targetCurrency}`,
        reason: item.reason || reason,
        changedBy: user?._id || userId,
        changedAt: new Date(),
      });

      results.push({
        productId: product._id,
        productName: product.productName,
        previousSellingPrice: oldSellingPrice,
        newSellingPrice: parsedPrice,
        historyId: historyRecord._id,
      });
    } catch (err) {
      errors.push({ productId: item.productId, error: err.message });
    }
  }

  return { successCount: results.length, results, errors };
}

/**
 * Retrieve rate history for a specific currency pair
 */
async function getRateHistory(userId, baseCurrency = 'USD', targetCurrency = 'SSP', limit = 50) {
  const base = baseCurrency.toUpperCase();
  const target = targetCurrency.toUpperCase();

  const history = await ExchangeRate.find({
    userId,
    baseCurrency: base,
    targetCurrency: target,
  })
    .sort({ effectiveDate: -1 })
    .limit(limit)
    .populate('createdBy', 'name email')
    .lean();

  return history;
}

/**
 * Generate Currency Impact Report data
 */
async function getCurrencyImpactReport(userId) {
  const settings = await getCurrencySettings(userId);
  const baseCurrency = settings.baseCurrency || 'USD';
  const sellingCurrency = settings.sellingCurrency || 'SSP';

  const activeRate = await getCurrentRate(userId, baseCurrency, sellingCurrency);

  const products = await Product.find({ userId, isActive: true }).lean();

  let totalHistoricalCostValue = 0;
  let totalCurrentReplacementValue = 0;
  let totalCurrentSellingValue = 0;
  let totalStockUnits = 0;
  const belowReplacementProducts = [];
  const rateLinkedProducts = [];

  for (const p of products) {
    const stock = p.stock || 0;
    const costPrice = p.costPrice || 0;
    const replacementCost = p.currentReplacementCost || costPrice;
    const sellingPrice = p.sellingPrice || 0;

    totalStockUnits += stock;
    totalHistoricalCostValue += costPrice * stock;
    totalCurrentReplacementValue += replacementCost * stock;
    totalCurrentSellingValue += sellingPrice * stock;

    if (p.currentReplacementCost > 0 && p.sellingPrice < p.currentReplacementCost) {
      belowReplacementProducts.push({
        _id: p._id,
        productName: p.productName,
        category: p.category,
        stock,
        costPrice,
        sellingPrice,
        replacementCost: p.currentReplacementCost,
        gapPerUnit: p.currentReplacementCost - p.sellingPrice,
        totalGap: (p.currentReplacementCost - p.sellingPrice) * stock,
        suggestedSellingPrice: p.suggestedSellingPrice,
      });
    }

    if (p.pricingMode !== 'fixed') {
      rateLinkedProducts.push({
        _id: p._id,
        productName: p.productName,
        pricingMode: p.pricingMode,
        baseCost: p.baseCost,
        currentReplacementCost: p.currentReplacementCost,
        sellingPrice: p.sellingPrice,
      });
    }
  }

  const replacementGapTotal = totalCurrentReplacementValue > totalCurrentSellingValue
    ? totalCurrentReplacementValue - totalCurrentSellingValue
    : 0;

  return {
    baseCurrency,
    sellingCurrency,
    activeRate: activeRate?.rate || null,
    rateChangePercent: activeRate?.changePercent || 0,
    lastRateUpdate: activeRate?.effectiveDate || null,
    totalProducts: products.length,
    rateLinkedCount: rateLinkedProducts.length,
    belowReplacementCount: belowReplacementProducts.length,
    totalStockUnits,
    valuation: {
      historicalCostValue: totalHistoricalCostValue,
      replacementCostValue: totalCurrentReplacementValue,
      currentSellingValue: totalCurrentSellingValue,
      valueGap: totalCurrentReplacementValue - totalHistoricalCostValue,
      replacementDeficit: replacementGapTotal,
    },
    belowReplacementProducts,
  };
}

/**
 * Retrieve price change audit history
 */
async function getPriceChangeHistory(userId, { productId, limit = 50, page = 1 } = {}) {
  const filter = { userId };
  if (productId) filter.productId = productId;

  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    PriceChangeHistory.find(filter)
      .sort({ changedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('changedBy', 'name email')
      .lean(),
    PriceChangeHistory.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * Reconcile offline rates queue
 */
async function reconcileOfflineRates(userId, incomingRates, user = null) {
  if (!Array.isArray(incomingRates)) return { synced: 0, conflicts: [] };

  let synced = 0;
  const conflicts = [];

  for (const item of incomingRates) {
    try {
      const { offlineSyncId, rate, baseCurrency, targetCurrency, timestamp } = item;
      if (!(Number(rate) > 0) || !Number.isFinite(Number(rate))) {
        conflicts.push({ offlineSyncId, incomingRate: rate, timestamp, reason: 'invalid_rate' });
        continue;
      }
      
      // Check if already processed by UUID
      if (offlineSyncId) {
        const existing = await ExchangeRate.findOne({ userId, offlineSyncId });
        if (existing) {
          synced++;
          continue;
        }
      }

      // Check current rate for conflict (>1% variance)
      const current = await getCurrentRate(userId, baseCurrency, targetCurrency);

      // A rate entered on a device that was offline can be older than the
      // rate set since (e.g. before a devaluation). Making it active would
      // reprice every product from a stale rate, so keep it as history only.
      const incomingAt = timestamp ? new Date(timestamp) : new Date();
      if (
        current &&
        current.effectiveDate &&
        !Number.isNaN(incomingAt.getTime()) &&
        incomingAt < new Date(current.effectiveDate)
      ) {
        await ExchangeRate.create({
          userId,
          baseCurrency: String(baseCurrency || 'USD').toUpperCase().trim(),
          targetCurrency: String(targetCurrency || 'SSP').toUpperCase().trim(),
          rate: parseFloat(rate),
          previousRate: null,
          changePercent: 0,
          source: 'offline_sync',
          status: 'superseded',
          createdBy: user?._id || userId,
          offlineSyncId: offlineSyncId || null,
          effectiveDate: incomingAt,
          notes: 'Synced from offline device; older than the current rate, kept as history',
        });
        conflicts.push({
          offlineSyncId,
          incomingRate: parseFloat(rate),
          currentRate: current.rate,
          timestamp,
          reason: 'older_than_current',
        });
        synced++;
        continue;
      }
      if (current && Math.abs(current.rate - parseFloat(rate)) / current.rate > 0.01) {
        conflicts.push({
          offlineSyncId,
          incomingRate: parseFloat(rate),
          currentRate: current.rate,
          timestamp,
        });
      }

      await saveRate(userId, {
        baseCurrency,
        targetCurrency,
        rate,
        source: 'offline_sync',
        user,
        offlineSyncId,
        effectiveDate: timestamp,
        notes: 'Synced from offline device',
      });

      synced++;
    } catch (err) {
      console.error('Offline rate sync error:', err);
    }
  }

  return { synced, conflicts };
}

module.exports = {
  SUPPORTED_CURRENCIES,
  roundPrice,
  roundPriceUp,
  marginOrDefault,
  roundRepriced,
  computeRepricedValue,
  getShopRate,
  repriceOrderLine,
  getCurrencySettings,
  updateCurrencySettings,
  getCurrentRate,
  saveRate,
  recalculateProductCosts,
  getProductsForReview,
  applyPriceApprovals,
  getRateHistory,
  getCurrencyImpactReport,
  getPriceChangeHistory,
  reconcileOfflineRates,
};
