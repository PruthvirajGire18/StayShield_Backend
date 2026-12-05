const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const ical = require('node-ical');
const Property = require('../src/models/Property.model');
const { CalendarEvent, Policy } = require('../src/models/Policy.model');
const iCalSyncService = require('../src/services/iCalSyncService');

describe('iCalSyncService', () => {
  const originalFromURL = ical.async.fromURL;
  const originalFindById = Property.findById;

  afterEach(() => {
    ical.async.fromURL = originalFromURL;
    Property.findById = originalFindById;
  });

  it('preserves calendar date on node-ical dateOnly events without UTC-1 day shift', () => {
    const parsed = ical.sync.parseICS(
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:stay-1\r\nDTSTART;VALUE=DATE:20261210\r\nDTEND;VALUE=DATE:20261214\r\nSUMMARY:Reserved\r\nEND:VEVENT\r\nEND:VCALENDAR'
    );

    const start = iCalSyncService.toUTCDate(parsed['stay-1'].start);
    const end = iCalSyncService.toUTCDate(parsed['stay-1'].end);

    assert.equal(start.toISOString(), '2026-12-10T00:00:00.000Z');
    assert.equal(end.toISOString(), '2026-12-14T00:00:00.000Z');
  });

  it('classifies reservations vs owner blocks accurately', () => {
    assert.equal(iCalSyncService.classifyEvent('Reserved'), 'RESERVATION');
    assert.equal(iCalSyncService.classifyEvent('Reserved - Airbnb Guest'), 'RESERVATION');
    assert.equal(iCalSyncService.classifyEvent('Booked via Direct'), 'RESERVATION');
    assert.equal(iCalSyncService.classifyEvent('Airbnb (Not available)'), 'OWNER_BLOCK');
    assert.equal(iCalSyncService.classifyEvent(''), 'OWNER_BLOCK');
  });

  it('marks feed Failing instead of Healthy when URL returns non-iCal HTML', async () => {
    let saved = false;
    const fakeProperty = {
      _id: 'prop-1',
      status: 'Active_Monitoring',
      calendarFeeds: [
        {
          _id: 'feed-1',
          platform: 'Airbnb',
          icalUrlEncrypted: 'https://example.com/not-a-calendar',
          syncStatus: 'Healthy',
          consecutiveFailures: 0,
        },
      ],
      save: async () => {
        saved = true;
      },
    };

    Property.findById = async () => fakeProperty;
    ical.async.fromURL = async () => ({});
    const originalReconcile = iCalSyncService.reconcilePolicies;
    iCalSyncService.reconcilePolicies = async () => {};

    try {
      await iCalSyncService.syncProperty('prop-1');
      assert.equal(saved, true);
      assert.equal(fakeProperty.calendarFeeds[0].syncStatus, 'Failing');
      assert.equal(fakeProperty.calendarFeeds[0].consecutiveFailures, 1);
      assert.match(fakeProperty.calendarFeeds[0].lastErrorMessage, /valid iCalendar/);
    } finally {
      iCalSyncService.reconcilePolicies = originalReconcile;
    }
  });
});
