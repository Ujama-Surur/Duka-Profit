const mongoose = require('mongoose');

const saleSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  // For single-item sales (legacy)
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: false,
  },
  quantity: {
    type: Number,
    required: false,
    min: [0.001, 'Quantity must be more than 0'],
  },
  // For multi-item checkout (new)
  items: [{
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    productName: String,
    // Snapshot at sale time so category / unit breakdowns stay correct
    category: String,
    unitType: String,
    quantity: {
      type: Number,
      required: true,
      min: 0.001,
    },
    unitPrice: Number,
    // Only when the price was bargained: the normal price, and what was taken off the line
    listPrice: Number,
    discount: Number,
    costPrice: Number,
    subtotal: Number,
  }],
  totalAmount: {
    type: Number,
    required: false,
  },
  // Taken off all lines together by bargaining
  discount: Number,
  totalProfit: {
    type: Number,
    required: false,
  },
  paymentMethod: {
    type: String,
    enum: ['cash', 'momo', 'card', 'bank', 'credit'],
    default: 'cash',
  },
  customerName: {
    type: String,
    required: false,
  },
  customerPhone: {
    type: String,
    required: false,
  },
  paymentStatus: {
    type: String,
    enum: ['unpaid', 'paid'],
    default: 'unpaid',
  },
  // Credit only: what the customer has paid back so far (see
  // services/debtService.js). paidAmount leaves out cancelled payments.
  paidAmount: { type: Number, default: undefined, min: 0 },
  payments: {
    type: [{
      _id: false,
      key: { type: String, required: true },
      amount: { type: Number, required: true, min: 0 },
      method: { type: String, enum: ['cash', 'momo', 'card', 'bank'], required: true },
      at: { type: Date, required: true },
      workerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker' },
      workerName: String,
      shiftKey: String,
      cancelledAt: { type: Date, default: null },
      // What the customer still owed right after, for the receipt
      owedAfter: Number,
    }],
    default: undefined,
  },
  // Snapshot prices at time of sale (in case product prices change later)
  costPriceSnapshot: {
    type: Number,
    required: false,
  },
  sellingPriceSnapshot: {
    type: Number,
    required: false,
  },
  profit: {
    type: Number,
    required: true,
  },
  revenue: {
    type: Number,
    required: true,
  },
  // Who made the sale (see models/Worker.js). Empty: not assigned.
  workerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Worker',
  },
  workerName: String,
  // The worker's shift, when one was open (see models/Shift.js)
  shiftKey: String,
  offlineSyncId: {
    type: String,
    sparse: true,
    trim: true,
  },
  // Voiding keeps the sale for the audit trail instead of deleting it.
  // Voided sales are hidden from every query unless includeVoided is set.
  voidedAt: { type: Date, default: null },
  voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  voidReason: { type: String, trim: true, maxlength: 200, default: undefined },
}, {
  timestamps: true,
  toJSON: { virtuals: true },
});

// Indexes for fast time-range queries
saleSchema.index({ userId: 1, createdAt: -1 });
saleSchema.index({ userId: 1, productId: 1, createdAt: -1 });
saleSchema.index({ userId: 1, shiftKey: 1 });
saleSchema.index({ userId: 1, paymentMethod: 1, paymentStatus: 1, createdAt: 1 });
saleSchema.index({ userId: 1, 'payments.key': 1 });
saleSchema.index({ userId: 1, 'payments.shiftKey': 1 });
saleSchema.index(
  { userId: 1, offlineSyncId: 1 },
  {
    unique: true,
    partialFilterExpression: { offlineSyncId: { $type: "string", $gt: "" } },
  }
);

// Hide voided sales from reads unless the query opts in with
// .setOptions({ includeVoided: true }). Deletes are not filtered (removing an
// account removes all of its sales).
function excludeVoided() {
  if (this.getOptions().includeVoided) return;
  const filter = this.getFilter();
  if (!Object.prototype.hasOwnProperty.call(filter, 'voidedAt')) {
    this.where({ voidedAt: null });
  }
}
saleSchema.pre(['find', 'findOne', 'countDocuments', 'findOneAndUpdate', 'updateOne', 'updateMany'], excludeVoided);
saleSchema.pre('aggregate', function () {
  if (this.options && this.options.includeVoided) return;
  const first = this.pipeline()[0];
  if (first && first.$match && Object.prototype.hasOwnProperty.call(first.$match, 'voidedAt')) return;
  this.pipeline().unshift({ $match: { voidedAt: null } });
});

// Pre-save: auto-calculate profit and revenue for single-item sales
saleSchema.pre('save', function () {
  if (this.items && this.items.length > 0) {
    // Multi-item checkout - totals already calculated
    if (!this.profit) this.profit = this.totalProfit || 0;
    if (!this.revenue) this.revenue = this.totalAmount || 0;
  } else {
    // Single-item sale: keep the totals the route worked out
    if (!this.revenue) this.revenue = this.sellingPriceSnapshot * this.quantity;
    if (!this.profit) this.profit = this.revenue - this.costPriceSnapshot * this.quantity;
  }
});

module.exports = mongoose.model('Sale', saleSchema);
