const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String },
    oauthProvider: { type: String, enum: ['google'] },
    oauthId: { type: String },
    phoneNumber: { type: String, trim: true },
    countryCode: { type: String, required: true, default: 'IN', uppercase: true, minlength: 2, maxlength: 2 },
    role: { type: String, enum: ['host', 'adjuster', 'super_admin'], default: 'host', index: true },
    accountStatus: { type: String, enum: ['active', 'suspended', 'under_review'], default: 'active' },
    isEmailVerified: { type: Boolean, default: false },
    billingReady: { type: Boolean, default: false },
    stripeCustomerId: { type: String, unique: true, sparse: true },
    stripeConnectId: { type: String, unique: true, sparse: true },
    defaultPaymentMethodId: { type: String },
    lastLoginAt: { type: Date },
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', UserSchema);