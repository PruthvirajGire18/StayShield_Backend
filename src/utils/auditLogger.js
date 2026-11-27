const AuditLog = require('../models/AuditLog');

const logAdminAction = async ({
  actor,
  action,
  targetType,
  targetId,
  targetLabel,
  details,
  metadata = {},
}) => {
  try {
    if (!actor?._id) return;
    await AuditLog.create({
      actorId: actor._id,
      actorRole: actor.role,
      action,
      targetType,
      targetId,
      targetLabel,
      details,
      metadata,
    });
  } catch (err) {
    console.error('AuditLog write error:', err.message);
  }
};

module.exports = { logAdminAction };