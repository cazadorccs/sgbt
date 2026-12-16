const DEFAULT_PRODUCTION_ORIGIN = 'https://sgbt.mippci.gob.ve';

function normalizeOrigin(value) {
  if (!value) return null;
  try {
    const parsed = new URL(String(value).trim());
    if (!['https:', 'http:'].includes(parsed.protocol)) return null;
    if (parsed.origin !== String(value).trim().replace(/\/$/, '')) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getAllowedOrigins(env = process.env) {
  const configuredOrigins = [
    DEFAULT_PRODUCTION_ORIGIN,
    env.APP_URL,
    ...(env.APP_ALLOWED_ORIGINS || '').split(',')
  ];

  if (env.NODE_ENV !== 'production') {
    configuredOrigins.push('http://localhost:3000', 'http://127.0.0.1:3000');
  }

  return new Set(configuredOrigins.map(normalizeOrigin).filter(Boolean));
}

function isAllowedOrigin(origin, allowedOrigins, env = process.env) {
  if (!origin || env.NODE_ENV === 'test') return true;
  return allowedOrigins instanceof Set && allowedOrigins.has(normalizeOrigin(origin));
}

module.exports = { DEFAULT_PRODUCTION_ORIGIN, normalizeOrigin, getAllowedOrigins, isAllowedOrigin };
