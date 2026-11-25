const mongoose = require('mongoose');

const CalendarEventSchema = new mongoose.Schema(
  {
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
    feedId: { type: mongoose.Schema.Types.ObjectId, required: true },
    icalUid: { type: String, required: true },
    eventType: { type: String, enum: ['RESERVATION', 'OWNER_BLOCK'], required: true },
    rawSummary: { type: String, default: '' },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    isActiveInFeed: { type: Boolean, default: true },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

CalendarEventSchema.index({ feedId: 1, icalUid: 1 }, { unique: true });
CalendarEventSchema.index({ propertyId: 1, startDate: 1, endDate: 1 });

const CalendarEvent = mongoose.model('CalendarEvent', CalendarEventSchema);

const PolicySchema = new mongoose.Schema(
  {
    policyNumber: { type: String, required: true, unique: true },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true, index: true },
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    parentPolicyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Policy' },
    icalEventUid: { type: String, required: true },
    aliasEventUids: [{ type: String }],
    checkInDate: { type: Date, required: true },
    checkOutDate: { type: Date, required: true },
    scheduledBillingAt: { type: Date, required: true },
    coverageStartsAt: { type: Date, required: true },
    coverageEndsAt: { type: Date, required: true },
    totalNights: { type: Number, required: true, min: 1 },
    coverageTier: { type: String, enum: ['Essential', 'Standard', 'Premier'], required: true },
    coverageLimit: { type: Number, required: true },
    liabilityLimit: { type: Number, default: 0 },
    deductibleAmount: { type: Number, default: 0 },
    baseRateSnapshot: { type: Number, required: true },
    multiplierApplied: { type: Number, default: 1.0 },
    effectiveNightlyRate: { type: Number, required: true },
    totalPremium: { type: Number, required: true },
    currency: { type: String, default: 'USD', uppercase: true },
    status: {
      type: String,
      enum: ['Scheduled', 'Payment_Failed', 'Active', 'Completed', 'Void', 'Lapsed_Unpaid', 'Canceled_Refunded'],
      default: 'Scheduled',
    },
    billingRetryCount: { type: Number, default: 0 },
    certificateS3Key: { type: String },
    activatedAt: { type: Date },
    voidedAt: { type: Date },
  },
  { timestamps: true }
);

PolicySchema.index({ status: 1, scheduledBillingAt: 1 });
PolicySchema.index({ propertyId: 1, checkInDate: 1, checkOutDate: 1 });

const Policy = mongoose.model('Policy', PolicySchema);

module.exports = { CalendarEvent, Policy };