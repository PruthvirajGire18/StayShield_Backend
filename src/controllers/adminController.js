const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');
const { logAdminAction } = require('../utils/auditLogger');
const User = require('../models/User.model');
const Property = require('../models/Property.model');
const { Policy } = require('../models/Policy.model');
const Claim = require('../models/Claim.model');
const iCalSyncService = require('../services/iCalSyncService');

// @desc    Get platform-wide KPI stats & all users (Super Admin)
// @route   GET /api/v1/admin/overview
const getAdminOverview = async (req, res) => {
  try {
    const [users, propertiesCount, policies, claims] = await Promise.all([
      User.find().select('-passwordHash').sort({ createdAt: -1 }),
      Property.countDocuments(),
      Policy.find({ status: { $ne: 'Void' } }),
      Claim.find(),
    ]);

    const totalPremiumVolume = policies.reduce((sum, p) => sum + (p.totalPremium || 0), 0);
    const totalApprovedPayouts = claims.reduce((sum, c) => sum + (c.approvedPayoutAmount || 0), 0);

    return res.status(200).json({
      success: true,
      data: {
        stats: {
          totalUsers: users.length,
          totalProperties: propertiesCount,
          activePolicies: policies.filter((p) => p.status === 'Active').length,
          totalPolicies: policies.length,
          totalPremiumVolume: Number(totalPremiumVolume.toFixed(2)),
          totalApprovedPayouts: Number(totalApprovedPayouts.toFixed(2)),
          pendingClaims: claims.filter((c) => ['Submitted', 'Under_Review'].includes(c.status)).length,
        },
        users,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update a user's role (host / adjuster / super_admin)
// @route   PATCH /api/v1/admin/users/:id/role
const updateUserRole = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid user ID' });
    }

    const { role } = req.body || {};
    if (!['host', 'adjuster', 'super_admin'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role' });
    }

    if (req.params.id === req.user._id.toString() && role !== 'super_admin') {
      return res.status(400).json({ success: false, message: 'Cannot downgrade your own super_admin role' });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { role },
      { new: true }
    ).select('-passwordHash');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await logAdminAction({
      actor: req.user,
      action: 'USER_ROLE_UPDATED',
      targetType: 'User',
      targetId: user._id,
      targetLabel: user.email,
      details: `Changed role of ${user.fullName} to ${role}`,
      metadata: { role },
    });

    return res.status(200).json({
      success: true,
      message: `${user.fullName} is now ${role}`,
      data: user,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all properties with host details
// @route   GET /api/v1/admin/properties
const getAllProperties = async (req, res) => {
  try {
    const properties = await Property.find()
      .populate('hostId', 'fullName email')
      .select('-calendarFeeds.icalUrlEncrypted -calendarFeeds.icalUrlHash')
      .sort({ createdAt: -1 });

    return res.status(200).json({ success: true, data: properties });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update property status or trigger manual iCal sync
// @route   PATCH /api/v1/admin/properties/:id
const manageProperty = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid property ID' });
    }

    const { status, triggerSync } = req.body || {};
    const validStatuses = ['Draft', 'Active_Monitoring', 'Paused', 'Archived'];

    if (!status && !triggerSync) {
      return res.status(400).json({ success: false, message: 'Provide a status update or triggerSync action' });
    }

    const property = await Property.findById(req.params.id);
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    if (status) {
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid property status' });
      }
      if (status === 'Active_Monitoring' && property.calendarFeeds.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Connect a calendar feed before enabling monitoring',
        });
      }
      property.status = status;
      await property.save();
    }

    if (triggerSync) {
      if (property.status === 'Archived') {
        return res.status(400).json({ success: false, message: 'Cannot sync an archived property' });
      }
      if (property.calendarFeeds.length === 0) {
        return res.status(400).json({ success: false, message: 'Connect a calendar feed before triggering sync' });
      }
      await iCalSyncService.syncProperty(property._id);
    }

    if (status) {
      await logAdminAction({
        actor: req.user,
        action: 'PROPERTY_STATUS_UPDATED',
        targetType: 'Property',
        targetId: property._id,
        targetLabel: property.title,
        details: `Property status changed to ${status}`,
        metadata: { status },
      });
    }

    if (triggerSync) {
      await logAdminAction({
        actor: req.user,
        action: 'PROPERTY_ICAL_SYNCED',
        targetType: 'Property',
        targetId: property._id,
        targetLabel: property.title,
        details: 'Manual iCal sync triggered',
        metadata: { status: property.status },
      });
    }

    const updated = await Property.findById(property._id)
      .populate('hostId', 'fullName email')
      .select('-calendarFeeds.icalUrlEncrypted -calendarFeeds.icalUrlHash');

    return res.status(200).json({
      success: true,
      message: triggerSync ? 'iCal sync triggered' : `Property status updated to ${status}`,
      data: updated,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all policies across platform
// @route   GET /api/v1/admin/policies
const getAllPolicies = async (req, res) => {
  try {
    const policies = await Policy.find()
      .populate('propertyId', 'title propertyType')
      .populate('hostId', 'fullName email')
      .sort({ createdAt: -1 });

    return res.status(200).json({ success: true, data: policies });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get the latest admin audit log entries
// @route   GET /api/v1/admin/audit-logs
const getAuditLogs = async (req, res) => {
  try {
    const entries = await AuditLog.find()
      .sort({ createdAt: -1 })
      .limit(100)
      .populate('actorId', 'fullName email role');
    const auditLogs = entries.map((entry) => {
      const log = entry.toObject();
      if (log.actorId) log.actorId.name = log.actorId.fullName;
      return log;
    });

    return res.status(200).json({ success: true, count: auditLogs.length, data: auditLogs });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getAdminOverview,
  getAuditLogs,
  updateUserRole,
  getAllProperties,
  manageProperty,
  getAllPolicies,
};
