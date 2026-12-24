// Quantities can be parts (0.5 kg) for products sold by weight, volume or
// length. KEEP IN STEP with backend/utils/quantity.js: a test compares them.

const PART_UNITS = new Set([
  'kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'ikiro', 'ibiro', 'kilogaramu',
  'g', 'gr', 'gram', 'grams', 'gramme', 'grammes', 'garama', 'gramu',
  'l', 'lt', 'ltr', 'liter', 'liters', 'litre', 'litres', 'litiro', 'ilitiro', 'lita',
  'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres',
  'm', 'meter', 'meters', 'metre', 'metres', 'metero', 'mita', 'mètre', 'mètres',
]);
export const sellsInParts = (unitType) => PART_UNITS.has(String(unitType || '').trim().toLowerCase());

export const toQty = (value) => Math.round(Number(value) * 1000) / 1000;
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const WITH_CENTS = ['USD', 'EUR', 'GBP'];

// What a line costs. Part quantities are rounded to an amount that can be paid.
export const lineTotal = (price, qty, currency = localStorage.getItem('duka_selling_currency')) => {
  const exact = price * qty;
  if (Number.isInteger(qty) || exact <= 0) return cents(exact);
  const step = WITH_CENTS.includes(currency) ? 0.01 : 1;
  return Math.max(step, step === 1 ? Math.round(cents(exact)) : cents(exact));
};
export const lineProfit = (total, costPrice, qty) => cents(total - (costPrice || 0) * qty);

// The number typed in a quantity field, or null when it can't be used
export const readQty = (text, unitType) => {
  const qty = toQty(String(text).trim() || NaN);
  if (!(qty > 0)) return null;
  return Number.isInteger(qty) || sellsInParts(unitType) ? qty : null;
};

const SHORT = [[/^(kgs?|kilos?|kilogram(me)?s?)$/i, 'kg'], [/^(g|gr|gram(me)?s?)$/i, 'g'], [/^(lt?r?|lit(er|re)s?)$/i, 'L'], [/^(m|m[eè]t(er|re)s?)$/i, 'm']];
export const shortUnit = (unitType) => {
  const unit = String(unitType || '').trim();
  return SHORT.find(([pattern]) => pattern.test(unit))?.[1] || unit;
};

// "0.5 kg" for products sold in parts, otherwise just the number
export const qtyText = (qty, unitType) => (sellsInParts(unitType) ? `${qty} ${shortUnit(unitType)}` : String(qty));

// How many things are in a cart: 1.5 kg of sugar is one
export const itemCount = (items) => items.reduce((n, i) => n + (sellsInParts(i.unitType) ? 1 : i.quantity), 0);
