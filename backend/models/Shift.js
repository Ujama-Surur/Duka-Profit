const mongoose = require('mongoose');

// One worker's turn at the cash drawer: cash counted at the start and at the
// end. Sales made during it carry its `key` (Sale.shiftKey). What should be in
// the drawer is worked out when shown, because offline sales can arrive later.
const shiftSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Made on the device, so a shift can start offline and retries are safe
  key: { type: String, required: true, maxlength: 100 },
  workerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', required: true },
  workerName: { type: String, required: true },
  isOpen: { type: Boolean, default: true },
  openedAt: { type: Date, required: true },
  openingCash: { type: Number, required: true, min: 0 },
  closedAt: { type: Date, default: null },
  closingCash: { type: Number, default: null, min: 0 },
  closedByOwner: { type: Boolean, default: false },
  note: { type: String, trim: true, maxlength: 300 },
}, {
  timestamps: true,
});

shiftSchema.index({ userId: 1, key: 1 }, { unique: true });
shiftSchema.index({ userId: 1, openedAt: -1 });
// A worker has at most one open shift
shiftSchema.index({ userId: 1, workerId: 1 }, { unique: true, partialFilterExpression: { isOpen: true } });

module.exports = mongoose.model('Shift', shiftSchema);
