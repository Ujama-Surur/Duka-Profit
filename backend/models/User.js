const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Name is required'],
    trim: true,
    minlength: [2, 'Name must be at least 2 characters'],
    maxlength: [100, 'Name cannot exceed 100 characters'],
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    unique: true,
    lowercase: true,
    trim: true,
    match: [/^\S+@\S+\.\S+$/, 'Invalid email format'],
  },
  password: {
    type: String,
    required: [true, 'Password is required'],
    minlength: [6, 'Password must be at least 6 characters'],
    select: false, // Never return password in queries
  },
  // Legacy license fields - keeping for backward compatibility
  licenseKey: {
    type: String,
    trim: true,
  },
  licenseStatus: {
    type: String,
    enum: ['active', 'expired', 'suspended', 'unlicensed'],
    default: 'unlicensed',
  },
  deviceId: {
    type: String,
    default: null,
  },
  licenseVerifiedAt: {
    type: Date,
    default: Date.now,
  },
  // New subscription-related fields
  phone: {
    type: String,
    trim: true,
    default: '',
  },
  currentSubscription: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Subscription',
    default: null,
  },
  subscriptionStatus: {
    type: String,
    enum: ['TRIAL', 'ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'CANCELLED', 'SUSPENDED', 'PENDING', 'NONE'],
    default: 'NONE',
  },
  isEmailVerified: {
    type: Boolean,
    default: false
  },
  emailVerificationToken: {
    type: String,
    select: false
  },
  emailVerificationExpires: {
    type: Date,
    select: false
  },
  lastLoginAt: {
    type: Date,
    default: Date.now
  },
  loginAttempts: {
    type: Number,
    default: 0
  },
  lockUntil: {
    type: Date
  },
  // Keep existing fields for backward compatibility
  language: {
    type: String,
    enum: ['en', 'rw', 'sw', 'fr'],
    default: 'en',
  },
  role: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user',
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  resetPasswordToken: String,
  resetPasswordExpire: Date,
  // Sign-ins issued before this moment are rejected (password changed/reset)
  passwordChangedAt: Date,
  // Receipt customization fields
  storeName: {
    type: String,
    default: '',
    trim: true,
    maxlength: [100, 'Store name cannot exceed 100 characters'],
  },
  receiptHeader: {
    type: String,
    default: '',
    trim: true,
    maxlength: [500, 'Receipt header cannot exceed 500 characters'],
  },
  // How many percent a cashier may lower a price at checkout (0 = not at all)
  maxDiscountPercent: {
    type: Number,
    default: 0,
    min: 0,
    max: 90,
  },
  receiptFooter: {
    type: String,
    default: 'Thank you for your business!',
    trim: true,
    maxlength: [500, 'Receipt footer cannot exceed 500 characters'],
  },
}, {
  timestamps: true,
});

// Hash password before save
userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 12);
  // Ends every existing session for this account. Back-dated 1s because JWT
  // iat has whole-second precision and the new token is issued right after.
  if (!this.isNew) this.passwordChangedAt = new Date(Date.now() - 1000);
});

// Compare passwords
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Remove sensitive fields from JSON output
userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.resetPasswordToken;
  delete obj.resetPasswordExpire;
  delete obj.__v;
  return obj;
};

// Generate and hash password token
userSchema.methods.getResetPasswordToken = function () {
  // Generate token
  const resetToken = crypto.randomBytes(20).toString('hex');

  // Hash token and set to resetPasswordToken field
  this.resetPasswordToken = crypto
    .createHash('sha256')
    .update(resetToken)
    .digest('hex');

  // Set expire (10 minutes)
  this.resetPasswordExpire = Date.now() + 10 * 60 * 1000;

  return resetToken;
};

module.exports = mongoose.model('User', userSchema);
