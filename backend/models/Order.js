const crypto = require('crypto');
const mongoose = require('mongoose');

const orderItemSchema = new mongoose.Schema({
  product: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true,
  },
  productName: {
    type: String,
    required: true,
  },
  quantity: {
    type: Number,
    required: true,
    min: [1, 'Quantity must be at least 1'],
  },
  buyingPrice: {
    type: Number,
    required: true,
    min: [0, 'Buying price cannot be negative'],
  },
  sellingPrice: {
    type: Number,
    required: true,
    min: [0, 'Selling price cannot be negative'],
  },
  purchaseCurrency: {
    type: String,
    default: null,
    uppercase: true,
    trim: true,
  },
  baseCost: {
    type: Number,
    default: null,
  },
  exchangeRate: {
    type: Number,
    default: 1,
  },
  barcode: {
    type: String,
    trim: true,
  },
  expiryDate: {
    type: Date,
  },
});

const orderSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  orderNumber: {
    type: String,
    required: true,
  },
  items: [orderItemSchema],
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'cancelled'],
    default: 'pending',
  },
  totalBuyingCost: {
    type: Number,
    default: 0,
  },
  totalSellingValue: {
    type: Number,
    default: 0,
  },
  notes: {
    type: String,
    trim: true,
    maxlength: [1000, 'Notes cannot exceed 1000 characters'],
  },
  // The shop's exchange rate when the order was made, so approving it later
  // can bring its selling prices to the rate of that day
  shopRate: {
    pair: String,
    rate: Number,
  },
  approvedAt: Date,
  approvedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  rejectedAt: Date,
  rejectionReason: String,
}, {
  timestamps: true,
});

// Order numbers are unique per shop, not across all shops
orderSchema.index({ userId: 1, orderNumber: 1 }, { unique: true });

// Unambiguous characters only (no 0/O, 1/I)
const ORDER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

orderSchema.statics.generateOrderNumber = function(date = new Date()) {
  const dateStr = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const bytes = crypto.randomBytes(5);
  let code = '';
  for (const b of bytes) code += ORDER_CODE_ALPHABET[b % ORDER_CODE_ALPHABET.length];
  return `ORD-${dateStr}-${code}`;
};

// Auto-generate order number. A random code (instead of count + 1) never
// repeats after an order is deleted and cannot race with a parallel create.
orderSchema.pre('validate', function(next) {
  if (this.isNew && !this.orderNumber) {
    this.orderNumber = this.constructor.generateOrderNumber();
  }
  next();
});

// Calculate totals before save
orderSchema.pre('save', function(next) {
  if (this.items && this.items.length > 0) {
    this.totalBuyingCost = this.items.reduce((sum, item) => sum + (item.buyingPrice * item.quantity), 0);
    this.totalSellingValue = this.items.reduce((sum, item) => sum + (item.sellingPrice * item.quantity), 0);
  }
  next();
});

module.exports = mongoose.model('Order', orderSchema);
