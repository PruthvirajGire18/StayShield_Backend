const express = require('express');
const {
  getPolicies,
  getPolicyById,
  getCalendarTimeline,
  downloadCertificate,
} = require('../controllers/policyController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/', getPolicies);
router.get('/timeline', getCalendarTimeline);
router.get('/:id', getPolicyById);
router.get('/:id/certificate', downloadCertificate);

module.exports = router;