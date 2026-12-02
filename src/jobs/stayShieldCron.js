const cron = require('node-cron');
const Property = require('../models/Property.model');
const { Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');
const iCalSyncService = require('../services/iCalSyncService');

const runPolicyLifecycleTransitions = async () => {
  const now = new Date();

  // 1. Scheduled -> Active (checkInDate aa gayi hai, checkOutDate abhi baki hai)
  const paidPolicyIds = await Transaction.distinct('policyId', { type: 'CHARGE', status: 'Success' });
  const activated = await Policy.updateMany(
    {
      status: 'Scheduled',
      _id: { $in: paidPolicyIds },
      checkInDate: { $lte: now },
      checkOutDate: { $gt: now },
    },
    { $set: { status: 'Active' } }
  );

  // 2. Active -> Completed (checkOutDate guzar chuki hai)
  const completed = await Policy.updateMany(
    {
      status: 'Active',
      checkOutDate: { $lte: now },
    },
    { $set: { status: 'Completed' } }
  );

  console.log(
    `[CRON] Policy Transitions -> Activated: ${activated.modifiedCount}, Completed: ${completed.modifiedCount}`
  );
};

const runAutoIcalSync = async () => {
  const activeProperties = await Property.find({ status: 'Active_Monitoring' });
  let syncedCount = 0;

  for (const property of activeProperties) {
    try {
      // The sync service decrypts and parses each encrypted calendar feed, then
      // updates its health fields and reconciles reservations into policies.
      await iCalSyncService.syncProperty(property._id);
      syncedCount++;
    } catch (err) {
      console.error(`[CRON] iCal sync failed for ${property.title}:`, err.message);
    }
  }

  console.log(`[CRON] Auto iCal Sync -> ${syncedCount}/${activeProperties.length} properties processed`);
};

const startStayShieldCron = () => {
  cron.schedule('0 * * * *', async () => {
    console.log('[CRON] Running hourly StayShield automation...');
    try {
      await runAutoIcalSync();
    } catch (error) {
      console.error('[CRON] Auto iCal sync error:', error);
    }

    try {
      await runPolicyLifecycleTransitions();
    } catch (error) {
      console.error('[CRON] Policy lifecycle error:', error);
    }
  });

  console.log('StayShield Hourly Cron Job scheduled.');
};

module.exports = {
  startStayShieldCron,
  runPolicyLifecycleTransitions,
  runAutoIcalSync,
};
