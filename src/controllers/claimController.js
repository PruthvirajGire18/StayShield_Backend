const mongoose = require('mongoose');
const Claim = require('../models/Claim.model');
const { logAdminAction } = require('../utils/auditLogger');
const { Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');
const User = require('../models/User.model');
const { decryptText } = require('../utils/crypto');

const VALID_ITEM_CATEGORIES = [
  'Furniture',
  'Electronics',
  'Appliances',
  'Glass_Fixtures',
  'Linens_Decor',
  'Structural',
];

const ensurePayoutTransaction = async (claim, targetStatus = 'Pending', payoutReferenceId) => {
  if (claim.approvedPayoutAmount <= 0) return null;

  const existing = await Transaction.findOne({ claimId: claim._id, type: 'PAYOUT' });
  if (existing) {
    if (existing.status === 'Pending' && targetStatus === 'Success') {
      existing.status = 'Success';
      if (payoutReferenceId) existing.payoutReferenceId = payoutReferenceId;
      await existing.save();
    }
    return existing;
  }

  try {
    return await Transaction.create({
      hostId: claim.hostId,
      policyId: claim.policyId._id || claim.policyId,
      claimId: claim._id,
      type: 'PAYOUT',
      amount: claim.approvedPayoutAmount,
      currency: 'INR',
      status: targetStatus,
      payoutReferenceId: targetStatus === 'Success' ? payoutReferenceId : undefined,
      description: `Approved claim payout for ${claim.claimNumber}`,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const concurrent = await Transaction.findOne({ claimId: claim._id, type: 'PAYOUT' });
    if (concurrent && concurrent.status === 'Pending' && targetStatus === 'Success') {
      concurrent.status = 'Success';
      if (payoutReferenceId) concurrent.payoutReferenceId = payoutReferenceId;
      await concurrent.save();
    }
    return concurrent;
  }
};

const formatHostPayoutDestination = (payoutMethod) => {
  if (!payoutMethod || !payoutMethod.methodType) return null;

  if (payoutMethod.methodType === 'UPI') {
    return {
      methodType: 'UPI',
      upiId: payoutMethod.upiId || null,
      accountHolderName: payoutMethod.accountHolderName || null,
      summary: `UPI: ${payoutMethod.upiId}`,
    };
  }

  let accountNumber = null;
  if (payoutMethod.accountNumberEncrypted) {
    try {
      accountNumber = decryptText(payoutMethod.accountNumberEncrypted);
    } catch {
      accountNumber = null;
    }
  }

  const bankPrefix = payoutMethod.bankName ? `${payoutMethod.bankName} ` : '';
  return {
    methodType: 'Bank',
    accountHolderName: payoutMethod.accountHolderName || null,
    bankName: payoutMethod.bankName || null,
    accountNumber,
    accountNumberLast4: payoutMethod.accountNumberLast4 || null,
    ifscCode: payoutMethod.ifscCode || null,
    summary: `Bank: ${bankPrefix}••••${payoutMethod.accountNumberLast4 || ''} (${payoutMethod.ifscCode || ''})`,
  };
};

const generateClaimNumber = () => {
  return `CLM-${new Date().getUTCFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
};

// @desc    Submit a new damage claim (Host)
// @route   POST /api/v1/claims
const createClaim = async (req, res) => {
  try {
    const {
      policyId,
      incidentDate,
      description,
      guestReservationCode,
      damagedItems,
      evidencePhotos,
      repairInvoiceUrl,
    } = req.body || {};

    if (
      !policyId ||
      !incidentDate ||
      typeof description !== 'string' ||
      !Array.isArray(damagedItems) ||
      damagedItems.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Policy, incident date, description, and at least one damaged item are required',
      });
    }

    if (!mongoose.Types.ObjectId.isValid(policyId)) {
      return res.status(400).json({ success: false, message: 'Invalid policy ID' });
    }

    const trimmedDescription = description.trim();
    if (trimmedDescription.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Incident description must be at least 10 characters long',
      });
    }

    const normalizedItems = [];
    for (const item of damagedItems) {
      const cost = item?.estimatedCost === '' || item?.estimatedCost == null ? NaN : Number(item.estimatedCost);
      const category = item?.category || 'Furniture';
      if (
        typeof item?.itemName !== 'string' ||
        !item.itemName.trim() ||
        !VALID_ITEM_CATEGORIES.includes(category) ||
        !Number.isFinite(cost) ||
        cost < 1
      ) {
        return res.status(400).json({
          success: false,
          message: 'Each damaged item requires a valid name, category, and repair estimate of at least INR 1',
        });
      }
      normalizedItems.push({
        itemName: item.itemName.trim(),
        category,
        estimatedCost: cost,
      });
    }

    const policy = await Policy.findOne({ _id: policyId, hostId: req.user._id });
    if (!policy) {
      return res.status(404).json({ success: false, message: 'Policy not found' });
    }

    if (!['Active', 'Completed'].includes(policy.status)) {
      return res.status(400).json({
        success: false,
        message: `Claims can only be filed against Active or Completed policies (Current: ${policy.status})`,
      });
    }

    const incident = new Date(incidentDate);
    if (Number.isNaN(incident.getTime())) {
      return res.status(400).json({ success: false, message: 'Enter a valid incident date' });
    }
    const incidentDay = Date.UTC(incident.getUTCFullYear(), incident.getUTCMonth(), incident.getUTCDate());
    const checkInDay = Date.UTC(
      policy.checkInDate.getUTCFullYear(),
      policy.checkInDate.getUTCMonth(),
      policy.checkInDate.getUTCDate()
    );
    const checkOutDay = Date.UTC(
      policy.checkOutDate.getUTCFullYear(),
      policy.checkOutDate.getUTCMonth(),
      policy.checkOutDate.getUTCDate()
    );
    // Allow up to UTC+14 calendar day so hosts in UTC+ timezones (e.g., IST) can file same-day claims after midnight.
    const maxCurrentCal = new Date(Date.now() + 14 * 3600 * 1000);
    const maxCurrentDay = Date.UTC(
      maxCurrentCal.getUTCFullYear(),
      maxCurrentCal.getUTCMonth(),
      maxCurrentCal.getUTCDate()
    );
    if (incidentDay < checkInDay || incidentDay > checkOutDay || incidentDay > maxCurrentDay) {
      return res.status(400).json({ success: false, message: 'Incident date must fall within the insured stay' });
    }

    const claimDeadline = new Date(policy.coverageEndsAt || policy.checkOutDate).getTime() + 72 * 60 * 60 * 1000;
    if (Date.now() > claimDeadline) {
      return res.status(400).json({ success: false, message: 'Claims must be submitted within 72 hours after check-out' });
    }

    const totalClaimedAmount = Number(
      normalizedItems.reduce((sum, item) => sum + item.estimatedCost, 0).toFixed(2)
    );

    let claim;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        claim = await Claim.create({
          claimNumber: generateClaimNumber(),
          policyId: policy._id,
          propertyId: policy.propertyId,
          hostId: req.user._id,
          incidentDate: incident,
          description: trimmedDescription,
          guestReservationCode: typeof guestReservationCode === 'string' ? guestReservationCode.trim() : undefined,
          damagedItems: normalizedItems,
          totalClaimedAmount,
          deductibleApplied: policy.deductibleAmount || 0,
          evidencePhotos: Array.isArray(evidencePhotos) ? evidencePhotos.filter((u) => typeof u === 'string' && u.trim()) : [],
          repairInvoiceUrl: typeof repairInvoiceUrl === 'string' && repairInvoiceUrl.trim() ? repairInvoiceUrl.trim() : undefined,
          status: 'Submitted',
        });
        break;
      } catch (err) {
        if (err.code !== 11000 || attempt === 2) throw err;
      }
    }

    return res.status(201).json({ success: true, data: claim });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get all claims for logged-in host
// @route   GET /api/v1/claims
const getHostClaims = async (req, res) => {
  try {
    const claims = await Claim.find({ hostId: req.user._id })
      .populate('propertyId', 'title address.city')
      .populate('policyId', 'policyNumber coverageLimit deductibleAmount coverageTier')
      .sort({ createdAt: -1 });

    return res.status(200).json({ success: true, count: claims.length, data: claims });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get ALL claims across platform (Admin / Adjuster Workbench)
// @route   GET /api/v1/claims/admin/all
const getAllClaimsAdmin = async (req, res) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;

    const claims = await Claim.find(filter)
      .populate({
        path: 'hostId',
        select:
          'fullName email payoutMethod.methodType payoutMethod.upiId payoutMethod.accountHolderName payoutMethod.bankName +payoutMethod.accountNumberEncrypted payoutMethod.accountNumberLast4 payoutMethod.ifscCode',
      })
      .populate('propertyId', 'title address.city coverageTier')
      .populate('policyId', 'policyNumber coverageLimit deductibleAmount totalPremium')
      .sort({ createdAt: -1 });

    const enrichedClaims = claims.map((doc) => {
      const obj = doc.toObject();
      const hostPayoutDestination = formatHostPayoutDestination(obj.hostId?.payoutMethod);
      if (obj.hostId?.payoutMethod) {
        delete obj.hostId.payoutMethod.accountNumberEncrypted;
      }
      obj.hostPayoutDestination = hostPayoutDestination;
      return obj;
    });

    return res.status(200).json({ success: true, count: enrichedClaims.length, data: enrichedClaims });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Adjudicate a claim (Approve / Reject / Mark Paid)
// @route   PATCH /api/v1/claims/admin/:id/adjudicate
const adjudicateClaim = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid claim ID' });
    }

    const { status, approvedGrossAmount, adjusterNotes, payoutReferenceId } = req.body || {};

    if (!['Under_Review', 'Approved', 'Rejected', 'Paid'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid adjudication status' });
    }

    const claim = await Claim.findById(req.params.id).populate('policyId');
    if (!claim) {
      return res.status(404).json({ success: false, message: 'Claim not found' });
    }

    if (status === 'Paid') {
      if (claim.status !== 'Approved') {
        return res.status(409).json({
          success: false,
          message: `Only Approved claims can be marked Paid (Current: ${claim.status})`,
        });
      }

      const trimmedRef = typeof payoutReferenceId === 'string' ? payoutReferenceId.trim() : '';
      if (claim.approvedPayoutAmount > 0 && (trimmedRef.length < 4 || trimmedRef.length > 100)) {
        return res.status(400).json({
          success: false,
          message: 'A valid transfer reference / UTR ID (4-100 characters) is required to mark payout Paid',
        });
      }

      const host = await User.findById(claim.hostId).select('payoutMethod');
      const destination = formatHostPayoutDestination(host?.payoutMethod);
      const payoutMethodSnapshot = destination?.summary || 'Offline / Unspecified';

      await ensurePayoutTransaction(claim, 'Success', trimmedRef || undefined);
      claim.status = 'Paid';
      if (trimmedRef) claim.payoutReferenceId = trimmedRef;
      claim.payoutMethodSnapshot = payoutMethodSnapshot;
      claim.paidBy = req.user._id;
      claim.paidAt = new Date();
      if (adjusterNotes !== undefined) claim.adjusterNotes = adjusterNotes;
      claim.reviewedBy = req.user._id;
      claim.reviewedAt = new Date();
      await claim.save();

      await logAdminAction({
        actor: req.user,
        action: 'CLAIM_PAID',
        targetType: 'Claim',
        targetId: claim._id,
        targetLabel: claim.claimNumber,
        details: `Claim payout marked Paid${trimmedRef ? ` (Ref: ${trimmedRef})` : ''}`,
        metadata: {
          status,
          approvedPayoutAmount: claim.approvedPayoutAmount,
          payoutReferenceId: trimmedRef || undefined,
          payoutMethodSnapshot,
          adjusterNotes,
        },
      });

      return res.status(200).json({
        success: true,
        message: `Claim ${claim.claimNumber} updated to Paid`,
        data: claim,
      });
    }

    if (['Approved', 'Rejected', 'Paid'].includes(claim.status)) {
      if (claim.status === 'Approved') {
        await ensurePayoutTransaction(claim, 'Pending');
      }
      return res.status(409).json({ success: false, message: `Claim has already been ${claim.status.toLowerCase()}` });
    }

    if (status === 'Approved') {
      const hasExplicitGross =
        approvedGrossAmount !== undefined && approvedGrossAmount !== null && approvedGrossAmount !== '';
      const gross = hasExplicitGross ? Number(approvedGrossAmount) : claim.totalClaimedAmount;
      if (!Number.isFinite(gross) || gross < 0 || gross > claim.totalClaimedAmount) {
        return res.status(400).json({
          success: false,
          message: `Approved gross amount must be between 0 and ${claim.totalClaimedAmount}`,
        });
      }
      const deductible = claim.policyId?.deductibleAmount || 0;
      const cap = claim.policyId?.coverageLimit || gross;
      const previousPayouts = await Transaction.aggregate([
        {
          $match: {
            policyId: claim.policyId._id || claim.policyId,
            type: 'PAYOUT',
            status: { $in: ['Pending', 'Success'] },
          },
        },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]);
      const remainingCoverage = Math.max(0, cap - (previousPayouts[0]?.total || 0));

      // The policy coverage limit is cumulative across all approved payouts.
      const netPayout = Math.max(0, Math.min(gross - deductible, remainingCoverage));
      claim.deductibleApplied = deductible;
      claim.approvedPayoutAmount = Number(netPayout.toFixed(2));
    } else if (status === 'Rejected') {
      claim.approvedPayoutAmount = 0;
    }

    claim.status = status;
    if (adjusterNotes !== undefined) claim.adjusterNotes = adjusterNotes;
    claim.reviewedBy = req.user._id;
    claim.reviewedAt = new Date();

    await claim.save();

    if (status === 'Approved' && claim.approvedPayoutAmount > 0) {
      await ensurePayoutTransaction(claim, 'Pending');
    }

    await logAdminAction({
      actor: req.user,
      action: status === 'Approved' ? 'CLAIM_APPROVED' : status === 'Rejected' ? 'CLAIM_REJECTED' : 'CLAIM_UPDATED',
      targetType: 'Claim',
      targetId: claim._id,
      targetLabel: claim.claimNumber,
      details: `Claim adjudication status: ${status}`,
      metadata: { status, approvedPayoutAmount: claim.approvedPayoutAmount, adjusterNotes },
    });

    return res.status(200).json({
      success: true,
      message: `Claim ${claim.claimNumber} updated to ${status}`,
      data: claim,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  createClaim,
  getHostClaims,
  getAllClaimsAdmin,
  adjudicateClaim,
};
