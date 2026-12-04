const crypto = require('crypto');
const Razorpay = require('razorpay');
const { Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');

const getRazorpayClient = () => {
  const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
  if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
    throw new Error('Razorpay credentials are not configured');
  }

  return new Razorpay({ key_id: RAZORPAY_KEY_ID, key_secret: RAZORPAY_KEY_SECRET });
};

const createOrder = async (req, res) => {
  try {
    const policy = await Policy.findOne({ _id: req.params.policyId, hostId: req.user._id });
    if (!policy) {
      return res.status(404).json({ success: false, message: 'Policy not found' });
    }
    if (policy.status !== 'Scheduled') {
      return res.status(400).json({ success: false, message: 'Only scheduled policies can be paid' });
    }

    const existingPayment = await Transaction.exists({
      policyId: policy._id,
      type: 'CHARGE',
      status: 'Success',
    });
    if (existingPayment) {
      return res.status(409).json({ success: false, message: 'This policy has already been paid' });
    }

    const pendingTransaction = await Transaction.findOne({
      policyId: policy._id,
      type: 'CHARGE',
      status: 'Pending',
    }).sort({ createdAt: -1 });
    if (pendingTransaction) {
      if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
        throw new Error('Razorpay credentials are not configured');
      }
      return res.status(200).json({
        success: true,
        data: {
          orderId: pendingTransaction.razorpayOrderId,
          amount: Math.round(pendingTransaction.amount * 100),
          currency: 'INR',
          policyNumber: policy.policyNumber,
          keyId: process.env.RAZORPAY_KEY_ID,
        },
      });
    }

    const amount = Math.round(policy.totalPremium * 100);
    if (!Number.isSafeInteger(amount) || amount < 100) {
      return res.status(400).json({ success: false, message: 'Policy premium is not a valid INR payment amount' });
    }

    const razorpay = getRazorpayClient();
    const order = await razorpay.orders.create({
      amount,
      currency: 'INR',
      receipt: policy.policyNumber,
      notes: { policyId: String(policy._id), hostId: String(req.user._id) },
    });

    await Transaction.create({
      hostId: req.user._id,
      policyId: policy._id,
      type: 'CHARGE',
      amount: policy.totalPremium,
      currency: 'INR',
      status: 'Pending',
      razorpayOrderId: order.id,
      description: `Premium payment for policy ${policy.policyNumber}`,
    });

    return res.status(201).json({
      success: true,
      data: {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        policyNumber: policy.policyNumber,
        keyId: process.env.RAZORPAY_KEY_ID,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const verifyPayment = async (req, res) => {
  try {
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;
    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({ success: false, message: 'Razorpay payment verification details are required' });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!secret) {
      return res.status(500).json({ success: false, message: 'Razorpay credentials are not configured' });
    }

    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const expectedBuffer = Buffer.from(expectedSignature, 'hex');
    const suppliedBuffer = Buffer.from(signature, 'hex');
    if (
      suppliedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(expectedBuffer, suppliedBuffer)
    ) {
      return res.status(400).json({ success: false, message: 'Invalid Razorpay payment signature' });
    }

    const transaction = await Transaction.findOne({
      hostId: req.user._id,
      type: 'CHARGE',
      razorpayOrderId: orderId,
    });
    if (!transaction) {
      return res.status(404).json({ success: false, message: 'Payment order not found' });
    }

    if (transaction.status === 'Success' && transaction.razorpayPaymentId !== paymentId) {
      return res.status(409).json({ success: false, message: 'This order is already associated with another payment' });
    }
    if (transaction.status === 'Failed') {
      return res.status(409).json({ success: false, message: 'This payment order has already failed' });
    }

    const policy = await Policy.findOne({ _id: transaction.policyId, hostId: req.user._id });
    if (!policy) {
      return res.status(404).json({ success: false, message: 'Policy not found' });
    }

    const razorpay = getRazorpayClient();
    const expectedAmount = Math.round(transaction.amount * 100);
    let payment = await razorpay.payments.fetch(paymentId);
    if (payment.order_id !== orderId || payment.currency !== 'INR') {
      return res.status(400).json({ success: false, message: 'Razorpay payment does not match this order' });
    }
    if (payment.amount !== expectedAmount) {
      return res.status(400).json({ success: false, message: 'Razorpay payment amount does not match the policy premium' });
    }
    if (payment.status === 'authorized') {
      payment = await razorpay.payments.capture(paymentId, expectedAmount, 'INR');
    }
    if (payment.status !== 'captured') {
      return res.status(409).json({ success: false, message: 'Razorpay payment could not be captured' });
    }

    if (transaction.status === 'Pending') {
      if (policy.status !== 'Scheduled') {
        return res.status(409).json({ success: false, message: 'This policy is no longer available for activation' });
      }
      transaction.status = 'Success';
      transaction.razorpayPaymentId = paymentId;
      transaction.razorpaySignature = signature;
      await transaction.save();
    }

    if (policy.status === 'Scheduled') {
      policy.status = 'Active';
      policy.activatedAt = new Date();
      await policy.save();
    }

    return res.status(200).json({
      success: true,
      message: 'Payment verified and policy activated',
      data: { transaction, policy },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const getTransactions = async (req, res) => {
  try {
    const transactions = await Transaction.find({ hostId: req.user._id })
      .populate('policyId', 'policyNumber')
      .sort({ createdAt: -1 });
    return res.status(200).json({
      success: true,
      count: transactions.length,
      gatewayStatus: process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET
        ? 'Configured'
        : 'Unavailable',
      data: transactions,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = { createOrder, verifyPayment, getTransactions };
