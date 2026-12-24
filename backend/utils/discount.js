// Bargaining: how far a cashier may lower a price at checkout.
// KEEP IN STEP with frontend/src/utils/discount.js.
const MAX_PERCENT = 90;

// The lowest price the cashier may agree to. The product's own percentage
// counts before the shop's. When the full percentage would go below cost, the
// price can't be lowered at all: stopping exactly at the cost would tell
// workers what the product cost.
const lowestPrice = (product, shopPercent) => {
  const price = product.sellingPrice || 0;
  const percent = Math.min(product.maxDiscountPercent ?? shopPercent ?? 0, MAX_PERCENT);
  if (!(percent > 0) || !(price > 0)) return price;
  const lowest = Math.ceil(Number((price * (100 - percent)).toFixed(6))) / 100;
  return lowest < (product.costPrice || 0) ? price : lowest;
};

module.exports = { lowestPrice, MAX_PERCENT };
