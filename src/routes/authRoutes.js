const express = require('express');
const {
  registerUser,
  loginUser,
  getMe,
  updateProfile,
  changePassword,
} = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/rateLimitMiddleware');

const router = express.Router();

const authRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many authentication attempts. Please try again in 15 minutes.',
});

router.post('/register', authRateLimit, registerUser);
router.post('/login', authRateLimit, loginUser);
router.route('/me').get(protect, getMe).patch(protect, updateProfile);
router.patch('/change-password', protect, changePassword);

module.exports = router;
