const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';

function getKey() {
  const hexKey = process.env.ENCRYPTION_KEY;
  if (!hexKey || !/^[0-9a-f]{64}$/i.test(hexKey)) {
    throw new Error('ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(hexKey, 'hex');
}

function encryptUrl(plainUrl) {
  if (typeof plainUrl !== 'string' || !plainUrl.trim()) {
    throw new Error('A valid URL string is required for encryption');
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);

  let encrypted = cipher.update(plainUrl, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decryptUrl(cipherPayload) {
  if (typeof cipherPayload !== 'string') return '';

  const parts = cipherPayload.split(':');
  const isEncryptedPayload =
    parts.length === 3 &&
    /^[0-9a-f]{24}$/i.test(parts[0]) &&
    /^[0-9a-f]{32}$/i.test(parts[1]) &&
    /^[0-9a-f]*$/i.test(parts[2]);
  if (!isEncryptedPayload) return cipherPayload;

  const [ivHex, authTagHex, encryptedHex] = parts;
  const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

module.exports = {
  encryptUrl,
  decryptUrl,
  encryptText: encryptUrl,
  decryptText: decryptUrl,
};
