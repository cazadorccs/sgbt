const PRESERVED_STRING_KEY_PATTERN = /^(?:password|new_password|confirm_password|pin|admin_secret|system_reset_secret|session_token|token|passkey_proof|rawBody|photo_base64|avatar_url|qr_payload)$/i;

function isPreservedStringKey(key) {
  return PRESERVED_STRING_KEY_PATTERN.test(String(key || ''));
}

function sanitizeXssString(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .replace(/<object\b[^<]*(?:(?!<\/object>)<[^<]*)*<\/object>/gi, '')
    .replace(/<embed\b[^<]*(?:(?!<\/embed>)<[^<]*)*<\/embed>/gi, '')
    .replace(/javascript\s*:/gi, 'blocked-javascript:')
    .replace(/vbscript\s*:/gi, 'blocked-vbscript:')
    .replace(/\bon\w+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\bon\w+\s*=\s*[^>\s]+/gi, '');
}

function sanitizeObject(value, currentKey = '') {
  if (typeof value === 'string') {
    return isPreservedStringKey(currentKey) ? value : sanitizeXssString(value);
  }

  if (!value || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    return value.map(item => sanitizeObject(item));
  }

  const sanitized = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    sanitized[key] = sanitizeObject(nestedValue, key);
  }
  return sanitized;
}

module.exports = { sanitizeXssString, sanitizeObject };
