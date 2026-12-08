const crypto = require('crypto');

function createScopedIdempotencyKey({ key, userId, role, scope, method, path }) {
  const normalizedKey = String(key || '').trim();
  if (!normalizedKey || normalizedKey.length > 200) {
    throw new Error('Idempotency-Key must be between 1 and 200 characters.');
  }

  const context = JSON.stringify([
    String(userId || ''),
    String(role || ''),
    String(scope || ''),
    String(method || '').toUpperCase(),
    String(path || '').split('?')[0],
    normalizedKey
  ]);
  return crypto.createHash('sha256').update(context).digest('hex');
}

function createRequestHash(rawBody, body) {
  const canonicalBody = typeof rawBody === 'string'
    ? rawBody
    : JSON.stringify(body === undefined ? null : body);
  return crypto.createHash('sha256').update(canonicalBody).digest('hex');
}

module.exports = { createScopedIdempotencyKey, createRequestHash };
