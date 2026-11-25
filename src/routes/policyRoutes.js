const express = require('express');
const {
  getPolicies,
  getPolicyById,
  getCalendarTimeline,
  activatePolicy,
  downloadCertificate,
} = require('../controllers/policyController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/', getPolicies);
router.get('/timeline', getCalendarTimeline);
router.get('/:id', getPolicyById);
router.post('/:id/activate', activatePolicy);
router.get('/:id/certificate', downloadCertificate);

module.exports = router;