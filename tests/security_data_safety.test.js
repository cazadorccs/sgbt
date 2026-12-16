const assert = require('assert');
const Database = require('better-sqlite3');
const { sanitizeObject } = require('../backend/services/input_sanitizer.service');
const {
  getPayrollWebhookSecret,
  isDemoSignatureAllowed,
  verifyPayrollSignature
} = require('../backend/services/payroll_webhook_security.service');
const { createScopedIdempotencyKey } = require('../backend/services/idempotency_key.service');
const { syncRemoteDeliveries } = require('../backend/services/delivery_hydration.service');
const { getAllowedOrigins, isAllowedOrigin } = require('../backend/services/origin_policy.service');
const { sanitizeEndpoint, sanitizePayload } = require('../backend/services/audit_redaction.service');
const { resolveSecret } = require('../backend/crypto-utils');
const {
  encryptFingerprintTemplate,
  decryptFingerprintTemplate
} = require('../backend/services/fingerprint_crypto.service');

function test(name, fn) {
  try {
    fn();
    console.log(`✅ ${name}`);
  } catch (error) {
    console.error(`❌ ${name}: ${error.message}`);
    throw error;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`✅ ${name}`);
  } catch (error) {
    console.error(`❌ ${name}: ${error.message}`);
    throw error;
  }
}

test('sanitiza strings anidadas sin alterar campos de credenciales', () => {
  const result = sanitizeObject({
    worker: { name: '<script>alert(1)</script><b>Alex</b>' },
    password: '<keep-as-secret>'
  });
  assert.ok(!result.worker.name.includes('<script'));
  assert.ok(result.worker.name.includes('Alex'));
  assert.strictEqual(result.password, '<keep-as-secret>');
});

test('solo acepta la firma demo de nómina bajo NODE_ENV=test', () => {
  assert.strictEqual(
    isDemoSignatureAllowed('sha256=test_signature_for_local_demo', { NODE_ENV: 'test' }),
    true
  );
  assert.strictEqual(
    isDemoSignatureAllowed('sha256=test_signature_for_local_demo', { NODE_ENV: 'production' }),
    false
  );
});

test('producción exige un secreto de webhook y verifica HMAC válido', () => {
  assert.throws(
    () => getPayrollWebhookSecret({ NODE_ENV: 'production' }),
    /PAYROLL_WEBHOOK_SECRET/
  );
  const env = {
    NODE_ENV: 'production',
    PAYROLL_WEBHOOK_SECRET: 'a'.repeat(48)
  };
  const body = '{"event_id":"event-1"}';
  const secret = getPayrollWebhookSecret(env);
  const signature = require('crypto').createHmac('sha256', secret).update(body).digest('hex');
  assert.strictEqual(verifyPayrollSignature(body, `sha256=${signature}`, env), true);
  assert.strictEqual(verifyPayrollSignature(body, 'sha256=incorrect', env), false);
});

test('la firma de sesión no se deriva de la clave pública de Supabase en producción', () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    SESSION_JWT_SECRET: process.env.SESSION_JWT_SECRET,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SESSION_SECRET_SEED: process.env.SESSION_SECRET_SEED
  };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.SESSION_JWT_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SESSION_SECRET_SEED;
    process.env.SUPABASE_ANON_KEY = 'public-anon-key';
    assert.throws(
      () => resolveSecret('SESSION_JWT_SECRET', 'MIPPCI_SESSION'),
      /SESSION_JWT_SECRET/
    );
    const configured = 'session-secret-'.padEnd(40, 'x');
    process.env.SESSION_JWT_SECRET = configured;
    assert.strictEqual(
      resolveSecret('SESSION_JWT_SECRET', 'MIPPCI_SESSION'),
      configured
    );
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('las claves idempotentes quedan aisladas por principal, método y ruta', () => {
  const base = {
    key: 'same-client-key',
    userId: 'worker-1',
    role: 'operator',
    scope: 'beneficiary',
    method: 'POST',
    path: '/api/v1/manual-dispatch/deliver'
  };
  const scoped = createScopedIdempotencyKey(base);
  assert.strictEqual(createScopedIdempotencyKey(base), scoped);
  assert.notStrictEqual(
    createScopedIdempotencyKey({ ...base, path: '/api/v1/admin/workers/batch' }),
    scoped
  );
  assert.notStrictEqual(
    createScopedIdempotencyKey({ ...base, userId: 'worker-2' }),
    scoped
  );
  assert.notStrictEqual(
    createScopedIdempotencyKey({ ...base, method: 'PUT' }),
    scoped
  );
});

test('CORS acepta solo los orígenes configurados exactos', () => {
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://admin.example.gov'
  };
  const origins = getAllowedOrigins(env);
  assert.strictEqual(isAllowedOrigin('https://admin.example.gov', origins, env), true);
  assert.strictEqual(isAllowedOrigin('https://sgbt.mippci.gob.ve', origins, env), true);
  assert.strictEqual(isAllowedOrigin('https://evil-admin.example.gov', origins, env), false);
  assert.strictEqual(isAllowedOrigin('https://sgbt-bice.vercel.app', origins, env), false);
  assert.strictEqual(isAllowedOrigin('https://attacker.vercel.app', origins, env), false);
});

test('las bitácoras redactan tokens en URL y campos personales del payload', () => {
  const safeEndpoint = sanitizeEndpoint('/api/export?format=csv&session_token=do-not-log');
  assert.ok(!safeEndpoint.includes('do-not-log'));
  assert.ok(safeEndpoint.includes('format=csv'));
  const payload = JSON.parse(sanitizePayload({
    document_id: 'V-12345678',
    full_name: 'Nombre Privado',
    session_token: 'do-not-log',
    success: true
  }));
  assert.strictEqual(payload.document_id, '[REDACTED]');
  assert.strictEqual(payload.full_name, '[REDACTED]');
  assert.strictEqual(payload.session_token, '[REDACTED]');
  assert.strictEqual(payload.success, true);
});

test('la hidratación nunca elimina entregas locales por un snapshot incompleto o vacío', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE daily_entitlements (id TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE deliveries (
      id TEXT PRIMARY KEY,
      entitlement_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      distribution_point_id TEXT NOT NULL,
      delivered_by_user_id TEXT,
      verification_method TEXT,
      signature_proof TEXT,
      challenge_nonce TEXT,
      is_offline_sync INTEGER,
      delivered_at TEXT,
      campaign_id TEXT
    );
    INSERT INTO daily_entitlements (id, status) VALUES ('ent-existing', 'claimed');
    INSERT INTO deliveries (id, entitlement_id, worker_id, distribution_point_id)
      VALUES ('delivery-existing', 'ent-existing', 'worker-1', 'point-1');
  `);

  try {
    syncRemoteDeliveries(db, { ok: false, rows: [], error: new Error('network') });
    syncRemoteDeliveries(db, { ok: true, rows: [] });
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS count FROM deliveries').get().count, 1);
    assert.strictEqual(
      db.prepare('SELECT status FROM daily_entitlements WHERE id = ?').get('ent-existing').status,
      'claimed'
    );
  } finally {
    db.close();
  }
});

test('las plantillas biométricas se cifran y admiten lectura de datos legacy', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  const template = 'biometric-template-data';
  const encrypted = encryptFingerprintTemplate(template, key);
  assert.ok(encrypted.startsWith('enc:v1:'));
  assert.notStrictEqual(encrypted, template);
  assert.strictEqual(decryptFingerprintTemplate(encrypted, key), template);
  assert.strictEqual(decryptFingerprintTemplate(template, key), template);
  assert.throws(() => decryptFingerprintTemplate(encrypted, null), /FINGERPRINT_TEMPLATE_ENCRYPTION_KEY/);
});

(async () => {
  await asyncTest('la firma de prueba no autoriza webhooks de producción', async () => {
    assert.strictEqual(
      verifyPayrollSignature('payload', 'sha256=test_signature_for_local_demo', {
        NODE_ENV: 'production',
        PAYROLL_WEBHOOK_SECRET: 'b'.repeat(48)
      }),
      false
    );
  });
})().catch(error => {
  process.exitCode = 1;
});
