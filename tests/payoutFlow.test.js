const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/User.model');
const Claim = require('../src/models/Claim.model');
const Transaction = require('../src/models/Transaction.model');
const AuditLog = require('../src/models/AuditLog');
const { updatePayoutMethod } = require('../src/controllers/billingController');
const { adjudicateClaim } = require('../src/controllers/claimController');

const createMockRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

describe('host payout method and adjuster claim settlement', () => {
  const originalKey = process.env.ENCRYPTION_KEY;
  const originalUserFindById = User.findById;
  const originalClaimFindById = Claim.findById;
  const originalTxFindOne = Transaction.findOne;
  const originalAuditCreate = AuditLog.create;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  afterEach(() => {
    process.env.ENCRYPTION_KEY = originalKey;
    User.findById = originalUserFindById;
    Claim.findById = originalClaimFindById;
    Transaction.findOne = originalTxFindOne;
    AuditLog.create = originalAuditCreate;
  });

  it('validates and encrypts host Bank payout method without returning raw account number', async () => {
    const fakeUser = {
      _id: '507f1f77bcf86cd799439012',
      fullName: 'Rohan Sharma',
      payoutMethod: null,
      save: async () => {},
    };
    User.findById = async () => fakeUser;

    const badReq = {
      user: { _id: fakeUser._id },
      body: {
        methodType: 'Bank',
        accountHolderName: 'Rohan Sharma',
        accountNumber: '123456789012',
        ifscCode: 'INVALID',
      },
    };
    const badRes = createMockRes();
    await updatePayoutMethod(badReq, badRes);
    assert.equal(badRes.statusCode, 400);

    const goodReq = {
      user: { _id: fakeUser._id },
      body: {
        methodType: 'Bank',
        accountHolderName: 'Rohan Sharma',
        bankName: 'HDFC Bank',
        accountNumber: '123456789012',
        ifscCode: 'hdfc0001234',
      },
    };
    const goodRes = createMockRes();
    await updatePayoutMethod(goodReq, goodRes);

    assert.equal(goodRes.statusCode, 200);
    assert.equal(goodRes.body.data.configured, true);
    assert.equal(goodRes.body.data.accountNumberLast4, '9012');
    assert.equal(goodRes.body.data.ifscCode, 'HDFC0001234');
    assert.equal(goodRes.body.data.accountNumberEncrypted, undefined);
    assert.ok(fakeUser.payoutMethod.accountNumberEncrypted.includes(':'));
  });

  it('requires a UTR/reference ID to mark an Approved claim Paid and settles Pending payout transaction', async () => {
    const fakeClaim = {
      _id: '507f1f77bcf86cd799439020',
      claimNumber: 'CLM-2026-10001',
      policyId: { _id: '507f1f77bcf86cd799439021' },
      hostId: '507f1f77bcf86cd799439012',
      status: 'Approved',
      approvedPayoutAmount: 3500,
      save: async () => {},
    };
    const fakeTx = {
      _id: 'tx-pay-1',
      status: 'Pending',
      payoutReferenceId: null,
      save: async () => {},
    };
    let loggedAction = null;

    Claim.findById = () => ({
      populate: async () => fakeClaim,
    });
    User.findById = () => ({
      select: async () => ({
        payoutMethod: { methodType: 'UPI', upiId: 'rohan@okicici' },
      }),
    });
    Transaction.findOne = async () => fakeTx;
    AuditLog.create = async (entry) => {
      loggedAction = entry;
    };

    const missingRefReq = {
      params: { id: fakeClaim._id },
      user: { _id: '507f1f77bcf86cd799439099', role: 'adjuster' },
      body: { status: 'Paid', payoutReferenceId: '' },
    };
    const missingRefRes = createMockRes();
    await adjudicateClaim(missingRefReq, missingRefRes);
    assert.equal(missingRefRes.statusCode, 400);

    const paidReq = {
      params: { id: fakeClaim._id },
      user: { _id: '507f1f77bcf86cd799439099', role: 'adjuster' },
      body: { status: 'Paid', payoutReferenceId: 'UTR9988776655', adjusterNotes: 'Sent via UPI' },
    };
    const paidRes = createMockRes();
    await adjudicateClaim(paidReq, paidRes);

    assert.equal(paidRes.statusCode, 200);
    assert.equal(fakeClaim.status, 'Paid');
    assert.equal(fakeClaim.payoutReferenceId, 'UTR9988776655');
    assert.equal(fakeClaim.payoutMethodSnapshot, 'UPI: rohan@okicici');
    assert.equal(fakeTx.status, 'Success');
    assert.equal(fakeTx.payoutReferenceId, 'UTR9988776655');
    assert.equal(loggedAction.action, 'CLAIM_PAID');
    assert.equal(loggedAction.actorRole, 'adjuster');
    assert.equal(loggedAction.metadata.payoutReferenceId, 'UTR9988776655');
  });
});
