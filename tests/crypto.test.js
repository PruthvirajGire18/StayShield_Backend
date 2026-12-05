const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { encryptUrl, decryptUrl } = require('../src/utils/crypto');

describe('crypto utils', () => {
  const originalKey = process.env.ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  afterEach(() => {
    process.env.ENCRYPTION_KEY = originalKey;
  });

  it('encrypts and decrypts an iCal URL round-trip', () => {
    const url = 'https://www.airbnb.com/calendar/ical/987654.ics?s=secret_token';
    const encrypted = encryptUrl(url);

    assert.notEqual(encrypted, url);
    assert.equal(encrypted.split(':').length, 3);
    assert.equal(decryptUrl(encrypted), url);
  });

  it('returns plain URLs as-is for legacy unencrypted feeds', () => {
    const plain = 'https://www.vrbo.com/icalendar/abc.ics';
    assert.equal(decryptUrl(plain), plain);
  });

  it('handles null or non-string payloads safely in decryptUrl', () => {
    assert.equal(decryptUrl(null), '');
    assert.equal(decryptUrl(undefined), '');
    assert.equal(decryptUrl(12345), '');
  });

  it('throws when ENCRYPTION_KEY is invalid or missing', () => {
    process.env.ENCRYPTION_KEY = 'short-key';
    assert.throws(() => encryptUrl('https://example.com/a.ics'), /64-character hex string/);
  });
});
