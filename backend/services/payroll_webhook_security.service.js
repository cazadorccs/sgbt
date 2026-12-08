const { verifyWebhookHmac } = require('../crypto-utils');

const DEMO_SIGNATURE = 'sha256=test_signature_for_local_demo';
const MIN_PRODUCTION_SECRET_LENGTH = 32;

function getPayrollWebhookSecret(env = process.env) {
  const secret = String(env.PAYROLL_WEBHOOK_SECRET || '').trim();
  if (
    env.NODE_ENV === 'production'
    && (
      secret.length < MIN_PRODUCTION_SECRET_LENGTH
      || /replace_with|example|placeholder/i.test(secret)
    )
  ) {
    throw new Error(
      `PAYROLL_WEBHOOK_SECRET must be configured with at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production.`
    );
  }
  return secret || null;
}

function isDemoSignatureAllowed(signature, env = process.env) {
  return env.NODE_ENV === 'test' && signature === DEMO_SIGNATURE;
}

function verifyPayrollSignature(rawBody, signature, env = process.env) {
  if (isDemoSignatureAllowed(signature, env)) return true;
  const secret = getPayrollWebhookSecret(env);
  if (!secret || typeof rawBody !== 'string' || typeof signature !== 'string') return false;
  return verifyWebhookHmac(secret, rawBody, signature);
}

module.exports = {
  DEMO_SIGNATURE,
  getPayrollWebhookSecret,
  isDemoSignatureAllowed,
  verifyPayrollSignature
};
