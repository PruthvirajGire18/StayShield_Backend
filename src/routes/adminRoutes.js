const express = require('express');
const {
  getAdminOverview,
  updateUserRole,
  getAllProperties,
  manageProperty,
  getAllPolicies,
} = require('../controllers/adminController');
const { protect, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(protect, authorizeRoles('super_admin'));

router.get('/overview', getAdminOverview);
router.patch('/users/:id/role', updateUserRole);
router.get('/properties', getAllProperties);
router.patch('/properties/:id', manageProperty);
router.get('/policies', getAllPolicies);

module.exports = router;