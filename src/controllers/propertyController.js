const crypto = require('crypto');
const Property = require('../models/Property.model');
const { CalendarEvent, Policy } = require('../models/Policy.model');
const { TIER_CONFIG, calculatePolicyPricing } = require('../services/pricingEngine');
const { encryptUrl } = require('../utils/crypto');
const Transaction = require('../models/Transaction.model');
const iCalSyncService = require('../services/iCalSyncService');

const validatePropertyInput = (body, { creating = false } = {}) => {
  if (creating) {
    const bedrooms = body.bedrooms === '' || body.bedrooms == null ? NaN : Number(body.bedrooms);
    const bathrooms = body.bathrooms === '' || body.bathrooms == null ? NaN : Number(body.bathrooms);
    const maxGuests = body.maxGuests === '' || body.maxGuests == null ? NaN : Number(body.maxGuests);
    const contentsValue = body.estimatedContentsValue === '' || body.estimatedContentsValue == null
      ? NaN
      : Number(body.estimatedContentsValue);

    if (!Number.isInteger(bedrooms) || bedrooms < 0 || bedrooms > 30) {
      return 'Bedrooms must be an integer from 0 to 30';
    }
    if (!Number.isFinite(bathrooms) || bathrooms < 0.5) {
      return 'Bathrooms must be at least 0.5';
    }
    if (!Number.isInteger(maxGuests) || maxGuests < 1) {
      return 'Maximum guests must be an integer of at least 1';
    }
    if (!Number.isFinite(contentsValue) || contentsValue < 500) {
      return 'Contents value must be at least INR 500';
    }

    const addressFields = ['streetAddress', 'city', 'state', 'postalCode', 'country'];
    if (
      !body.address ||
      addressFields.some((field) => typeof body.address[field] !== 'string' || !body.address[field].trim())
    ) {
      return 'Complete property address is required';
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
    const tierInfo = TIER_CONFIG[selectedTier] || TIER_CONFIG.Standard;

    const property = await Property.create({
      hostId: req.user._id,
      title,
      propertyType,
      bedrooms,
      bathrooms,
      maxGuests,
      hasPoolOrJacuzzi,
      address,
      timezone: timezone || 'Asia/Kolkata',
      estimatedContentsValue,
      highValueItems,
      coverageTier: selectedTier,
      baseNightlyRate: tierInfo.baseRate,
      status: 'Draft',
    });

    return res.status(201).json({ success: true, data: property });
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
    }).sort({ createdAt: -1 });

    return res.status(200).json({ success: true, count: properties.length, data: properties });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get single property by ID
// @route   GET /api/v1/properties/:id
const getPropertyById = async (req, res) => {
  try {
    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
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

    const allowedUpdates = [
      'title',
      'propertyType',
      'bedrooms',
      'bathrooms',
      'maxGuests',
      'hasPoolOrJacuzzi',
      'address',
      'timezone',
      'estimatedContentsValue',
      'highValueItems',
      'coverageTier',
      'status',
    ];

    const pricingFields = ['propertyType', 'hasPoolOrJacuzzi', 'estimatedContentsValue', 'coverageTier'];
    const pricingChanged = pricingFields.some(
      (field) => req.body[field] !== undefined && req.body[field] !== property[field]
    );
    if (pricingChanged) {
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

    allowedUpdates.forEach((field) => {
      if (req.body[field] !== undefined) {
        property[field] = req.body[field];
      }
    });

    property.baseNightlyRate = TIER_CONFIG[property.coverageTier].baseRate;

    await property.save();

    // Recalculate pricing for future unbilled 'Scheduled' policies if tier/property type changed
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

    return res.status(200).json({ success: true, data: property });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Attach .ics calendar feed & run immediate sync
// @route   POST /api/v1/properties/:id/feeds
const addCalendarFeed = async (req, res) => {
  try {
    const { platform, icalUrl } = req.body;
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

    const updatedProperty = await Property.findById(property._id);
    const syncedFeed = updatedProperty.calendarFeeds.id(feedId);
    const policiesScheduled = await Policy.countDocuments({ propertyId: property._id, status: 'Scheduled' });
    const ownerBlocksIgnored = await CalendarEvent.countDocuments({
      propertyId: property._id,
      eventType: 'OWNER_BLOCK',
    });

    return res.status(201).json({
      success: true,
      message: syncedFeed.syncStatus === 'Healthy'
        ? 'Calendar feed connected and synced successfully'
        : 'Calendar feed connected, but the latest sync failed',
      data: {
        property: updatedProperty,
        syncSummary: {
          policiesScheduled,
          ownerBlocksIgnored,
          syncStatus: syncedFeed.syncStatus,
          syncError: syncedFeed.lastErrorMessage,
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
    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    if (property.calendarFeeds.length === 0) {
      return res.status(400).json({ success: false, message: 'Connect a calendar feed before enabling monitoring' });
    }

    await iCalSyncService.syncProperty(property._id);
    const updatedProperty = await Property.findById(property._id);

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
    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    property.calendarFeeds = property.calendarFeeds.filter(
      (feed) => feed._id.toString() !== req.params.feedId
    );

    if (property.calendarFeeds.length === 0) {
      property.status = 'Draft';
    }

    await property.save();
    return res.status(200).json({ success: true, message: 'Calendar feed removed', data: property });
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
