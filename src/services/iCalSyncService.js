const ical = require('node-ical');
const Property = require('../models/Property.model');
const { CalendarEvent, Policy } = require('../models/Policy.model');
const Transaction = require('../models/Transaction.model');
const { decryptUrl } = require('../utils/crypto');
const { calculatePolicyPricing } = require('./pricingEngine');

const ICAL_FETCH_TIMEOUT_MS = 15000;

class ICalSyncService {
  constructor() {
    this.inFlightSyncs = new Map();
  }

  async syncProperty(propertyId) {
    const key = String(propertyId);
    if (this.inFlightSyncs.has(key)) {
      return this.inFlightSyncs.get(key);
    }

    const syncPromise = this._performSync(propertyId).finally(() => {
      this.inFlightSyncs.delete(key);
    });
    this.inFlightSyncs.set(key, syncPromise);
    return syncPromise;
  }

  async _fetchIcalWithTimeout(rawUrl) {
    let timer;
    try {
      return await Promise.race([
        ical.async.fromURL(rawUrl),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('iCal feed fetch timed out')), ICAL_FETCH_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async _performSync(propertyId) {
    const property = await Property.findById(propertyId);
    if (!property || property.status === 'Archived') return;

    const allReservations = [];

    for (const feed of property.calendarFeeds) {
      try {
        const rawUrl = decryptUrl(feed.icalUrlEncrypted);
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
          feed.syncStatus = 'Invalid_URL';
          feed.consecutiveFailures += 1;
          feed.lastErrorMessage = 'Invalid or missing calendar URL';
          continue;
        }

        const events = await this._fetchIcalWithTimeout(rawUrl);
        const hasCalendarPayload =
          events &&
          typeof events === 'object' &&
          (Boolean(events.vcalendar) || Object.values(events).some((e) => e && e.type === 'VEVENT'));
        if (!hasCalendarPayload) {
          throw new Error('URL did not return a valid iCalendar (.ics) feed');
        }

        const seenUids = new Set();

        for (const key of Object.keys(events)) {
          const ev = events[key];
          if (!ev || ev.type !== 'VEVENT' || !ev.start || !ev.end || !ev.uid) continue;

          seenUids.add(ev.uid);
          const summary = String(ev.summary || '').trim();
          const eventType = this.classifyEvent(summary);
          const startDate = this.toUTCDate(ev.start);
          const endDate = this.toUTCDate(ev.end);
          if (!startDate || !endDate) continue;

          const nights = Math.round((endDate.getTime() - startDate.getTime()) / 86400000);
          if (nights <= 0) continue;

          await CalendarEvent.findOneAndUpdate(
            { feedId: feed._id, icalUid: ev.uid },
            {
              propertyId: property._id,
              eventType,
              rawSummary: summary,
              startDate,
              endDate,
              isActiveInFeed: true,
              lastSeenAt: new Date(),
            },
            { upsert: true, new: true }
          );

          if (eventType === 'RESERVATION' && endDate > new Date()) {
            allReservations.push({
              feedId: feed._id.toString(),
              uid: ev.uid,
              startDate,
              endDate,
              nights,
            });
          }
        }

        // Reconcile cancellations for events removed from the .ics feed
        const staleEvents = await CalendarEvent.find({
          propertyId: property._id,
          feedId: feed._id,
          isActiveInFeed: true,
          eventType: 'RESERVATION',
          icalUid: { $nin: Array.from(seenUids) },
        });

        for (const stale of staleEvents) {
          stale.isActiveInFeed = false;
          await stale.save();

          await Policy.updateMany(
            {
              propertyId: property._id,
              icalEventUid: stale.icalUid,
              status: { $in: ['Scheduled', 'Payment_Failed'] },
            },
            { $set: { status: 'Void', voidedAt: new Date() } }
          );
        }

        feed.syncStatus = 'Healthy';
        feed.consecutiveFailures = 0;
        feed.lastSyncedAt = new Date();
        feed.lastErrorMessage = undefined;
      } catch (err) {
        feed.syncStatus = 'Failing';
        feed.consecutiveFailures += 1;
        feed.lastErrorMessage = err.message ? err.message.slice(0, 500) : 'Sync fetch error';
      }
    }

    await property.save();
    await this.reconcilePolicies(property, allReservations);
  }

  classifyEvent(summary) {
    const s = String(summary || '').toLowerCase();
    if (s === 'reserved' || s.startsWith('reserved -') || s.startsWith('booked')) {
      return 'RESERVATION';
    }
    return 'OWNER_BLOCK';
  }

  toUTCDate(d) {
    const date = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(date.getTime())) return null;

    // node-ical constructs VALUE=DATE (all-day) dates at local midnight with dateOnly=true.
    // Reading UTC components on UTC+ servers (e.g. IST) shifts the date 1 day backward.
    if (d && d.dateOnly === true) {
      return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    }
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  }

  generatePolicyNumber() {
    return `POL-${new Date().getUTCFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
  }

  async reconcilePolicies(property, reservations) {
    reservations.sort((a, b) => a.startDate.getTime() - b.startDate.getTime());

    for (const res of reservations) {
      const existing = await Policy.findOne({
        propertyId: property._id,
        status: { $in: ['Scheduled', 'Payment_Failed', 'Active', 'Completed'] },
        $or: [
          { icalEventUid: res.uid },
          { aliasEventUids: res.uid },
          { checkInDate: { $lt: res.endDate }, checkOutDate: { $gt: res.startDate } },
        ],
      });

      if (existing) {
        if (
          existing.icalEventUid === res.uid &&
          existing.status === 'Scheduled' &&
          (existing.checkInDate.getTime() !== res.startDate.getTime() ||
            existing.checkOutDate.getTime() !== res.endDate.getTime())
        ) {
          const hasPaymentActivity = await Transaction.exists({
            policyId: existing._id,
            type: 'CHARGE',
            status: { $in: ['Pending', 'Success'] },
          });
          if (!hasPaymentActivity) {
            const pricing = calculatePolicyPricing(property, res.nights);
            const coverageStartsAt = new Date(res.startDate.getTime() + 15 * 3600 * 1000);
            const coverageEndsAt = new Date(res.endDate.getTime() + 11 * 3600 * 1000);
            const scheduledBillingAt = new Date(coverageStartsAt.getTime() - 24 * 3600 * 1000);

            existing.checkInDate = res.startDate;
            existing.checkOutDate = res.endDate;
            existing.scheduledBillingAt = scheduledBillingAt;
            existing.coverageStartsAt = coverageStartsAt;
            existing.coverageEndsAt = coverageEndsAt;
            existing.totalNights = res.nights;
            existing.coverageTier = property.coverageTier;
            existing.coverageLimit = pricing.coverageLimit;
            existing.liabilityLimit = pricing.liabilityLimit;
            existing.deductibleAmount = pricing.deductibleAmount;
            existing.baseRateSnapshot = pricing.baseRate;
            existing.multiplierApplied = pricing.multiplier;
            existing.effectiveNightlyRate = pricing.effectiveNightlyRate;
            existing.totalPremium = pricing.totalPremium;
            await existing.save();
          }
        } else if (existing.icalEventUid !== res.uid && !existing.aliasEventUids.includes(res.uid)) {
          existing.aliasEventUids.push(res.uid);
          await existing.save();
        }
        continue;
      }

      const pricing = calculatePolicyPricing(property, res.nights);
      const coverageStartsAt = new Date(res.startDate.getTime() + 15 * 3600 * 1000);
      const coverageEndsAt = new Date(res.endDate.getTime() + 11 * 3600 * 1000);
      const scheduledBillingAt = new Date(coverageStartsAt.getTime() - 24 * 3600 * 1000);

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await Policy.create({
            policyNumber: this.generatePolicyNumber(),
            propertyId: property._id,
            hostId: property.hostId,
            icalEventUid: res.uid,
            checkInDate: res.startDate,
            checkOutDate: res.endDate,
            scheduledBillingAt,
            coverageStartsAt,
            coverageEndsAt,
            totalNights: res.nights,
            coverageTier: property.coverageTier,
            coverageLimit: pricing.coverageLimit,
            liabilityLimit: pricing.liabilityLimit,
            deductibleAmount: pricing.deductibleAmount,
            baseRateSnapshot: pricing.baseRate,
            multiplierApplied: pricing.multiplier,
            effectiveNightlyRate: pricing.effectiveNightlyRate,
            totalPremium: pricing.totalPremium,
            status: 'Scheduled',
          });
          break;
        } catch (err) {
          if (err.code !== 11000 || attempt === 2) throw err;
        }
      }
    }
  }
}

module.exports = new ICalSyncService();
