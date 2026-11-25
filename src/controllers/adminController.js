const User = require('../models/User.model');
const Property = require('../models/Property.model');
const { Policy } = require('../models/Policy.model');
const Claim = require('../models/Claim.model');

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
    const { role } = req.body;
    if (!['host', 'adjuster', 'super_admin'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role' });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { role },
      { new: true }
    ).select('-passwordHash');

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    return res.status(200).json({
      success: true,
      message: `${user.fullName} is now ${role}`,
      data: user,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { getAdminOverview, updateUserRole };