const crypto = require('crypto');
const Property = require('../models/Property.model');
const { CalendarEvent, Policy } = require('../models/Policy.model');
const { TIER_CONFIG, calculatePolicyPricing } = require('../services/pricingEngine');
const iCalSyncService = require('../services/iCalSyncService');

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
      coverageTier,
    } = req.body;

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
      'coverageTier',
      'status',
    ];

    allowedUpdates.forEach((field) => {
      if (req.body[field] !== undefined) {
        property[field] = req.body[field];
      }
    });

    if (req.body.coverageTier && TIER_CONFIG[req.body.coverageTier]) {
      property.baseNightlyRate = TIER_CONFIG[req.body.coverageTier].baseRate;
    }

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
    if (!icalUrl) {
      return res.status(400).json({ success: false, message: 'iCal (.ics) URL is required' });
    }

    const property = await Property.findOne({ _id: req.params.id, hostId: req.user._id });
    if (!property) {
      return res.status(404).json({ success: false, message: 'Property not found' });
    }

    const icalUrlHash = crypto.createHash('sha256').update(icalUrl.trim()).digest('hex');
    const duplicateFeed = property.calendarFeeds.find((f) => f.icalUrlHash === icalUrlHash);
    if (duplicateFeed) {
      return res.status(409).json({ success: false, message: 'This calendar URL is already connected' });
    }

    property.calendarFeeds.push({
      platform: platform || 'Airbnb',
      icalUrlEncrypted: icalUrl.trim(),
      icalUrlHash,
      syncStatus: 'Healthy',
    });

    property.status = 'Active_Monitoring';
    await property.save();

    // Execute immediate sync
    await iCalSyncService.syncProperty(property._id);

    const updatedProperty = await Property.findById(property._id);
    const policiesScheduled = await Policy.countDocuments({ propertyId: property._id, status: 'Scheduled' });
    const ownerBlocksIgnored = await CalendarEvent.countDocuments({
      propertyId: property._id,
      eventType: 'OWNER_BLOCK',
    });

    return res.status(201).json({
      success: true,
      message: 'Calendar feed connected and synced successfully',
      data: {
        property: updatedProperty,
        syncSummary: { policiesScheduled, ownerBlocksIgnored },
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