const crypto = require('crypto');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const { Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');
const User = require('../models/User.model');
const { encryptText } = require('../utils/crypto');

const UPI_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

const formatMaskedPayoutMethod = (payoutMethod) => {
  if (!payoutMethod || !payoutMethod.methodType) {
    return { configured: false };
  }
  return {
    configured: true,
    methodType: payoutMethod.methodType,
    upiId: payoutMethod.upiId || '',
    accountHolderName: payoutMethod.accountHolderName || '',
    bankName: payoutMethod.bankName || '',
    accountNumberLast4: payoutMethod.accountNumberLast4 || '',
    ifscCode: payoutMethod.ifscCode || '',
    updatedAt: payoutMethod.updatedAt || null,
  };
};

const getRazorpayClient = () => {
  const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
  if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
    throw new Error('Razorpay credentials are not configured');
  }

  return new Razorpay({ key_id: RAZORPAY_KEY_ID, key_secret: RAZORPAY_KEY_SECRET });
};

const createOrder = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.policyId)) {
      return res.status(400).json({ success: false, message: 'Invalid policy ID' });
    }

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

    const amount = Math.round(policy.totalPremium * 100);
    if (!Number.isSafeInteger(amount) || amount < 100) {
      return res.status(400).json({ success: false, message: 'Policy premium is not a valid INR payment amount' });
    }

    const razorpay = getRazorpayClient();

    const pendingTransaction = await Transaction.findOne({
      policyId: policy._id,
      type: 'CHARGE',
      status: 'Pending',
    }).sort({ createdAt: -1 });
    if (pendingTransaction) {
      if (Math.round(pendingTransaction.amount * 100) === amount) {
        return res.status(200).json({
          success: true,
          data: {
            orderId: pendingTransaction.razorpayOrderId,
            amount,
            currency: 'INR',
            policyNumber: policy.policyNumber,
            keyId: process.env.RAZORPAY_KEY_ID,
          },
        });
      }
      pendingTransaction.status = 'Failed';
      await pendingTransaction.save();
    }

    const order = await razorpay.orders.create({
      amount,
      currency: 'INR',
      receipt: policy.policyNumber,
      notes: { policyId: String(policy._id), hostId: String(req.user._id) },
    });

    try {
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
    } catch (createErr) {
      if (createErr.code === 11000) {
        const concurrentPending = await Transaction.findOne({
          policyId: policy._id,
          type: 'CHARGE',
          status: 'Pending',
        }).sort({ createdAt: -1 });
        if (concurrentPending) {
          return res.status(200).json({
            success: true,
            data: {
              orderId: concurrentPending.razorpayOrderId,
              amount: Math.round(concurrentPending.amount * 100),
              currency: 'INR',
              policyNumber: policy.policyNumber,
              keyId: process.env.RAZORPAY_KEY_ID,
            },
          });
        }
      }
      throw createErr;
    }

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
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (
      typeof orderId !== 'string' || !orderId.trim() ||
      typeof paymentId !== 'string' || !paymentId.trim() ||
      typeof signature !== 'string' || !signature.trim()
    ) {
      return res.status(400).json({ success: false, message: 'Razorpay payment verification details are required' });
    }

    if (!/^[0-9a-f]+$/i.test(signature) || signature.length % 2 !== 0) {
      return res.status(400).json({ success: false, message: 'Invalid Razorpay payment signature' });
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
      .populate('claimId', 'claimNumber payoutReferenceId')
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

// @desc    Get logged-in host's payout method (masked)
// @route   GET /api/v1/billing/payout-method
const getPayoutMethod = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('payoutMethod');
    return res.status(200).json({
      success: true,
      data: formatMaskedPayoutMethod(user?.payoutMethod),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Save or update logged-in host's payout method (UPI or Bank)
// @route   PUT /api/v1/billing/payout-method
const updatePayoutMethod = async (req, res) => {
  try {
    const {
      methodType,
      upiId,
      accountHolderName,
      bankName,
      accountNumber,
      ifscCode,
    } = req.body || {};

    if (!['UPI', 'Bank'].includes(methodType)) {
      return res.status(400).json({ success: false, message: 'Select either UPI or Bank as payout method' });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (methodType === 'UPI') {
      const normalizedUpi = typeof upiId === 'string' ? upiId.trim() : '';
      if (!UPI_REGEX.test(normalizedUpi)) {
        return res.status(400).json({ success: false, message: 'Enter a valid UPI ID (e.g. name@okaxis)' });
      }
      user.payoutMethod = {
        methodType: 'UPI',
        upiId: normalizedUpi,
        accountHolderName: typeof accountHolderName === 'string' && accountHolderName.trim()
          ? accountHolderName.trim()
          : user.fullName,
        updatedAt: new Date(),
      };
    } else {
      const holder = typeof accountHolderName === 'string' ? accountHolderName.trim() : '';
      const bank = typeof bankName === 'string' ? bankName.trim() : '';
      const rawAccount = typeof accountNumber === 'string' || typeof accountNumber === 'number'
        ? String(accountNumber).replace(/[\s-]/g, '')
        : '';
      const normalizedIfsc = typeof ifscCode === 'string' ? ifscCode.trim().toUpperCase() : '';

      if (holder.length < 2) {
        return res.status(400).json({ success: false, message: 'Account holder name is required' });
      }
      if (!/^\d{6,20}$/.test(rawAccount)) {
        return res.status(400).json({ success: false, message: 'Enter a valid bank account number (6-20 digits)' });
      }
      if (!IFSC_REGEX.test(normalizedIfsc)) {
        return res.status(400).json({ success: false, message: 'Enter a valid 11-character IFSC code (e.g. HDFC0001234)' });
      }

      user.payoutMethod = {
        methodType: 'Bank',
        accountHolderName: holder,
        bankName: bank || undefined,
        accountNumberEncrypted: encryptText(rawAccount),
        accountNumberLast4: rawAccount.slice(-4),
        ifscCode: normalizedIfsc,
        updatedAt: new Date(),
      };
    }

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Payout method saved successfully',
      data: formatMaskedPayoutMethod(user.payoutMethod),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  createOrder,
  verifyPayment,
  getTransactions,
  getPayoutMethod,
  updatePayoutMethod,
};
