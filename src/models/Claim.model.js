const mongoose = require('mongoose');

const DamagedItemSubSchema = new mongoose.Schema({
  itemName: { type: String, required: true, trim: true },
  category: {
    type: String,
    enum: ['Furniture', 'Electronics', 'Appliances', 'Glass_Fixtures', 'Linens_Decor', 'Structural'],
    default: 'Furniture',
  },
  estimatedCost: { type: Number, required: true, min: 1 },
  approvedCost: { type: Number, default: 0 },
});

const ClaimSchema = new mongoose.Schema(
  {
    claimNumber: { type: String, required: true, unique: true },
    policyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Policy', required: true, index: true },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    incidentDate: { type: Date, required: true },
    description: { type: String, required: true, trim: true, minlength: 10 },
    guestReservationCode: { type: String, trim: true },
    damagedItems: [DamagedItemSubSchema],
    totalClaimedAmount: { type: Number, required: true, min: 1 },
    deductibleApplied: { type: Number, default: 0 },
    approvedPayoutAmount: { type: Number, default: 0 },
    evidencePhotos: [{ type: String }],
    repairInvoiceUrl: { type: String },
    status: {
      type: String,
      enum: ['Submitted', 'Under_Review', 'Approved', 'Rejected', 'Paid'],
      default: 'Submitted',
      index: true,
    },
    adjusterNotes: { type: String },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    payoutReferenceId: { type: String, trim: true },
    payoutMethodSnapshot: { type: String, trim: true },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    paidAt: { type: Date },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Claim', ClaimSchema);
