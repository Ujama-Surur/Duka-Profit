const { body } = require('express-validator');

// Quantities can be parts (0.5 kg) for products sold by weight, volume or
// length. Everything else, such as pieces, boxes and sacks, stays whole.
// KEEP IN STEP with frontend/src/utils/quantity.js: sales made offline are
// priced on the device.

// Unit names are free text, so the usual spellings in all four languages count
const PART_UNITS = new Set([
  'kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'ikiro', 'ibiro', 'kilogaramu',
  'g', 'gr', 'gram', 'grams', 'gramme', 'grammes', 'garama', 'gramu',
  'l', 'lt', 'ltr', 'liter', 'liters', 'litre', 'litres', 'litiro', 'ilitiro', 'lita',
  'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres',
  'm', 'meter', 'meters', 'metre', 'metres', 'metero', 'mita', 'mètre', 'mètres',
]);
const sellsInParts = (unitType) => PART_UNITS.has(String(unitType || '').trim().toLowerCase());

// 3 decimals: one gram of a kilo
const toQty = (value) => Math.round(Number(value) * 1000) / 1000;
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Same currencies as formatForeign in the frontend
const WITH_CENTS = ['USD', 'EUR', 'GBP'];

// What a line costs. Part quantities are rounded to an amount that can be
// paid (0.333 kg × 1,000 = 333 RWF), and never to nothing.
const lineTotal = (price, qty, currency) => {
  const exact = price * qty;
  if (Number.isInteger(qty) || exact <= 0) return cents(exact);
  const step = WITH_CENTS.includes(currency) ? 0.01 : 1;
  return Math.max(step, step === 1 ? Math.round(cents(exact)) : cents(exact));
};
const lineProfit = (total, costPrice, qty) => cents(total - (costPrice || 0) * qty);

// Profit of one line of a saved checkout sale
const itemProfit = (item) => lineProfit(item.subtotal ?? item.unitPrice * item.quantity, item.costPrice, item.quantity);

// Why this quantity can't be used for this product, or null
const partProblem = (product, qty) => (Number.isInteger(qty) || sellsInParts(product.unitType)
  ? null
  : `${product.productName} is counted in whole ${product.unitType || 'pieces'}. Use a whole number, or change its unit to kg, liter or meter.`);

// Validation rule for a quantity in the request
const quantityRule = (field, { min = 0.001, message = 'Quantity must be more than 0' } = {}) =>
  body(field).isFloat({ min, max: 1e9 }).withMessage(message);

// Update that adds to stock (or takes away) in one atomic step. $inc would
// leave 0.09999999999999998 after selling 0.1 kg nine times from 1 kg, and the
// last 0.1 could then not be sold. Use with { updatePipeline: true }.
const stockChange = (delta, { counter = false, set = {} } = {}) => {
  const moved = (field) => ({ $round: [{ $add: [{ $ifNull: [`$${field}`, 0] }, delta] }, 3] });
  return [{
    $set: {
      ...Object.fromEntries(Object.entries(set).map(([k, v]) => [k, { $literal: v }])),
      stock: moved('stock'),
      ...(counter ? { quantity: moved('quantity') } : {}),
    },
  }];
};

module.exports = { sellsInParts, toQty, lineTotal, lineProfit, itemProfit, partProblem, quantityRule, stockChange };
