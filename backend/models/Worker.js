const mongoose = require('mongoose');

// A person who sells in the shop. Workers share the shop's login and identify
// themselves with a PIN, so each sale carries the name of who made it.
// Workers are switched off, never deleted: their old sales keep their name.
const workerSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: [60, 'Name cannot exceed 60 characters'],
  },
  // Lower-case name: two workers of one shop can't be told apart by name only
  nameKey: { type: String, required: true },
  isActive: { type: Boolean, default: true },
  pin: {
    salt: { type: String, required: true },
    hash: { type: String, required: true },
    iterations: { type: Number, required: true },
  },
  failedAttempts: { type: Number, default: 0 },
  lockUntil: { type: Date, default: null },
}, {
  timestamps: true,
});

workerSchema.index({ userId: 1, nameKey: 1 }, { unique: true });

module.exports = mongoose.model('Worker', workerSchema);
