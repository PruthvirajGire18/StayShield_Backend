const Claim = require('../models/Claim.model');
const { logAdminAction } = require('../utils/auditLogger');
const { Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');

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
    } = req.body;

    if (!policyId || !incidentDate || !description || !damagedItems || damagedItems.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Policy, incident date, description, and at least one damaged item are required',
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

    const totalClaimedAmount = damagedItems.reduce((sum, item) => sum + Number(item.estimatedCost || 0), 0);
    const claimNumber = `CLM-${new Date().getUTCFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
    const claim = await Claim.create({
      claimNumber,
      policyId: policy._id,
      propertyId: policy.propertyId,
      hostId: req.user._id,
      incidentDate,
      description,
      guestReservationCode,
      damagedItems,
      totalClaimedAmount,
      deductibleApplied: policy.deductibleAmount || 0,
      evidencePhotos: evidencePhotos || [],
      repairInvoiceUrl,
      status: 'Submitted',
    });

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
      .populate('hostId', 'fullName email')
      .populate('propertyId', 'title address.city coverageTier')
      .populate('policyId', 'policyNumber coverageLimit deductibleAmount totalPremium')
      .sort({ createdAt: -1 });

    return res.status(200).json({ success: true, count: claims.length, data: claims });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Adjudicate a claim (Approve / Reject / Mark Paid)
// @route   PATCH /api/v1/claims/admin/:id/adjudicate
const adjudicateClaim = async (req, res) => {
  try {
    const { status, approvedGrossAmount, adjusterNotes } = req.body;

    if (!['Under_Review', 'Approved', 'Rejected', 'Paid'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid adjudication status' });
    }

    const claim = await Claim.findById(req.params.id).populate('policyId');
    if (!claim) {
      return res.status(404).json({ success: false, message: 'Claim not found' });
    }

    if (status === 'Approved' || status === 'Paid') {
      const gross = Number(approvedGrossAmount ?? claim.totalClaimedAmount);
      const deductible = claim.policyId?.deductibleAmount || 0;
      const cap = claim.policyId?.coverageLimit || gross;

      // Net Payout = Min(Gross Approved - Deductible, Policy Coverage Cap)
      const netPayout = Math.max(0, Math.min(gross - deductible, cap));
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
      const existingPayout = await Transaction.exists({ claimId: claim._id, type: 'PAYOUT' });
      if (!existingPayout) {
        try {
          await Transaction.create({
            hostId: claim.hostId,
            policyId: claim.policyId._id || claim.policyId,
            claimId: claim._id,
            type: 'PAYOUT',
            amount: claim.approvedPayoutAmount,
            currency: 'INR',
            status: 'Success',
            description: `Approved claim payout for ${claim.claimNumber}`,
          });
        } catch (error) {
          if (error.code !== 11000) throw error;
        }
      }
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
