const mongoose = require('mongoose');
const PDFDocument = require('pdfkit');
const { Policy, CalendarEvent } = require('../models/Policy.model');

// @desc    Get all policies with KPI summary for logged-in host
// @route   GET /api/v1/policies
const getPolicies = async (req, res) => {
  try {
    const filter = { hostId: req.user._id };
    if (req.query.status) filter.status = req.query.status;
    if (req.query.propertyId) {
      if (!mongoose.Types.ObjectId.isValid(req.query.propertyId)) {
        return res.status(400).json({ success: false, message: 'Invalid propertyId filter' });
      }
      filter.propertyId = req.query.propertyId;
    }

    const policies = await Policy.find(filter)
      .populate('propertyId', 'title address.city coverageTier')
      .sort({ checkInDate: 1 });

    const activePolicies = policies.filter((p) => p.status === 'Active');
    const scheduledPolicies = policies.filter((p) => p.status === 'Scheduled');

    const totalInsuredNights = policies.reduce(
      (sum, p) => (p.status !== 'Void' && p.status !== 'Lapsed_Unpaid' ? sum + (p.totalNights || 0) : sum),
      0
    );

    const totalPremium = policies.reduce(
      (sum, p) => (p.status !== 'Void' && p.status !== 'Lapsed_Unpaid' ? sum + (p.totalPremium || 0) : sum),
      0
    );

    return res.status(200).json({
      success: true,
      data: {
        summary: {
          activeCount: activePolicies.length,
          scheduledCount: scheduledPolicies.length,
          totalInsuredNights,
          totalPremium: Number(totalPremium.toFixed(2)),
        },
        policies,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get single policy details
// @route   GET /api/v1/policies/:id
const getPolicyById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid policy ID' });
    }

    const policy = await Policy.findOne({ _id: req.params.id, hostId: req.user._id }).populate(
      'propertyId',
      'title address propertyType'
    );

    if (!policy) {
      return res.status(404).json({ success: false, message: 'Policy not found' });
    }

    return res.status(200).json({ success: true, data: policy });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get unified policies + owner blocks for Dashboard Timeline
// @route   GET /api/v1/policies/timeline
const getCalendarTimeline = async (req, res) => {
  try {
    const policies = await Policy.find({
      hostId: req.user._id,
      status: { $ne: 'Void' },
    }).populate('propertyId', 'title');

    const propertyIds = [...new Set(policies.map((p) => p.propertyId?._id).filter(Boolean))];

    const ownerBlocks = await CalendarEvent.find({
      propertyId: { $in: propertyIds },
      eventType: 'OWNER_BLOCK',
      isActiveInFeed: true,
    }).populate('propertyId', 'title');

    return res.status(200).json({
      success: true,
      data: { policies, ownerBlocks },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Generate and stream PDF Certificate of Coverage
// @route   GET /api/v1/policies/:id/certificate
const downloadCertificate = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid policy ID' });
    }

    const policy = await Policy.findOne({ _id: req.params.id, hostId: req.user._id })
      .populate('propertyId', 'title address propertyType')
      .populate('hostId', 'fullName email');

    if (!policy) {
      return res.status(404).json({ success: false, message: 'Policy not found' });
    }

    const doc = new PDFDocument({ margin: 50 });

    doc.on('error', (streamError) => {
      console.error('PDF generation stream error:', streamError);
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: 'Failed to generate certificate PDF' });
      } else {
        res.end();
      }
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=${policy.policyNumber}_Certificate.pdf`);
    doc.pipe(res);

    // Header Banner
    doc.rect(0, 0, 612, 95).fill('#059669');
    doc.fillColor('#FFFFFF').fontSize(22).font('Helvetica-Bold').text('STAYSHIELD PROTECTION', 50, 30);
    doc.fontSize(11).font('Helvetica').text('Official Certificate of Short-Term Rental Property Coverage', 50, 60);

    // Policy Status & Number
    doc.fillColor('#0F172A').fontSize(14).font('Helvetica-Bold').text(`Policy Number: ${policy.policyNumber}`, 50, 125);
    doc.fontSize(11).font('Helvetica').fillColor('#059669').text(`Status: ${String(policy.status || '').toUpperCase()}`, 50, 145);

    // Divider
    doc.moveTo(50, 170).lineTo(562, 170).strokeColor('#CBD5E1').stroke();

    // Host & Property Details
    doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('Insured Host & Property Details', 50, 190);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Named Host: ${policy.hostId?.fullName || 'Verified Host'} (${policy.hostId?.email || ''})`, 50, 212);
    doc.text(`Protected Property: ${policy.propertyId?.title || 'Rental Property'}`, 50, 230);
    doc.text(
      `Location: ${policy.propertyId?.address?.streetAddress || ''}, ${policy.propertyId?.address?.city || ''}`,
      50,
      248
    );

    // Coverage Period
    doc.fillColor('#0F172A').fontSize(12).font('Helvetica-Bold').text('Coverage Period & Pricing Breakdown', 50, 285);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Check-In Date: ${new Date(policy.checkInDate).toDateString()} (15:00 Local)`, 50, 307);
    doc.text(`Check-Out Date: ${new Date(policy.checkOutDate).toDateString()} (11:00 Local)`, 50, 325);
    doc.text(`Total Covered Nights: ${policy.totalNights} Nights`, 50, 343);
    doc.text(`Coverage Tier: ${policy.coverageTier}`, 50, 361);
    doc.text(`Maximum Property Damage Limit: Rs. ${Number(policy.coverageLimit || 0).toLocaleString('en-IN')}`, 50, 379);
    doc.text(`Guest Bodily Injury Liability: Rs. ${Number(policy.liabilityLimit || 0).toLocaleString('en-IN')}`, 50, 397);
    doc.text(`Per-Claim Deductible: Rs. ${Number(policy.deductibleAmount || 0).toLocaleString('en-IN')}`, 50, 415);
    doc.font('Helvetica-Bold').fillColor('#0F172A').text(
      `Total Paid Premium: Rs. ${Number(policy.totalPremium || 0).toLocaleString('en-IN')}`,
      50,
      440
    );

    // Footer Attestation
    doc.moveTo(50, 480).lineTo(562, 480).strokeColor('#CBD5E1').stroke();
    doc.fontSize(9).font('Helvetica').fillColor('#64748B').text(
      'This certificate confirms active per-night accidental guest damage protection under StayShield Master Underwriting Terms. Claims must be submitted digitally within 72 hours of guest check-out.',
      50,
      500,
      { width: 512 }
    );

    doc.end();
  } catch (error) {
    if (!res.headersSent) {
      return res.status(500).json({ success: false, message: error.message });
    }
    return res.end();
  }
};

module.exports = {
  getPolicies,
  getPolicyById,
  getCalendarTimeline,
  downloadCertificate,
};
