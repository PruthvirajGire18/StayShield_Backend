const ical = require('node-ical');
const Property = require('../models/Property.model');
const { CalendarEvent, Policy } = require('../models/Policy.model');
const { decryptUrl } = require('../utils/crypto');
const { calculatePolicyPricing } = require('./pricingEngine');

class ICalSyncService {
  async syncProperty(propertyId) {
    const property = await Property.findById(propertyId);
    if (!property || property.status === 'Archived') return;

    const allReservations = [];

    for (const feed of property.calendarFeeds) {
      try {
        const rawUrl = decryptUrl(feed.icalUrlEncrypted);
        const events = await ical.async.fromURL(rawUrl);
        const seenUids = new Set();

        for (const key of Object.keys(events)) {
          const ev = events[key];
          if (ev.type !== 'VEVENT' || !ev.start || !ev.end || !ev.uid) continue;

          seenUids.add(ev.uid);
          const summary = (ev.summary || '').trim();
          const eventType = this.classifyEvent(summary);
          const startDate = this.toUTCDate(ev.start);
          const endDate = this.toUTCDate(ev.end);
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
    const s = summary.toLowerCase();
    if (s === 'reserved' || s.startsWith('reserved -') || s.startsWith('booked')) {
      return 'RESERVATION';
    }
    return 'OWNER_BLOCK';
  }

  toUTCDate(d) {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }

  async reconcilePolicies(property, reservations) {
    reservations.sort((a, b) => a.startDate.getTime() - b.startDate.getTime());

    for (const res of reservations) {
      const existing = await Policy.findOne({
        propertyId: property._id,
        status: { $in: ['Scheduled', 'Payment_Failed', 'Active', 'Completed'] },
        $or: [
          { icalEventUid: res.uid },
          { checkInDate: { $lt: res.endDate }, checkOutDate: { $gt: res.startDate } },
        ],
      });

      if (existing) {
        if (existing.icalEventUid !== res.uid && !existing.aliasEventUids.includes(res.uid)) {
          existing.aliasEventUids.push(res.uid);
          await existing.save();
        }
        continue;
      }

      const pricing = calculatePolicyPricing(property, res.nights);
      const coverageStartsAt = new Date(res.startDate.getTime() + 15 * 3600 * 1000);
      const coverageEndsAt = new Date(res.endDate.getTime() + 11 * 3600 * 1000);
      const scheduledBillingAt = new Date(coverageStartsAt.getTime() - 24 * 3600 * 1000);
      const policyNumber = `POL-${new Date().getUTCFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

      await Policy.create({
        policyNumber,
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
        baseRateSnapshot: property.baseNightlyRate,
        multiplierApplied: pricing.multiplier,
        effectiveNightlyRate: pricing.effectiveNightlyRate,
        totalPremium: pricing.totalPremium,
        status: 'Scheduled',
      });
    }
  }
}

module.exports = new ICalSyncService();