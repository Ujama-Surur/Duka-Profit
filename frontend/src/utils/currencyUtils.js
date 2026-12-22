export const SUPPORTED_CURRENCIES = [
  { code: 'USD', name: 'US Dollar', symbol: '$', defaultRounding: 'none' },
  { code: 'SSP', name: 'South Sudanese Pound', symbol: 'SSP', defaultRounding: '100' },
  { code: 'RWF', name: 'Rwandan Franc', symbol: 'RWF', defaultRounding: '50' },
  { code: 'UGX', name: 'Ugandan Shilling', symbol: 'UGX', defaultRounding: '100' },
  { code: 'KES', name: 'Kenyan Shilling', symbol: 'KSh', defaultRounding: '5' },
  { code: 'EUR', name: 'Euro', symbol: '€', defaultRounding: 'none' },
  { code: 'GBP', name: 'British Pound', symbol: '£', defaultRounding: 'none' },
];

export const ROUNDING_OPTIONS = [
  { value: 'none', label: 'Exact / 2 Decimals (e.g. USD, EUR)' },
  { value: '1', label: 'Nearest 1' },
  { value: '5', label: 'Nearest 5 (e.g. KES)' },
  { value: '10', label: 'Nearest 10' },
  { value: '50', label: 'Nearest 50 (e.g. RWF)' },
  { value: '100', label: 'Nearest 100 (e.g. SSP, UGX)' },
  { value: '500', label: 'Nearest 500' },
  { value: '1000', label: 'Nearest 1,000' },
];

/**
 * Format an amount in a foreign currency: 2 decimals for USD, EUR and GBP,
 * whole units otherwise. Amounts too small for that keep 2 significant
 * digits, so a real price never reads as 0.00.
 */
export function formatForeign(amount, currency) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  const decimals = ['USD', 'EUR', 'GBP'].includes(currency) ? 2 : 0;
  const tooSmall = num > 0 && num < 10 ** -decimals;
  const text = num.toLocaleString('en-US', tooSmall
    ? { maximumSignificantDigits: 2 }
    : { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${text} ${currency}`;
}

/**
 * Client-side rounding utility matching backend logic
 */
export function roundPrice(amount, roundingRule = 'none') {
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


// Selling prices round UP to the rounding step. Rounding to the nearest step
// could put a suggestion below cost (1,495 -> 1,000 with the 1,000 rule).
export function roundPriceUp(amount, roundingRule = 'none') {
  const num = Number(amount);
  if (isNaN(num)) return 0;
  const rule = String(roundingRule).toLowerCase();
  const step = ['1', '5', '10', '50', '100', '500', '1000'].includes(rule) ? Number(rule) : 0.01;
  // The small epsilon keeps exact multiples (e.g. 1500.0000001) from jumping a step
  const rounded = Math.ceil(num / step - 1e-9) * step;
  return step < 1 ? Math.round(rounded * 100) / 100 : rounded;
}

// A margin of 0 is a real choice; only a missing margin falls back to 15%
export function marginOrDefault(value, fallback = 15) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Preview replacement cost calculation
 */
export function calculateReplacementCost(baseCost, rate, roundingRule = 'none') {
  const c = parseFloat(baseCost || 0);
  const r = parseFloat(rate || 0);
  if (c <= 0 || r <= 0) return 0;
  return roundPrice(c * r, roundingRule);
}

/**
 * Preview suggested selling price calculation
 */
export function calculateSuggestedSellingPrice(replacementCost, targetMarginPercent = 15, roundingRule = 'none') {
  const rep = parseFloat(replacementCost || 0);
  const margin = marginOrDefault(targetMarginPercent);
  if (rep <= 0) return 0;
  return roundPriceUp(rep * (1 + margin / 100), roundingRule);
}
