const express = require('express');
const {
  createClaim,
  getHostClaims,
  getAllClaimsAdmin,
  adjudicateClaim,
} = require('../controllers/claimController');
const { protect, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

// Host Endpoints
router.route('/').post(createClaim).get(getHostClaims);

// Admin / Adjuster Endpoints
router.get('/admin/all', authorizeRoles('adjuster', 'super_admin'), getAllClaimsAdmin);
router.patch('/admin/:id/adjudicate', authorizeRoles('adjuster', 'super_admin'), adjudicateClaim);

module.exports = router;