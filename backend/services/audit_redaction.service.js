const SENSITIVE_FIELD_PATTERN = /password|secret|token|private.?key|authorization|cookie|document.?id|full.?name|worker.?name|email|phone|avatar|biometric|template|credential|assertion|signature|proof|qr.?|^(?:key|pin|admin_key|system_reset_secret)$/i;
const SENSITIVE_QUERY_PATTERN = /^(session_token|access_token|refresh_token|token|authorization|code)$/i;

function sanitizeEndpoint(endpoint) {
  if (!endpoint) return null;
  const raw = String(endpoint);
  try {
    const parsed = new URL(raw, 'http://local.invalid');
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_PATTERN.test(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return raw.replace(
      /([?&](?:session_token|access_token|refresh_token|token|authorization|code)=)[^&\s]*/gi,
      '$1[REDACTED]'
    );
  }
}

function sanitizePayload(payload, maxLen = 3000) {
  if (payload === null || payload === undefined) return null;
  try {
    let value = payload;
    if (typeof payload === 'string') {
      try {
        value = JSON.parse(payload);
      } catch {
        return payload
          .replace(/\bBearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]')
          .replace(/(session_token|access_token|refresh_token)=([^&\s]+)/gi, '$1=[REDACTED]')
          .slice(0, maxLen);
      }
    }

    const clean = JSON.parse(JSON.stringify(value, (key, nestedValue) => {
      return SENSITIVE_FIELD_PATTERN.test(key) ? '[REDACTED]' : nestedValue;
    }));
    const serialized = JSON.stringify(clean);
    return serialized.length > maxLen
      ? `${serialized.slice(0, maxLen)}...[TRUNCATED]`
      : serialized;
  } catch {
    return '[UNSERIALIZABLE_PAYLOAD]';
  }
}

function maskIdentifier(value) {
  const identifier = String(value || '').trim();
  if (!identifier) return '[REDACTED]';
  const prefix = /^[A-Za-z]-/.test(identifier) ? identifier.slice(0, 2) : '';
  const digits = identifier.replace(/\D/g, '');
  const suffix = digits.slice(-4);
  return `${prefix}***${suffix || '****'}`;
}

module.exports = { sanitizeEndpoint, sanitizePayload, maskIdentifier };
