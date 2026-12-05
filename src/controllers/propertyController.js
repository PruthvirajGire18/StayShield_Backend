const crypto = require('crypto');
const mongoose = require('mongoose');
const Property = require('../models/Property.model');
const { CalendarEvent, Policy } = require('../models/Policy.model');
const { TIER_CONFIG, calculatePolicyPricing } = require('../services/pricingEngine');
const { encryptUrl } = require('../utils/crypto');
const Transaction = require('../models/Transaction.model');
const iCalSyncService = require('../services/iCalSyncService');

const VALID_PROPERTY_TYPES = ['Apartment', 'Villa', 'House', 'Cabin', 'Studio', 'Townhouse'];
const VALID_STATUSES = ['Draft', 'Active_Monitoring', 'Paused', 'Archived'];
const ADDRESS_FIELDS = ['streetAddress', 'city', 'state', 'postalCode', 'country'];

const sanitizeProperty = (propertyDoc) => {
  if (!propertyDoc) return propertyDoc;
  const obj = typeof propertyDoc.toObject === 'function' ? propertyDoc.toObject() : { ...propertyDoc };
  if (Array.isArray(obj.calendarFeeds)) {
    obj.calendarFeeds = obj.calendarFeeds.map(({ icalUrlEncrypted, icalUrlHash, ...rest }) => rest);
  }
  return obj;
};

const validatePropertyInput = (body, { creating = false } = {}) => {
  if (!body || typeof body !== 'object') {
    return 'Request body is required';
  }

  if (creating || body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      return 'Property title is required';
    }
    if (body.title.trim().length > 150) {
      return 'Property title must be 150 characters or fewer';
    }
  }

  if (body.propertyType !== undefined && !VALID_PROPERTY_TYPES.includes(body.propertyType)) {
    return 'Invalid property type';
  }

  if (body.coverageTier !== undefined && !Object.prototype.hasOwnProperty.call(TIER_CONFIG, body.coverageTier)) {
    return 'Invalid coverage tier';
  }

  if (!creating && body.status !== undefined && !VALID_STATUSES.includes(body.status)) {
    return 'Invalid property status';
  }

  if (creating || body.bedrooms !== undefined) {
    const bedrooms = body.bedrooms === '' || body.bedrooms == null ? NaN : Number(body.bedrooms);
    if (!Number.isInteger(bedrooms) || bedrooms < 0 || bedrooms > 30) {
      return 'Bedrooms must be an integer from 0 to 30';
    }
  }

  if (creating || body.bathrooms !== undefined) {
    const bathrooms = body.bathrooms === '' || body.bathrooms == null ? NaN : Number(body.bathrooms);
    if (!Number.isFinite(bathrooms) || bathrooms < 0.5) {
      return 'Bathrooms must be at least 0.5';
    }
  }

  if (creating || body.maxGuests !== undefined) {
    const maxGuests = body.maxGuests === '' || body.maxGuests == null ? NaN : Number(body.maxGuests);
    if (!Number.isInteger(maxGuests) || maxGuests < 1) {
      return 'Maximum guests must be an integer of at least 1';
    }
  }

  if (creating || body.estimatedContentsValue !== undefined) {
    const contentsValue = body.estimatedContentsValue === '' || body.estimatedContentsValue == null
      ? NaN
      : Number(body.estimatedContentsValue);
    if (!Number.isFinite(contentsValue) || contentsValue < 500) {
      return 'Contents value must be at least INR 500';
    }
  }

  if (creating) {
    if (
      !body.address ||
      typeof body.address !== 'object' ||
      ADDRESS_FIELDS.some((field) => typeof body.address[field] !== 'string' || !body.address[field].trim())
    ) {
      return 'Complete property address is required';
    }
  } else if (body.address !== undefined) {
    if (!body.address || typeof body.address !== 'object' || Array.isArray(body.address)) {
      return 'Invalid address format';
    }
    const hasEmptyProvidedField = ADDRESS_FIELDS.some(
      (field) =>
        body.address[field] !== undefined &&
        (typeof body.address[field] !== 'string' || !body.address[field].trim())
    );
    if (hasEmptyProvidedField) {
      return 'Address fields cannot be empty';
    }
  }

  if (body.highValueItems !== undefined) {
    if (!Array.isArray(body.highValueItems)) {
      return 'High-value items must be provided as a list';
    }
    const invalidItem = body.highValueItems.some((item) => {
      const value = item?.estimatedValue === '' || item?.estimatedValue == null
        ? NaN
        : Number(item.estimatedValue);
      return typeof item?.name !== 'string' || !item.name.trim() || !Number.isFinite(value) || value < 1;
    });
    if (invalidItem) {
      return 'Each high-value item needs a name and an estimated value of at least INR 1';
    }
  }

  return null;
};

// @desc    Create a new property
// @route   POST /api/v1/properties
const createProperty = async (req, res) => {
  try {
    const {
      title,
      propertyType,
      bedrooms,
      bathrooms,
      maxGuests,
      hasPoolOrJacuzzi,
      address,
      timezone,
      estimatedContentsValue,
      highValueItems,
      coverageTier,
    } = req.body;

    const validationError = validatePropertyInput(req.body, { creating: true });
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    const selectedTier = coverageTier || 'Standard';
    const tierInfo = TIER_CONFIG[selectedTier];

    const property = await Property.create({
      hostId: req.user._id,
      title: title.trim(),
      propertyType: propertyType || 'Apartment',
      bedrooms: Number(bedrooms),
      bathrooms: Number(bathrooms),
      maxGuests: Number(maxGuests),
      hasPoolOrJacuzzi: Boolean(hasPoolOrJacuzzi),
      address: {
        streetAddress: address.streetAddress.trim(),
        city: address.city.trim(),
        state: address.state.trim(),
        postalCode: address.postalCode.trim(),
        country: address.country.trim().toUpperCase(),
      },
      timezone: typeof timezone === 'string' && timezone.trim() ? timezone.trim() : 'Asia/Kolkata',
      estimatedContentsValue: Number(estimatedContentsValue),
      highValueItems: Array.isArray(highValueItems)
        ? highValueItems.map((item) => ({
            name: item.name.trim(),
            estimatedValue: Number(item.estimatedValue),
          }))
        : [],
      coverageTier: selectedTier,
      baseNightlyRate: tierInfo.baseRate,
      status: 'Draft',
    });

    return res.status(201).json({ success: true, data: sanitizeProperty(property) });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get all properties for logged-in host
// @route   GET /api/v1/properties
const getProperties = async (req, res) => {
  try {
    const properties = await Property.find({
      hostId: req.user._id,
      status: { $ne: 'Archived' },
    })
      .select('-calendarFeeds.icalUrlEncrypted -calendarFeeds.icalUrlHash')
      .sort({ createdAt: -1 });

    return res.status(200).json({ success: true, count: properties.length, data: properties });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get single property by ID
// @route   GET /api/v1/properties/:id
const getPropertyById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid property ID' });
    }

    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id })
      .select('-calendarFeeds.icalUrlEncrypted -calendarFeeds.icalUrlHash');
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }
    return res.status(200).json({ success: true, data: property });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update property details or coverage tier (recalculates Scheduled policies)
// @route   PATCH /api/v1/properties/:id
const updateProperty = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid property ID' });
    }

    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    const validationError = validatePropertyInput(req.body);
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }

    if (
      req.body.status === 'Active_Monitoring' &&
      property.status !== 'Active_Monitoring' &&
      property.calendarFeeds.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Connect a calendar feed before enabling monitoring',
      });
    }

    if (req.body.status === 'Archived' && property.status !== 'Archived') {
      const hasActivePolicy = await Policy.exists({ propertyId: property._id, status: 'Active' });
      if (hasActivePolicy) {
        return res.status(409).json({
          success: false,
          message: 'Cannot archive a property while an Active paid policy is in progress.',
        });
      }
      const scheduledIds = await Policy.find({ propertyId: property._id, status: 'Scheduled' }).distinct('_id');
      const hasPendingCharge = scheduledIds.length > 0 && await Transaction.exists({
        policyId: { $in: scheduledIds },
        type: 'CHARGE',
        status: 'Pending',
      });
      if (hasPendingCharge) {
        return res.status(409).json({
          success: false,
          message: 'Complete or close pending checkout payments before archiving this property.',
        });
      }
    }

    const pricingChanged =
      (req.body.propertyType !== undefined && req.body.propertyType !== property.propertyType) ||
      (req.body.hasPoolOrJacuzzi !== undefined && Boolean(req.body.hasPoolOrJacuzzi) !== property.hasPoolOrJacuzzi) ||
      (req.body.estimatedContentsValue !== undefined &&
        Number(req.body.estimatedContentsValue) !== property.estimatedContentsValue) ||
      (req.body.coverageTier !== undefined && req.body.coverageTier !== property.coverageTier);

    if (pricingChanged) {
      const activePolicy = await Policy.findOne({ propertyId: property._id, status: 'Active' }).select('coverageTier');
      const isRevertingToActiveTier =
        activePolicy &&
        req.body.coverageTier === activePolicy.coverageTier &&
        req.body.propertyType === undefined &&
        req.body.hasPoolOrJacuzzi === undefined &&
        req.body.estimatedContentsValue === undefined;

      if (activePolicy && !isRevertingToActiveTier) {
        return res.status(409).json({
          success: false,
          message: 'Coverage tier and pricing details cannot be changed while an Active paid policy is in progress.',
        });
      }

      const scheduledPolicies = await Policy.find({ propertyId: property._id, status: 'Scheduled' }).select('_id');
      const pendingPayment = await Transaction.exists({
        policyId: { $in: scheduledPolicies.map((policy) => policy._id) },
        type: 'CHARGE',
        status: 'Pending',
      });
      if (pendingPayment) {
        return res.status(409).json({
          success: false,
          message: 'A scheduled policy has an outstanding payment. Complete or close that checkout before changing pricing.',
        });
      }
    }

    const scalarUpdates = [
      'title',
      'propertyType',
      'timezone',
      'coverageTier',
      'status',
    ];
    scalarUpdates.forEach((field) => {
      if (req.body[field] !== undefined) {
        property[field] = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
      }
    });

    if (req.body.bedrooms !== undefined) property.bedrooms = Number(req.body.bedrooms);
    if (req.body.bathrooms !== undefined) property.bathrooms = Number(req.body.bathrooms);
    if (req.body.maxGuests !== undefined) property.maxGuests = Number(req.body.maxGuests);
    if (req.body.hasPoolOrJacuzzi !== undefined) property.hasPoolOrJacuzzi = Boolean(req.body.hasPoolOrJacuzzi);
    if (req.body.estimatedContentsValue !== undefined) {
      property.estimatedContentsValue = Number(req.body.estimatedContentsValue);
    }
    if (req.body.highValueItems !== undefined) {
      property.highValueItems = req.body.highValueItems.map((item) => ({
        name: item.name.trim(),
        estimatedValue: Number(item.estimatedValue),
      }));
    }
    if (req.body.address !== undefined) {
      ADDRESS_FIELDS.forEach((field) => {
        if (req.body.address[field] !== undefined) {
          const val = req.body.address[field].trim();
          property.address[field] = field === 'country' ? val.toUpperCase() : val;
        }
      });
    }

    property.baseNightlyRate = TIER_CONFIG[property.coverageTier].baseRate;

    await property.save();

    if (property.status === 'Archived') {
      await Policy.updateMany(
        { propertyId: property._id, status: { $in: ['Scheduled', 'Payment_Failed'] } },
        { $set: { status: 'Void', voidedAt: new Date() } }
      );
      await CalendarEvent.updateMany(
        { propertyId: property._id, isActiveInFeed: true },
        { $set: { isActiveInFeed: false } }
      );
    } else if (pricingChanged) {
      const scheduledPolicies = await Policy.find({ propertyId: property._id, status: 'Scheduled' });
      for (const policy of scheduledPolicies) {
        const pricing = calculatePolicyPricing(property, policy.totalNights);
        policy.coverageTier = property.coverageTier;
        policy.coverageLimit = pricing.coverageLimit;
        policy.liabilityLimit = pricing.liabilityLimit;
        policy.deductibleAmount = pricing.deductibleAmount;
        policy.baseRateSnapshot = pricing.baseRate;
        policy.multiplierApplied = pricing.multiplier;
        policy.effectiveNightlyRate = pricing.effectiveNightlyRate;
        policy.totalPremium = pricing.totalPremium;
        await policy.save();
      }
    }

    return res.status(200).json({ success: true, data: sanitizeProperty(property) });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Attach .ics calendar feed & run immediate sync
// @route   POST /api/v1/properties/:id/feeds
const addCalendarFeed = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid property ID' });
    }

    const { platform, icalUrl } = req.body || {};
    if (typeof icalUrl !== 'string' || !icalUrl.trim()) {
      return res.status(400).json({ success: false, message: 'iCal (.ics) URL is required' });
    }
    const normalizedUrl = icalUrl.trim();
    let parsedUrl;
    try {
      parsedUrl = new URL(normalizedUrl);
    } catch (error) {
      return res.status(400).json({ success: false, message: 'Enter a valid calendar URL' });
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return res.status(400).json({ success: false, message: 'Calendar URLs must use HTTP or HTTPS' });
    }

    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    const icalUrlHash = crypto.createHash('sha256').update(normalizedUrl).digest('hex');
    const duplicateFeed = property.calendarFeeds.find((f) => f.icalUrlHash === icalUrlHash);
    if (duplicateFeed) {
      return res.status(409).json({ success: false, message: 'This calendar URL is already connected' });
    }

    property.calendarFeeds.push({
      platform: platform || 'Airbnb',
      icalUrlEncrypted: encryptUrl(normalizedUrl),
      icalUrlHash,
      syncStatus: 'Healthy',
    });
    const feedId = property.calendarFeeds[property.calendarFeeds.length - 1]._id;

    property.status = 'Active_Monitoring';
    await property.save();

    // Execute immediate sync
    await iCalSyncService.syncProperty(property._id);

    const updatedProperty = await Property.findById(property._id)
      .select('-calendarFeeds.icalUrlEncrypted -calendarFeeds.icalUrlHash');
    const syncedFeed = updatedProperty.calendarFeeds.id(feedId);
    const policiesScheduled = await Policy.countDocuments({ propertyId: property._id, status: 'Scheduled' });
    const ownerBlocksIgnored = await CalendarEvent.countDocuments({
      propertyId: property._id,
      eventType: 'OWNER_BLOCK',
      isActiveInFeed: true,
    });

    return res.status(201).json({
      success: true,
      message: syncedFeed?.syncStatus === 'Healthy'
        ? 'Calendar feed connected and synced successfully'
        : 'Calendar feed connected, but the latest sync failed',
      data: {
        property: updatedProperty,
        syncSummary: {
          policiesScheduled,
          ownerBlocksIgnored,
          syncStatus: syncedFeed?.syncStatus || 'Failing',
          syncError: syncedFeed?.lastErrorMessage,
        },
      },
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Trigger manual iCal sync for a property
// @route   POST /api/v1/properties/:id/sync-now
const syncPropertyNow = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid property ID' });
    }

    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    if (property.calendarFeeds.length === 0) {
      return res.status(400).json({ success: false, message: 'Connect a calendar feed before enabling monitoring' });
    }

    await iCalSyncService.syncProperty(property._id);
    const updatedProperty = await Property.findById(property._id)
      .select('-calendarFeeds.icalUrlEncrypted -calendarFeeds.icalUrlHash');

    return res.status(200).json({
      success: true,
      message: 'Calendar synced successfully',
      data: updatedProperty,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete a connected calendar feed
// @route   DELETE /api/v1/properties/:id/feeds/:feedId
const removeCalendarFeed = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id) || !mongoose.Types.ObjectId.isValid(req.params.feedId)) {
      return res.status(400).json({ success: false, message: 'Invalid property or feed ID' });
    }

    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    const existingFeed = property.calendarFeeds.id(req.params.feedId);
    if (!existingFeed) {
      return res.status(404).json({ success: false, message: 'Calendar feed not found' });
    }

    property.calendarFeeds = property.calendarFeeds.filter(
      (feed) => feed._id.toString() !== req.params.feedId
    );

    if (property.calendarFeeds.length === 0) {
      property.status = 'Draft';
    }

    await property.save();
    await CalendarEvent.updateMany(
      { propertyId: property._id, feedId: req.params.feedId },
      { $set: { isActiveInFeed: false } }
    );

    return res.status(200).json({
      success: true,
      message: 'Calendar feed removed',
      data: sanitizeProperty(property),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  createProperty,
  getProperties,
  getPropertyById,
  updateProperty,
  addCalendarFeed,
  syncPropertyNow,
  removeCalendarFeed,
};
