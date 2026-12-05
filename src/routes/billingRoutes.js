const express = require('express');
const {
  createOrder,
  verifyPayment,
  getTransactions,
  getPayoutMethod,
  updatePayoutMethod,
} = require('../controllers/billingController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);
router.post('/create-order/:policyId', createOrder);
router.post('/verify-payment', verifyPayment);
router.get('/transactions', getTransactions);
router.route('/payout-method').get(getPayoutMethod).put(updatePayoutMethod);

module.exports = router;
