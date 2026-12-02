const express = require('express');
const { createOrder, verifyPayment, getTransactions } = require('../controllers/billingController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);
router.post('/create-order/:policyId', createOrder);
router.post('/verify-payment', verifyPayment);
router.get('/transactions', getTransactions);

module.exports = router;
