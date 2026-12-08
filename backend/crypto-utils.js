// ============================================================================
// CRIPTOGRAFÍA NATIVA: ECDSA P-256 (ES256) & FIDO2 / WEBAUTHN SIMULATOR
// ============================================================================

const crypto = require('crypto');

/**
 * Genera un par de llaves asimétricas ECDSA P-256 (secp256r1 / ES256).
 * Simula la generación de credenciales dentro del Secure Enclave / TEE.
 */
function generateP256KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1', // NIST P-256 / secp256r1
    publicKeyEncoding: {
      type: 'spki',
      format: 'pem'
    },
    privateKeyEncoding: {
      type: 'pkcs8',
      format: 'pem'
    }
  });

  return { publicKey, privateKey };
}

/**
 * Genera un Nonce criptográficamente seguro de 32 bytes (64 hex chars).
 */
function generateNonce(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Genera un Challenge aleatorio en Base64URL para FIDO2 / WebAuthn.
 */
function generateWebAuthnChallenge() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Normaliza y serializa el payload a firmar para garantizar consistencia de firma.
 */
function canonicalizePayload({ wid, ent, ts, nonce }) {
  return JSON.stringify({
    wid: String(wid),
    ent: String(ent),
    ts: Number(ts),
    nonce: String(nonce)
  });
}

// Caché LRU de objetos de llave pública ECDSA P-256 para evitar parseo ASN.1 repetitivo en C++
const publicKeyCache = new Map();
const MAX_KEY_CACHE = 2048;

function getParsedPublicKey(pem) {
  if (!pem) return null;
  if (typeof pem !== 'string') return pem;
  let keyObj = publicKeyCache.get(pem);
  if (!keyObj) {
    try {
      keyObj = crypto.createPublicKey(pem);
      if (publicKeyCache.size >= MAX_KEY_CACHE) {
        const oldest = publicKeyCache.keys().next().value;
        publicKeyCache.delete(oldest);
      }
      publicKeyCache.set(pem, keyObj);
    } catch {
      return pem;
    }
  }
  return keyObj;
}

/**
 * Firma el payload offline usando la clave privada ECDSA P-256.
 * Retorna la firma en formato Base64 mediante el método directo one-shot C++.
 */
function signOfflinePayload(privateKeyPem, { wid, ent, ts, nonce }) {
  const canonicalData = canonicalizePayload({ wid, ent, ts, nonce });
  return crypto.sign('SHA256', Buffer.from(canonicalData, 'utf8'), privateKeyPem).toString('base64');
}

/**
 * Verifica la firma ECDSA P-256 utilizando la clave pública PEM del trabajador.
 * Funciona de forma 100% offline contra la clave pública en base de datos.
 * Utiliza verificación one-shot C++ y KeyObject en caché para máximo rendimiento y mínima latencia.
 */
function verifyOfflineSignature(publicKeyPem, { wid, ent, ts, nonce }, signatureBase64) {
  try {
    if (!publicKeyPem || !signatureBase64) return false;
    const canonicalData = canonicalizePayload({ wid, ent, ts, nonce });
    const key = getParsedPublicKey(publicKeyPem);
    return crypto.verify(
      'SHA256',
      Buffer.from(canonicalData, 'utf8'),
      key,
      Buffer.from(signatureBase64, 'base64')
    );
  } catch (err) {
    return false;
  }
}

/**
 * Genera la firma HMAC-SHA256 para webhooks de nómina.
 */
function generateWebhookHmac(secretKey, payloadJsonString) {
  return crypto.createHmac('sha256', secretKey).update(payloadJsonString).digest('hex');
}

/**
 * Valida la firma HMAC-SHA256 de un webhook entrante con timingSafeEqual para mitigar timing attacks.
 */
function verifyWebhookHmac(secretKey, payloadJsonString, headerSignature) {
  try {
    if (!headerSignature) return false;
    const cleanSig = headerSignature.replace(/^sha256=/, '');
    const expectedSig = generateWebhookHmac(secretKey, payloadJsonString);
    const bufA = Buffer.from(cleanSig, 'utf8');
    const bufB = Buffer.from(expectedSig, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function resolveSecret(envKey, fallbackPrefix) {
  const configuredSecret = String(process.env[envKey] || '').trim();
  if (configuredSecret) {
    if (process.env.NODE_ENV === 'production' && configuredSecret.length < 32) {
      throw new Error(`${envKey} must contain at least 32 characters in production.`);
    }
    return configuredSecret;
  }

  if (process.env.NODE_ENV === 'production') {
    const sessionSecret = String(process.env.SESSION_JWT_SECRET || '').trim();
    if (sessionSecret.length < 32) {
      throw new Error('SESSION_JWT_SECRET must be explicitly configured with at least 32 characters in production.');
    }
    return crypto.createHmac('sha256', sessionSecret)
      .update(`${fallbackPrefix}_DERIVED_V1`)
      .digest('hex');
  }

  // Development/test-only deterministic fallback. Never derive auth keys from public Supabase keys.
  const developmentSeed = String(
    process.env.SESSION_SECRET_SEED || 'LOCAL_DEVELOPMENT_ONLY_SGBT_SECRET_SEED'
  );
  return crypto.createHmac('sha256', developmentSeed)
    .update(`${fallbackPrefix}_DEVELOPMENT_V1`)
    .digest('hex');
}

const MAGIC_SECRET = resolveSecret('MAGIC_LINK_SECRET', 'MIPPCI_MAGIC');
const DELEGATION_SECRET = resolveSecret('DELEGATION_SECRET', 'MIPPCI_DELEGATION');

/**
 * Genera un token temporal de un solo uso firmado con HMAC-SHA256 (vigencia corta, ej. 15 min).
 */
function generateMagicLinkToken({ workerId, documentId }, expiresInMinutes = 15) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + (expiresInMinutes * 60);
  const jti = generateNonce(16);
  const payload = Buffer.from(JSON.stringify({
    sub: workerId,
    doc: documentId,
    typ: 'magic_onboarding',
    exp,
    jti
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', MAGIC_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Verifica la firma y expiración de un Magic Link Token.
 */
function verifyMagicLinkToken(token) {
  try {
    if (!token || typeof token !== 'string') return { valid: false, error: 'Token no provisto' };
    const parts = token.split('.');
    if (parts.length !== 3) return { valid: false, error: 'Formato de token inválido' };
    const [headerB64, payloadB64, sigB64] = parts;
    const expectedSig = crypto.createHmac('sha256', MAGIC_SECRET).update(`${headerB64}.${payloadB64}`).digest('base64url');
    const bufA = Buffer.from(sigB64, 'utf8');
    const bufB = Buffer.from(expectedSig, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return { valid: false, error: 'Firma de token adulterada o inválida' };
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) {
      return { valid: false, error: 'El enlace de auto-enrolamiento ha expirado (validez máx 15 min)' };
    }
    return { valid: true, payload };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

/**
 * Genera un token de Delegación Criptográfica Temporal (Retiro por Terceros) firmado por el supervisor.
 * Validez por defecto de 24 a 48 horas.
 */
function generateDelegationToken(data, validHours = 24) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + (validHours * 3600);
  const jti = generateNonce(16);
  const payload = Buffer.from(JSON.stringify({
    protocol: 'SGBT_DELEGATED_CLAIM_V1',
    ...data,
    exp,
    jti
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', DELEGATION_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Verifica la firma y vigencia del token de Delegación Criptográfica Temporal.
 */
function verifyDelegationToken(token) {
  try {
    if (!token || typeof token !== 'string') return { valid: false, error: 'Token de delegación no provisto' };
    const parts = token.split('.');
    if (parts.length !== 3) return { valid: false, error: 'Formato de token de delegación inválido' };
    const [headerB64, payloadB64, sigB64] = parts;
    const expectedSig = crypto.createHmac('sha256', DELEGATION_SECRET).update(`${headerB64}.${payloadB64}`).digest('base64url');
    const bufA = Buffer.from(sigB64, 'utf8');
    const bufB = Buffer.from(expectedSig, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return { valid: false, error: 'Firma de delegación inválida o adulterada' };
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) {
      return { valid: false, error: 'El permiso temporal de delegación ha expirado' };
    }
    return { valid: true, payload };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

const SESSION_SECRET = resolveSecret('SESSION_JWT_SECRET', 'MIPPCI_SESSION');

/**
 * Genera un token de sesión institucional firmado con HMAC-SHA256 (validez configurable, ej. 12 horas).
 * Incluye amarre de dispositivo si se provee deviceId.
 */
function generateSessionToken({ userId, role, documentId, deviceId, scope }, expiresInHours = 12) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + (expiresInHours * 3600);
  const jti = generateNonce(16);
  const sessionRole = String(role || 'worker');
  const sessionScope = scope || (['admin', 'director', 'supervisor'].includes(sessionRole) ? 'admin' : 'beneficiary');
  const payloadData = {
    sub: String(userId),
    doc: String(documentId),
    role: sessionRole,
    scope: sessionScope,
    typ: 'session_auth',
    exp,
    jti
  };
  if (deviceId) {
    payloadData.dev = String(deviceId);
  }
  const payload = Buffer.from(JSON.stringify(payloadData)).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Genera un token temporal de desafío MFA (vigencia corta de 5 minutos).
 */
function generateMfaChallengeToken({ workerId, documentId, role, deviceId, scope }, expiresInMinutes = 5) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + (expiresInMinutes * 60);
  const jti = generateNonce(16);
  const mfaScope = scope || (['admin', 'director', 'supervisor'].includes(role) ? 'admin' : 'beneficiary');
  const payload = Buffer.from(JSON.stringify({
    sub: String(workerId),
    doc: String(documentId),
    role: String(role || 'worker'),
    scope: mfaScope,
    dev: deviceId ? String(deviceId) : null,
    typ: 'mfa_challenge',
    exp,
    jti
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/**
 * Verifica un token temporal de desafío MFA.
 */
function verifyMfaChallengeToken(token) {
  try {
    if (!token || typeof token !== 'string') return { valid: false, error: 'Token de desafío MFA no provisto' };
    const parts = token.trim().split('.');
    if (parts.length !== 3) return { valid: false, error: 'Formato de token MFA inválido' };
    const [headerB64, payloadB64, sigB64] = parts;
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(`${headerB64}.${payloadB64}`).digest('base64url');
    const bufA = Buffer.from(sigB64, 'utf8');
    const bufB = Buffer.from(expectedSig, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return { valid: false, error: 'Firma de desafío MFA inválida o adulterada' };
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (payload.typ !== 'mfa_challenge') {
      return { valid: false, error: 'Tipo de token inválido para verificación MFA' };
    }
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) {
      return { valid: false, error: 'El desafío MFA ha expirado. Inicie sesión nuevamente.' };
    }
    return { valid: true, payload };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

/**
 * Mitigación activa de Timing Attacks: ejecuta una computación con coste equivalente
 * cuando un usuario no existe o las credenciales no son encontradas.
 */
function simulateCryptographicDelay() {
  try {
    crypto.scryptSync('dummy_timing_mitigation_password', 'dummy_salt_constant_9999', 64);
  } catch {}
}

/**
 * Verifica la autenticidad y vigencia del token de sesión institucional.
 */
function verifySessionToken(token) {
  try {
    if (!token || typeof token !== 'string') return { valid: false, error: 'Token de sesión no provisto' };
    const cleanToken = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
    const parts = cleanToken.split('.');
    if (parts.length !== 3) return { valid: false, error: 'Formato de token de sesión inválido' };
    const [headerB64, payloadB64, sigB64] = parts;
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(`${headerB64}.${payloadB64}`).digest('base64url');
    const bufA = Buffer.from(sigB64, 'utf8');
    const bufB = Buffer.from(expectedSig, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return { valid: false, error: 'Firma de sesión adulterada o inválida' };
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) {
      return { valid: false, error: 'La sesión institucional ha expirado' };
    }
    return { valid: true, payload };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

/**
 * Genera un hash criptográfico robusto (Scrypt + Salt) para contraseñas de beneficiarios.
 */
function hashPassword(password) {
  if (!password || typeof password !== 'string') return '';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password.trim(), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Verifica una contraseña contra su hash Scrypt en tiempo constante.
 */
function verifyPassword(password, storedHash) {
  try {
    if (!password || !storedHash || !storedHash.includes(':')) return false;
    const [salt, key] = storedHash.split(':');
    const keyBuffer = Buffer.from(key, 'hex');
    const derivedKey = crypto.scryptSync(password.trim(), salt, 64);
    return keyBuffer.length === derivedKey.length && crypto.timingSafeEqual(keyBuffer, derivedKey);
  } catch (e) {
    return false;
  }
}

module.exports = {
  resolveSecret,
  generateP256KeyPair,
  generateNonce,
  generateWebAuthnChallenge,
  canonicalizePayload,
  signOfflinePayload,
  verifyOfflineSignature,
  generateWebhookHmac,
  verifyWebhookHmac,
  generateMagicLinkToken,
  verifyMagicLinkToken,
  generateDelegationToken,
  verifyDelegationToken,
  generateSessionToken,
  verifySessionToken,
  generateMfaChallengeToken,
  verifyMfaChallengeToken,
  simulateCryptographicDelay,
  hashPassword,
  verifyPassword
};

