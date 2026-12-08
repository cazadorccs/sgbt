const { db } = require('../db');
const {
  createScopedIdempotencyKey,
  createRequestHash
} = require('../services/idempotency_key.service');

const IDEMPOTENCY_TTL_DAYS = 1;

function ensureIdempotencySchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      user_id TEXT,
      endpoint TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      response_headers TEXT,
      response_body TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);
  `);

  const columns = db.prepare('PRAGMA table_info(idempotency_keys)').all();
  if (!columns.some(column => column.name === 'request_hash')) {
    db.exec('ALTER TABLE idempotency_keys ADD COLUMN request_hash TEXT');
  }
}

function idempotencyMiddleware(req, res, next) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return next();

  const requestKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
  if (!requestKey) return next();

  const requestPath = (req.originalUrl || req.path || '').split('?')[0];

  try {
    ensureIdempotencySchema();
  } catch (error) {
    console.warn('[IDEMPOTENCY SCHEMA ERROR]', error.message);
    return next();
  }

  // Public authentication and webhook endpoints must never replay cached responses.
  if (requestPath.includes('/auth/') || requestPath.endsWith('/payroll/webhook')) return next();

  // This middleware runs only after optional auth middleware. Never cache or replay anonymous calls.
  if (!req.user || !req.user.id) return next();

  let scopedKey;
  let requestHash;
  try {
    scopedKey = createScopedIdempotencyKey({
      key: requestKey,
      userId: req.user.id,
      role: req.user.role || req.sessionRole,
      scope: req.sessionScope,
      method: req.method,
      path: requestPath
    });
    requestHash = createRequestHash(req.rawBody, req.body);
    db.prepare(`
      DELETE FROM idempotency_keys
      WHERE datetime(created_at) < datetime('now', ?)
    `).run(`-${IDEMPOTENCY_TTL_DAYS} days`);
  } catch (error) {
    console.warn('[IDEMPOTENCY SETUP ERROR]', error.message);
    return next();
  }

  const cached = db.prepare(`
    SELECT status_code, response_headers, response_body, request_hash
    FROM idempotency_keys
    WHERE key = ? AND user_id = ? AND endpoint = ?
  `).get(scopedKey, req.user.id, requestPath);

  if (cached) {
    if (cached.request_hash && cached.request_hash !== requestHash) {
      return res.status(409).json({
        error: 'La clave de idempotencia ya se utilizó con otro contenido.',
        code: 'IDEMPOTENCY_KEY_REUSED'
      });
    }

    res.setHeader('X-Cache-Lookup', 'HIT-IDEMPOTENT');
    res.setHeader('X-Idempotency-Key', String(requestKey));

    let responseHeaders = {};
    try { responseHeaders = JSON.parse(cached.response_headers || '{}'); } catch {}
    for (const [name, value] of Object.entries(responseHeaders)) {
      if (!['content-length', 'connection', 'set-cookie'].includes(name.toLowerCase())) {
        res.setHeader(name, value);
      }
    }

    try {
      return res.status(cached.status_code).json(JSON.parse(cached.response_body));
    } catch {
      return res.status(cached.status_code).send(cached.response_body);
    }
  }

  res.setHeader('X-Cache-Lookup', 'MISS-IDEMPOTENT');
  res.setHeader('X-Idempotency-Key', String(requestKey));

  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);
  let persisted = false;

  function persistResponse(statusCode, body, contentType) {
    if (persisted || statusCode < 200 || statusCode >= 300) return;
    persisted = true;
    try {
      const bodyString = typeof body === 'string' ? body : JSON.stringify(body);
      db.prepare(`
        INSERT OR REPLACE INTO idempotency_keys (
          key, user_id, endpoint, status_code, response_headers,
          response_body, created_at, request_hash
        ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
      `).run(
        scopedKey,
        req.user.id,
        requestPath,
        statusCode,
        JSON.stringify({ 'content-type': contentType || 'application/json' }),
        bodyString,
        requestHash
      );
    } catch (error) {
      console.warn('[IDEMPOTENCY CACHE ERROR]', error.message);
    }
  }

  res.json = function (body) {
    persistResponse(res.statusCode, body, res.getHeader('content-type'));
    return originalJson(body);
  };

  res.send = function (body) {
    if (typeof body === 'string') {
      persistResponse(res.statusCode, body, res.getHeader('content-type') || 'text/plain');
    }
    return originalSend(body);
  };

  next();
}

module.exports = { idempotencyMiddleware, ensureIdempotencySchema };
