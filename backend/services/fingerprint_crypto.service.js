const crypto = require('crypto');

const ENCRYPTED_PREFIX = 'enc:v1:';

function decodeEncryptionKey(key) {
  if (!key) {
    throw new Error('FINGERPRINT_TEMPLATE_ENCRYPTION_KEY is required to encrypt biometric templates.');
  }

  const value = String(key).trim();
  let decoded;
  if (/^[0-9a-f]{64}$/i.test(value)) {
    decoded = Buffer.from(value, 'hex');
  } else {
    decoded = Buffer.from(value, 'base64');
  }

  if (decoded.length !== 32) {
    throw new Error('FINGERPRINT_TEMPLATE_ENCRYPTION_KEY must decode to exactly 32 bytes.');
  }
  return decoded;
}

function encryptFingerprintTemplate(template, key = process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY) {
  if (typeof template !== 'string' || !template) {
    throw new Error('A non-empty biometric template is required.');
  }
  const encryptionKey = decodeEncryptionKey(key);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([
    cipher.update(template, 'utf8'),
    cipher.final()
  ]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptFingerprintTemplate(
  storedTemplate,
  key = process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY
) {
  if (typeof storedTemplate !== 'string' || !storedTemplate.startsWith(ENCRYPTED_PREFIX)) {
    // Existing plaintext templates remain readable until the explicit backfill is run.
    return storedTemplate;
  }

  const encryptionKey = decodeEncryptionKey(key);
  const [ivPart, tagPart, ciphertextPart] = storedTemplate.slice(ENCRYPTED_PREFIX.length).split('.');
  if (!ivPart || !tagPart || !ciphertextPart) {
    throw new Error('Encrypted fingerprint template has an invalid format.');
  }

  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    encryptionKey,
    Buffer.from(ivPart, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, 'base64url')),
    decipher.final()
  ]).toString('utf8');
}

module.exports = {
  ENCRYPTED_PREFIX,
  encryptFingerprintTemplate,
  decryptFingerprintTemplate
};
