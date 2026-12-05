const cron = require('node-cron');
const Property = require('../models/Property.model');
const { Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');
const iCalSyncService = require('../services/iCalSyncService');

let isCronRunning = false;

const runPolicyLifecycleTransitions = async () => {
  const now = new Date();
  const paidPolicyIds = await Transaction.distinct('policyId', { type: 'CHARGE', status: 'Success' });

  // 1. Paid Scheduled -> Active (stay is currently in progress)
  const activated = await Policy.updateMany(
    {
      status: 'Scheduled',
      _id: { $in: paidPolicyIds },
      checkInDate: { $lte: now },
      checkOutDate: { $gt: now },
    },
    { $set: { status: 'Active', activatedAt: now } }
  );

  // 2. Paid Scheduled -> Completed (stay ended before cron transitioned it to Active)
  const completedFromScheduled = await Policy.updateMany(
    {
      status: 'Scheduled',
      _id: { $in: paidPolicyIds },
      checkOutDate: { $lte: now },
    },
    { $set: { status: 'Completed', activatedAt: now } }
  );

  // 3. Unpaid Scheduled -> Lapsed_Unpaid (checkout passed without successful charge)
  const lapsed = await Policy.updateMany(
    {
      status: 'Scheduled',
      _id: { $nin: paidPolicyIds },
      checkOutDate: { $lte: now },
    },
    { $set: { status: 'Lapsed_Unpaid' } }
  );

  // 4. Active -> Completed (checkOutDate guzar chuki hai)
  const completed = await Policy.updateMany(
    {
      status: 'Active',
      checkOutDate: { $lte: now },
    },
    { $set: { status: 'Completed' } }
  );

  console.log(
    `[CRON] Policy Transitions -> Activated: ${activated.modifiedCount}, Completed: ${
      completed.modifiedCount + completedFromScheduled.modifiedCount
    }, Lapsed: ${lapsed.modifiedCount}`
  );
};

const runAutoIcalSync = async () => {
  const activeProperties = await Property.find({ status: 'Active_Monitoring' });
  let syncedCount = 0;

  for (const property of activeProperties) {
    try {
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
    if (isCronRunning) {
      console.log('[CRON] Previous StayShield run still in progress, skipping tick.');
      return;
    }

    isCronRunning = true;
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
    } finally {
      isCronRunning = false;
    }
  });

  console.log('StayShield Hourly Cron Job scheduled.');
};

module.exports = {
  startStayShieldCron,
  runPolicyLifecycleTransitions,
  runAutoIcalSync,
};
