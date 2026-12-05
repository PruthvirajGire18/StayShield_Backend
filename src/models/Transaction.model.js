const mongoose = require('mongoose');

const TransactionSchema = new mongoose.Schema(
  {
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    policyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Policy', required: true, immutable: true },
    claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', immutable: true },
    type: { type: String, enum: ['CHARGE', 'PAYOUT', 'REFUND'], required: true, immutable: true },
    amount: { type: Number, required: true, min: 0, immutable: true },
    currency: { type: String, enum: ['INR'], default: 'INR', required: true, immutable: true },
    status: { type: String, enum: ['Pending', 'Success', 'Failed'], default: 'Pending', required: true },
    razorpayOrderId: { type: String, immutable: true },
    razorpayPaymentId: { type: String },
    razorpaySignature: { type: String, select: false },
    payoutReferenceId: { type: String, trim: true },
    description: { type: String, required: true, immutable: true },
  },
  { timestamps: true }
);

TransactionSchema.index(
  { claimId: 1, type: 1 },
  { unique: true, partialFilterExpression: { claimId: { $type: 'objectId' }, type: 'PAYOUT' } }
);
TransactionSchema.index(
  { policyId: 1, type: 1 },
  { unique: true, partialFilterExpression: { type: 'CHARGE', status: 'Pending' } }
);

TransactionSchema.pre('save', async function () {
  if (this.isNew) return;

  const previous = await this.constructor.findById(this._id).select('status');
  if (previous && previous.status !== 'Pending' && this.isModified()) {
    throw new Error('Completed transaction ledger entries are immutable');
  }
  if (previous && previous.status === 'Pending' && this.isModified('status') && !['Success', 'Failed'].includes(this.status)) {
    throw new Error('Transaction status must transition from Pending to Success or Failed');
  }
});

TransactionSchema.pre('deleteOne', { document: true, query: false }, function () {
  throw new Error('Transaction ledger entries cannot be deleted');
});
TransactionSchema.pre('deleteOne', { document: false, query: true }, function () {
  throw new Error('Transaction ledger entries cannot be deleted');
});
TransactionSchema.pre('deleteMany', function () {
  throw new Error('Transaction ledger entries cannot be deleted');
});
TransactionSchema.pre('findOneAndDelete', function () {
  throw new Error('Transaction ledger entries cannot be deleted');
});
TransactionSchema.pre('updateOne', function () {
  throw new Error('Transaction ledger entries cannot be updated through query operations');
});
TransactionSchema.pre('updateMany', function () {
  throw new Error('Transaction ledger entries cannot be updated through query operations');
});
TransactionSchema.pre('findOneAndUpdate', function () {
  throw new Error('Transaction ledger entries cannot be updated through query operations');
});
TransactionSchema.pre('replaceOne', function () {
  throw new Error('Transaction ledger entries cannot be replaced');
});

module.exports = mongoose.model('Transaction', TransactionSchema);
