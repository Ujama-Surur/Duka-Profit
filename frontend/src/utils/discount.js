// Bargaining: how far a cashier may lower a price at checkout.
// KEEP IN STEP with backend/utils/discount.js.
export const MAX_PERCENT = 90;

// The lowest price the cashier may agree to. The product's own percentage
// counts before the shop's. When the full percentage would go below cost, the
// price can't be lowered at all: stopping exactly at the cost would tell
// workers what the product cost.
export const lowestPrice = (product, shopPercent) => {
  const price = product.sellingPrice || 0;
  const percent = Math.min(product.maxDiscountPercent ?? shopPercent ?? 0, MAX_PERCENT);
  if (!(percent > 0) || !(price > 0)) return price;
  const lowest = Math.ceil(Number((price * (100 - percent)).toFixed(6))) / 100;
  return lowest < (product.costPrice || 0) ? price : lowest;
};


// `bargain` on a cart line is the agreed price: undefined when nothing was
// agreed, null while the typed text can't be used.
export const canBargain = (item) => (item.lowestPrice ?? item.sellingPrice) < item.sellingPrice;
export const bargainOk = (item) =>
  item.bargain === undefined ||
  (item.bargain !== null && item.bargain <= item.sellingPrice && item.bargain >= (item.lowestPrice ?? item.sellingPrice));
export const priceOf = (item) => item.bargain ?? item.sellingPrice;
