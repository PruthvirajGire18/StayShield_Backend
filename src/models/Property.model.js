const mongoose = require('mongoose');

const CalendarFeedSubSchema = new mongoose.Schema(
  {
    platform: { type: String, enum: ['Airbnb', 'Vrbo', 'Booking', 'Direct'], required: true },
    icalUrlEncrypted: { type: String, required: true },
    icalUrlHash: { type: String, required: true },
    syncStatus: { type: String, enum: ['Healthy', 'Failing', 'Invalid_URL'], default: 'Healthy' },
    consecutiveFailures: { type: Number, default: 0 },
    lastSyncedAt: { type: Date },
    lastErrorMessage: { type: String },
  },
  { timestamps: true }
);

const PropertySchema = new mongoose.Schema(
  {
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 150 },
    propertyType: {
      type: String,
      enum: ['Apartment', 'Villa', 'House', 'Cabin', 'Studio', 'Townhouse'],
      default: 'Apartment',
    },
    bedrooms: { type: Number, required: true, min: 0, max: 30, default: 1 },
    bathrooms: { type: Number, required: true, min: 0.5, default: 1 },
    maxGuests: { type: Number, required: true, min: 1, default: 2 },
    hasPoolOrJacuzzi: { type: Boolean, default: false },
    address: {
      streetAddress: { type: String, required: true },
      city: { type: String, required: true },
      state: { type: String, required: true },
      postalCode: { type: String, required: true },
      country: { type: String, required: true, default: 'IN', uppercase: true },
    },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    estimatedContentsValue: { type: Number, required: true, min: 500 },
    highValueItems: [{
      name: { type: String, trim: true },
      estimatedValue: { type: Number, min: 1 },
    }],
    coverageTier: { type: String, enum: ['Essential', 'Standard', 'Premier'], default: 'Standard' },
    baseNightlyRate: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ['Draft', 'Active_Monitoring', 'Paused', 'Archived'],
      default: 'Draft',
      index: true,
    },
    calendarFeeds: [CalendarFeedSubSchema],
  },
  { timestamps: true }
);

module.exports = mongoose.model('Property', PropertySchema);
