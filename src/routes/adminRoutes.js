const express = require('express');
const { getAdminOverview, updateUserRole } = require('../controllers/adminController');
const { protect, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(protect, authorizeRoles('super_admin'));

router.get('/overview', getAdminOverview);
router.patch('/users/:id/role', updateUserRole);

module.exports = router;