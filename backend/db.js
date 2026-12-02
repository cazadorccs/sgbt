// ============================================================================
// BASE DE DATOS MULTI-ENTORNO (LOCAL / SERVERLESS / VERCEL / SUPABASE)
// Soporta better-sqlite3 nativo de alto rendimiento y motor WebAssembly (sql.js)
// para compatibilidad 100% con Vercel Serverless Functions sin compilación C++
// ============================================================================

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { generateP256KeyPair } = require('./crypto-utils');

let _productionSeed = null;
function getProductionSeed() {
  if (_productionSeed) return _productionSeed;
  try {
    _productionSeed = require('./production_seed.json');
  } catch (e) {
    console.warn('[DB] production_seed.json no disponible:', e.message);
  }
  return _productionSeed;
}

const isVercel = Boolean(process.env.VERCEL);
const DB_PATH = isVercel 
  ? path.join('/tmp', 'combos_platform.sqlite') 
  : path.join(__dirname, 'combos_platform.sqlite');

let rawDb = null;
let isWasmMode = false;
let readyResolve;
const readyPromise = new Promise((resolve) => {
  readyResolve = resolve;
});

let cloudHydrationResolve;
const cloudHydrationPromise = new Promise((resolve) => {
  cloudHydrationResolve = resolve;
});

// Simulador de Enclave Seguro de Dispositivos Móviles (Keystore / Titan M2)
const secureEnclaveSimulator = new Map();

// Interfaz universal de Base de Datos compatible con better-sqlite3 y sql.js
const db = {
  prepare(sql) {
    if (!isWasmMode && rawDb) {
      return rawDb.prepare(sql);
    }

    return {
      get(...params) {
        if (!rawDb) return undefined;
        const flat = params.flat();
        const stmt = rawDb.prepare(sql);
        try {
          if (flat.length > 0) stmt.bind(flat);
          if (stmt.step()) {
            return stmt.getAsObject();
          }
          return undefined;
        } finally {
          stmt.free();
        }
      },
      all(...params) {
        if (!rawDb) return [];
        const flat = params.flat();
        const stmt = rawDb.prepare(sql);
        const results = [];
        try {
          if (flat.length > 0) stmt.bind(flat);
          while (stmt.step()) {
            results.push(stmt.getAsObject());
          }
          return results;
        } finally {
          stmt.free();
        }
      },
      run(...params) {
        if (!rawDb) return { changes: 0, lastInsertRowid: 0 };
        const flat = params.flat();
        if (flat.length > 0) {
          rawDb.run(sql, flat);
        } else {
          rawDb.run(sql);
        }
        const changes = rawDb.getRowsModified();
        let lastInsertRowid = 0;
        if (/^\s*INSERT\b/i.test(sql)) {
          try {
            const res = rawDb.exec('SELECT last_insert_rowid() as id');
            if (res.length && res[0].values.length) {
              lastInsertRowid = res[0].values[0][0];
            }
          } catch (e) {}
        }

        // Persistir copia en /tmp en Vercel (programada de forma debounced para no bloquear el CPU)
        if (isVercel && rawDb) {
          scheduleVercelPersist();
        }

        return { changes, lastInsertRowid };
      }
    };
  },
  exec(sql) {
    if (!isWasmMode && rawDb) {
      return rawDb.exec(sql);
    }
    if (rawDb) {
      rawDb.exec(sql);
    }
  },
  pragma(str) {
    if (!isWasmMode && rawDb) {
      return rawDb.pragma(str);
    }
    if (rawDb) {
      try { rawDb.exec('PRAGMA ' + str); } catch (e) {}
    }
  },
  transaction(fn) {
    if (!isWasmMode && rawDb) {
      return rawDb.transaction(fn);
    }
    return (...args) => {
      let inTx = false;
      try {
        rawDb.run('BEGIN TRANSACTION;');
        inTx = true;
      } catch (e) {}

      try {
        const res = fn(...args);
        if (inTx) {
          try {
            rawDb.run('COMMIT;');
            if (isVercel && rawDb) {
              scheduleVercelPersist();
            }
          } catch (commitErr) {
            console.warn('[DB WASM TRANSACTION WARNING]', commitErr.message);
          }
        }
        return res;
      } catch (err) {
        if (inTx) {
          try { rawDb.run('ROLLBACK;'); } catch (rbErr) {}
        }
        throw err;
      }
    };
  }
};

let vercelPersistTimer = null;
function scheduleVercelPersist() {
  if (!isVercel || !rawDb) return;
  if (vercelPersistTimer) return;
  vercelPersistTimer = setTimeout(() => {
    vercelPersistTimer = null;
    try {
      const data = rawDb.export();
      fs.writeFileSync(DB_PATH, Buffer.from(data));
    } catch (e) {}
  }, 1000);
}

// Inicializar tablas
function initializeDatabase() {
  db.exec(`
    -- 1. DEPARTAMENTOS
    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      cost_center TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 2. TRABAJADORES (BENEFICIARIOS / SUPERVISORES / OPERADORES)
    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      document_id TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      shift TEXT NOT NULL DEFAULT 'jornada_continua',
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'suspended', 'terminated'
      worker_type TEXT NOT NULL DEFAULT 'activo', -- 'activo', 'jubilado', 'pensionado', 'contratado'
      role TEXT NOT NULL DEFAULT 'worker',   -- 'worker', 'operator', 'supervisor', 'admin'
      has_smartphone INTEGER NOT NULL DEFAULT 1,
      contingency_reason TEXT,
      phone_number TEXT,
      avatar_url TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- OPERADORES DEL PUESTO DE SUPERVISIÓN Y DESPACHO MANUAL
    -- Tabla independiente: NO se sincroniza con Supabase, por lo que persiste localmente.
    CREATE TABLE IF NOT EXISTS operadores_puesto_autorizados (
      id TEXT PRIMARY KEY,
      document_id TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      mesa TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'operator',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO operadores_puesto_autorizados (id, document_id, full_name, mesa, role, status) VALUES
      ('op-001', 'V-11111111', 'Operador Mesa 1', 'Mesa 1', 'operator', 'active'),
      ('op-002', 'V-22222222', 'Operador Mesa 2', 'Mesa 2', 'operator', 'active'),
      ('op-003', 'V-33333333', 'Operador Mesa 3', 'Mesa 3', 'operator', 'active'),
      ('op-004', 'V-26466743', 'Operador Mesa 4', 'Mesa 4', 'operator', 'active'),
      ('op-005', 'V-26497327', 'Operador Mesa 5', 'Mesa 5', 'operator', 'active'),
      ('op-006', 'V-18598974', 'Operador Mesa 6', 'Mesa 6', 'operator', 'active'),
      ('op-007', 'V-25516345', 'Operador Mesa 7', 'Mesa 7', 'operator', 'active'),
      ('op-008', 'V-12747357', 'GABRIEL ANTONIO CHIRINOS HERNANDEZ', 'Mesa 8', 'operator', 'active');
    UPDATE workers SET role = 'operator' WHERE document_id IN ('V-26466743', 'V-26497327', 'V-18598974', 'V-25516345', 'V-12747357');

    -- 3. CREDENCIALES PASSKEY (FIDO2 / WEBAUTHN - ECDSA P-256)
    CREATE TABLE IF NOT EXISTS passkey_credentials (
      id TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      credential_id TEXT UNIQUE NOT NULL,
      public_key TEXT NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0,
      device_name TEXT NOT NULL DEFAULT 'Dispositivo Móvil',
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'revoked'
      aaguid TEXT,
      enrolled_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_used_at TEXT
    );

    -- 3b. PLANTILLAS HUELLAS DACTILARES (ZK4500)
    CREATE TABLE IF NOT EXISTS fingerprint_templates (
      id TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      template_base64 TEXT NOT NULL,
      finger_index INTEGER NOT NULL DEFAULT 1,
      quality_score INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      enrolled_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_used_at TEXT,
      UNIQUE(worker_id, finger_index)
    );

    -- 4. TARJETAS FÍSICAS NFC / RFID
    CREATE TABLE IF NOT EXISTS nfc_cards (
      id TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      card_uid TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'revoked', 'lost'
      issued_by TEXT REFERENCES workers(id),
      issued_at TEXT DEFAULT CURRENT_TIMESTAMP,
      revoked_at TEXT
    );

    -- 5. CATÁLOGO DE COMBOS ALIMENTICIOS
    CREATE TABLE IF NOT EXISTS combos (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      category TEXT NOT NULL DEFAULT 'almuerzo', -- 'desayuno', 'almuerzo', 'cena', 'snack'
      calories INTEGER DEFAULT 650,
      dietary_info TEXT DEFAULT 'Estándar',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 6. PUNTOS DE DISTRIBUCIÓN (COMEDORES INDUSTRIALES)
    CREATE TABLE IF NOT EXISTS distribution_points (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      location_code TEXT UNIQUE NOT NULL,
      address TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 7. ASIGNACIONES DIARIAS (DAILY ENTITLEMENTS)
    CREATE TABLE IF NOT EXISTS daily_entitlements (
      id TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      combo_id TEXT NOT NULL REFERENCES combos(id) ON DELETE RESTRICT,
      valid_date TEXT NOT NULL,
      shift TEXT NOT NULL DEFAULT 'jornada_continua',
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'claimed', 'expired'
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      campaign_id TEXT REFERENCES delivery_campaigns(id),
      distribution_point_id TEXT REFERENCES distribution_points(id),
      UNIQUE (worker_id, valid_date, combo_id)
    );

    -- 8. REGISTRO DE ENTREGAS (DELIVERIES)
    CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY,
      entitlement_id TEXT NOT NULL REFERENCES daily_entitlements(id) ON DELETE RESTRICT,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE RESTRICT,
      distribution_point_id TEXT NOT NULL REFERENCES distribution_points(id) ON DELETE RESTRICT,
      delivered_by_user_id TEXT REFERENCES workers(id),
      verification_method TEXT NOT NULL DEFAULT 'passkey_qr', -- 'passkey_qr', 'nfc_card', 'supervisor_override'
      signature_proof TEXT,
      challenge_nonce TEXT,
      supervisor_id TEXT REFERENCES workers(id),
      override_reason TEXT,
      is_offline_sync INTEGER NOT NULL DEFAULT 0,
      delivered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- ========================================================================
    -- ÍNDICE ANTI-FRAUDE ESTRICTO (ANTI REPLAY ATTACK & NO DOBLE ENTREGA)
    -- ========================================================================
    CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_daily_claim 
    ON deliveries (worker_id, entitlement_id);

    -- 9. LOGS DE INGESTA DE NÓMINA (SFTP / WEBHOOKS)
    CREATE TABLE IF NOT EXISTS payroll_sync_logs (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      source TEXT NOT NULL,
      records_processed INTEGER NOT NULL DEFAULT 0,
      records_failed INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'success',
      details TEXT,
      executed_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- TRIGGER: Actualizar daily_entitlements a 'claimed' al insertar en deliveries
    CREATE TRIGGER IF NOT EXISTS trg_mark_entitlement_claimed
    AFTER INSERT ON deliveries
    BEGIN
      UPDATE daily_entitlements
      SET status = 'claimed'
      WHERE id = NEW.entitlement_id;
    END;

    -- 10. CONFIGURACIÓN INSTITUCIONAL DE MARCA BLANCA / TENANT GUBERNAMENTAL
    CREATE TABLE IF NOT EXISTS tenant_settings (
      id TEXT PRIMARY KEY DEFAULT 'current_tenant',
      entity_name TEXT NOT NULL DEFAULT 'Sistema de Gestión de Beneficios para los Trabajadores',
      entity_short_name TEXT NOT NULL DEFAULT 'MIPPCI',
      slogan TEXT NOT NULL DEFAULT 'Bienestar y Soberanía Alimentaria Institucional',
      logo_url TEXT,
      primary_color TEXT DEFAULT '#0284c7',
      secondary_color TEXT DEFAULT '#0ea5e9',
      is_initialized INTEGER DEFAULT 1,
      is_demo_mode INTEGER DEFAULT 0,
      supervisor_qr_mode INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 11. PLANIFICACIÓN DE JORNADAS DE DESPACHO (CAMPAIGNS)
    CREATE TABLE IF NOT EXISTS delivery_campaigns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      combo_id TEXT REFERENCES combos(id) ON DELETE SET NULL,
      target_group TEXT NOT NULL DEFAULT 'all', -- 'all', 'activo', 'jubilado', 'contratado', o departamento
      distribution_point_id TEXT REFERENCES distribution_points(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'programada', -- 'programada', 'en_curso', 'finalizada', 'cancelada'
      notification_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 11.1 VINCULACIÓN MULTI-COMBO POR JORNADA
    CREATE TABLE IF NOT EXISTS campaign_combos (
      campaign_id TEXT NOT NULL REFERENCES delivery_campaigns(id) ON DELETE CASCADE,
      combo_id TEXT NOT NULL REFERENCES combos(id) ON DELETE CASCADE,
      distribution_point_id TEXT REFERENCES distribution_points(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (campaign_id, combo_id)
    );
    CREATE INDEX IF NOT EXISTS idx_campaign_combos_camp ON campaign_combos(campaign_id);

    -- 12. NOTIFICACIONES DEL SISTEMA (IN-APP & WEB PUSH)
    CREATE TABLE IF NOT EXISTS system_notifications (
      id TEXT PRIMARY KEY,
      campaign_id TEXT REFERENCES delivery_campaigns(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      target_group TEXT NOT NULL DEFAULT 'all',
      notification_type TEXT NOT NULL DEFAULT 'jornada', -- 'jornada', 'alerta', 'recordatorio'
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 12B. SUSCRIPCIONES WEB PUSH (VAPID / SERVICE WORKER EN SEGUNDO PLANO)
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      worker_id TEXT REFERENCES workers(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_push_sub_worker ON push_subscriptions(worker_id);
    CREATE INDEX IF NOT EXISTS idx_push_sub_endpoint ON push_subscriptions(endpoint);

    -- 13. LISTA NEGRA / REVOCACIÓN DE SESIONES (TOKEN BLACKLIST / LOGOUT)
    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,
      revoked_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens(expires_at);

    -- 14. CANDADO ESTRICTO DE DISPOSITIVO (AMARRE HARDWARE & ANTI-PRÉSTAMO DE TELÉFONOS)
    CREATE TABLE IF NOT EXISTS device_locks (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      valid_date TEXT NOT NULL,
      claim_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'completed', 'released'
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT,
      released_at TEXT,
      released_by TEXT REFERENCES workers(id),
      release_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_device_locks_active ON device_locks(device_id, status);
    CREATE INDEX IF NOT EXISTS idx_device_locks_worker ON device_locks(worker_id, status);
    CREATE INDEX IF NOT EXISTS idx_device_locks_date ON device_locks(valid_date, status);

    -- 15. ÓRDENES DE DESPACHO MASIVO POR DEPARTAMENTO / LOTE INSTITUCIONAL (FASE 4)
    CREATE TABLE IF NOT EXISTS department_batch_orders (
      id TEXT PRIMARY KEY,
      order_number TEXT UNIQUE NOT NULL,
      department_id TEXT NOT NULL REFERENCES departments(id),
      combo_id TEXT REFERENCES combos(id),
      total_beneficiaries INTEGER NOT NULL,
      total_combos INTEGER NOT NULL,
      total_weight_kg REAL DEFAULT 0,
      delegate_name TEXT NOT NULL,
      delegate_document_id TEXT NOT NULL,
      delegate_phone TEXT,
      delegate_claim_token TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending_review', -- 'pending_review', 'approved', 'rejected', 'dispatched'
      requested_by TEXT REFERENCES workers(id),
      requested_at TEXT DEFAULT CURRENT_TIMESTAMP,
      reviewed_by TEXT REFERENCES workers(id),
      reviewed_at TEXT,
      review_notes TEXT,
      dispatched_by TEXT REFERENCES workers(id),
      dispatched_at TEXT,
      digital_acta_hash TEXT,
      digital_acta_data TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_batch_orders_dept ON department_batch_orders(department_id, status);
    CREATE INDEX IF NOT EXISTS idx_batch_orders_status ON department_batch_orders(status);
    CREATE INDEX IF NOT EXISTS idx_batch_orders_token ON department_batch_orders(delegate_claim_token);

    -- 16. ACTAS MINISTERIALES DE CIERRE Y AUDITORÍA INSTITUCIONAL (FASE 5)
    CREATE TABLE IF NOT EXISTS ministerial_actas (
      id TEXT PRIMARY KEY,
      acta_number TEXT UNIQUE NOT NULL,
      acta_type TEXT NOT NULL DEFAULT 'cierre_censo_y_despacho',
      title TEXT NOT NULL,
      institution TEXT NOT NULL,
      campaign_date TEXT NOT NULL,
      census_cutoff_date TEXT NOT NULL,
      total_workers_census INTEGER NOT NULL,
      total_formalized INTEGER NOT NULL,
      total_rezagados INTEGER NOT NULL,
      formalization_pct REAL NOT NULL,
      total_combos_assigned INTEGER NOT NULL,
      total_gross_weight_tons REAL NOT NULL,
      passkey_adoption_pct REAL NOT NULL,
      security_incidents_blocked INTEGER NOT NULL DEFAULT 0,
      digital_acta_hash TEXT NOT NULL,
      digital_acta_data TEXT NOT NULL,
      generated_by TEXT REFERENCES workers(id),
      generated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      signatories TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ministerial_actas_date ON ministerial_actas(campaign_date);
    CREATE INDEX IF NOT EXISTS idx_ministerial_actas_hash ON ministerial_actas(digital_acta_hash);

    -- 17. AUTENTICACIÓN MULTIFACTOR (MFA / 2FA - TOTP RFC 6238 & BACKUP CODES)
    CREATE TABLE IF NOT EXISTS user_mfa (
      worker_id TEXT PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
      mfa_enabled INTEGER NOT NULL DEFAULT 0,
      totp_secret TEXT,
      backup_codes TEXT,
      enrolled_at TEXT,
      last_used_at TEXT
    );

    -- 18. SESIONES INSTITUCIONALES POR DISPOSITIVO (DEVICE-BOUND SESSIONS)
    CREATE TABLE IF NOT EXISTS user_device_sessions (
      id TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      device_name TEXT,
      ip_address TEXT,
      user_agent TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_active_at TEXT DEFAULT CURRENT_TIMESTAMP,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_device_sessions_worker ON user_device_sessions(worker_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_device_sessions_dev ON user_device_sessions(device_id, is_active);

    -- 19. SEGURIDAD Y CONTROL DE FUERZA BRUTA / ACCOUNT LOCKOUT
    CREATE TABLE IF NOT EXISTS login_security_tracker (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      first_failed_at INTEGER,
      last_failed_at INTEGER,
      locked_until INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_login_tracker_lookup ON login_security_tracker(identifier, ip_address);
  `);

  // Migraciones automáticas seguras de columnas opcionales en tablas existentes
  try { db.exec("ALTER TABLE workers ADD COLUMN ente TEXT DEFAULT 'MIPPCI'"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN job_title TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN hire_date TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN items_detail TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN icon TEXT DEFAULT '🍱'"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN mesa_number INTEGER DEFAULT 1"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN mesa_name TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN conservation TEXT DEFAULT 'Ambiente'"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN target_qty TEXT DEFAULT '1'"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN weight_kg REAL DEFAULT 14.0"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN stock INTEGER DEFAULT 5000"); } catch (e) {}
  try { db.exec("ALTER TABLE combos ADD COLUMN campaign_id TEXT REFERENCES delivery_campaigns(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE deliveries ADD COLUMN campaign_id TEXT REFERENCES delivery_campaigns(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE deliveries ADD COLUMN batch_order_id TEXT REFERENCES department_batch_orders(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE daily_entitlements ADD COLUMN campaign_id TEXT REFERENCES delivery_campaigns(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE daily_entitlements ADD COLUMN distribution_point_id TEXT REFERENCES distribution_points(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE campaign_combos ADD COLUMN distribution_point_id TEXT REFERENCES distribution_points(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE daily_entitlements ADD COLUMN batch_order_id TEXT REFERENCES department_batch_orders(id)"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN is_initialized INTEGER DEFAULT 1"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN dispatch_mode TEXT DEFAULT 'total'"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN is_demo_mode INTEGER DEFAULT 0"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN supervisor_qr_mode INTEGER DEFAULT 0"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN is_census_locked INTEGER DEFAULT 0"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN census_cutoff_date TEXT DEFAULT '2026-11-22T23:59:59'"); } catch (e) {}
  try {
    db.exec(`
      UPDATE tenant_settings
      SET census_cutoff_date = '2026-11-22T23:59:59'
      WHERE census_cutoff_date IS NULL OR census_cutoff_date = '2026-11-12T23:59:59';
    `);
  } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN census_locked_at TEXT"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN census_locked_by TEXT"); } catch (e) {}
  try { db.exec("ALTER TABLE tenant_settings ADD COLUMN census_lock_reason TEXT"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN enrollment_status TEXT DEFAULT 'precargado'"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN password_hash TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN admin_pin_hash TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN bound_device_id TEXT DEFAULT ''"); } catch (e) {}
  try { db.exec("ALTER TABLE workers ADD COLUMN enrolled_at TEXT"); } catch (e) {}

  // Actualizar trabajadores con credenciales activas o contraseñas configuradas a 'registrado'
  try {
    db.exec(`
      UPDATE workers 
      SET enrollment_status = 'registrado' 
      WHERE (id IN (SELECT worker_id FROM passkey_credentials WHERE status = 'active') 
         OR (password_hash IS NOT NULL AND TRIM(password_hash) != ''))
        AND (enrollment_status IS NULL OR enrollment_status = 'precargado');

      UPDATE workers
      SET enrollment_status = 'precargado'
      WHERE id NOT IN (SELECT worker_id FROM passkey_credentials WHERE status = 'active')
        AND (password_hash IS NULL OR TRIM(password_hash) = '')
        AND enrollment_status = 'registrado';
    `);
  } catch (e) {}

  // Migración automática de daily_entitlements a UNIQUE (worker_id, valid_date, combo_id)
  try {
    const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='daily_entitlements'").get()?.sql || '';
    if (tableSql && tableSql.includes('UNIQUE (worker_id, valid_date, shift)')) {
      db.exec("PRAGMA foreign_keys = OFF;");
      db.exec("DROP TRIGGER IF EXISTS trg_mark_entitlement_claimed;");
      db.exec(`
        CREATE TABLE IF NOT EXISTS daily_entitlements_v2 (
          id TEXT PRIMARY KEY,
          worker_id TEXT NOT NULL,
          combo_id TEXT NOT NULL,
          valid_date TEXT NOT NULL,
          shift TEXT NOT NULL DEFAULT 'jornada_continua',
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP,
          campaign_id TEXT,
          UNIQUE (worker_id, valid_date, combo_id)
        );
      `);
      db.exec("INSERT OR IGNORE INTO daily_entitlements_v2 SELECT id, worker_id, combo_id, valid_date, shift, status, created_at, campaign_id FROM daily_entitlements;");
      db.exec("DROP TABLE daily_entitlements;");
      db.exec("ALTER TABLE daily_entitlements_v2 RENAME TO daily_entitlements;");
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_mark_entitlement_claimed
        AFTER INSERT ON deliveries
        BEGIN
          UPDATE daily_entitlements
          SET status = 'claimed'
          WHERE id = NEW.entitlement_id;
        END;
      `);
      db.exec("PRAGMA foreign_keys = ON;");
    }
  } catch (migErr) {
    console.warn('[DB MIGRATION WARNING] daily_entitlements unique migration:', migErr.message);
  }

  // Índices de alto rendimiento para búsquedas instantáneas, filtros y login (<1ms)
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_workers_document_id ON workers(document_id);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_workers_full_name ON workers(full_name);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_workers_status ON workers(status);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_workers_ente ON workers(ente);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_workers_department ON workers(department_id);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_deliveries_delivered_at ON deliveries(delivered_at);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_daily_entitlements_worker_date ON daily_entitlements(worker_id, valid_date);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_daily_entitlements_combo ON daily_entitlements(combo_id);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_passkey_credentials_worker ON passkey_credentials(worker_id, status);"); } catch (e) {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_nfc_cards_worker ON nfc_cards(worker_id, status);"); } catch (e) {}

  // Actualizar pesos estimados de combos por categoría
  try {
    db.prepare("UPDATE combos SET weight_kg = 14.5 WHERE (category = 'almuerzo' OR category = 'bolsa_viveres') AND (weight_kg IS NULL OR weight_kg = 0 OR weight_kg = 14.0)").run();
    db.prepare("UPDATE combos SET weight_kg = 5.2 WHERE category = 'combo_higienico' AND (weight_kg IS NULL OR weight_kg = 0 OR weight_kg = 14.0)").run();
    db.prepare("UPDATE combos SET weight_kg = 8.0 WHERE category = 'proteico' AND (weight_kg IS NULL OR weight_kg = 0 OR weight_kg = 14.0)").run();
    db.prepare("UPDATE combos SET weight_kg = 3.5 WHERE category = 'utiles_escolares' AND (weight_kg IS NULL OR weight_kg = 0 OR weight_kg = 14.0)").run();
    
    // Configuración oficial: Combos separados de Higiene Personal y Limpieza
    db.prepare(`
      UPDATE combos 
      SET name = 'Combo de Higiene Personal',
          description = 'Kit de higiene personal (4 artículos esenciales)',
          items_detail = '4 artículos: 4 Jabones de Tocador, 1 Crema Dental, 1 Champú, 4 Rollos de Papel Higiénico',
          mesa_name = 'Mesa 2 - Higiene y Aseo Personal',
          icon = '🧼',
          is_active = 1
      WHERE id = '3df50537-3333-4fce-8bdc-f4ecbb567adf'
    `).run();

    db.prepare(`
      UPDATE combos 
      SET name = 'Combo de Limpieza',
          description = 'Kit de artículos de limpieza y desinfección del hogar',
          items_detail = 'Artículos de limpieza: 1 Detergente en Polvo (1kg), 1 Jabón Lavaplatos, Desinfectante y Cloro',
          mesa_name = 'Mesa 4 - Artículos de Limpieza',
          icon = '🧹',
          is_active = 1
      WHERE id = '2e39c4a5-0611-4a03-b10c-08ef7e270684'
    `).run();

    db.prepare(`
      UPDATE combos 
      SET icon = '🍗',
          mesa_name = 'Mesa 2 - Charcutería / Proteína'
      WHERE id = 'c1a2b3c4-1111-2222-3333-444455557777'
    `).run();
  } catch (e) {}

  // Regla de Integridad y Normalización Institucional: Estandarizar todas las Cédulas al formato canónico V-XXXXXXXX
  try {
    db.prepare("UPDATE workers SET document_id = 'V-' || document_id WHERE document_id GLOB '[0-9]*'").run();
    db.prepare("UPDATE workers SET email = 'Sfranco@mippci.gob.ve' WHERE document_id IN ('13537582', 'V-13537582')").run();
  } catch (e) {}

  // Inicializar tenant_settings por defecto si está vacío
  const tenantExists = db.prepare("SELECT COUNT(*) as count FROM tenant_settings WHERE id = 'current_tenant'").get();
  if (tenantExists.count === 0) {
    const prodSeed = getProductionSeed();
    const defaultTenant = (prodSeed && prodSeed.tenant_settings && prodSeed.tenant_settings[0]) || {
      entity_name: 'Sistema de Gestión de Beneficios para los Trabajadores',
      entity_short_name: 'MIPPCI',
      slogan: 'Bienestar y Soberanía Alimentaria Institucional',
      logo_url: '',
      primary_color: '#0284c7',
      secondary_color: '#0ea5e9',
      is_initialized: 1,
      is_demo_mode: 0
    };
    db.prepare(`
      INSERT INTO tenant_settings (id, entity_name, entity_short_name, slogan, logo_url, primary_color, secondary_color, is_initialized, is_demo_mode)
      VALUES ('current_tenant', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      defaultTenant.entity_name,
      defaultTenant.entity_short_name,
      defaultTenant.slogan,
      defaultTenant.logo_url || '',
      defaultTenant.primary_color || '#0284c7',
      defaultTenant.secondary_color || '#0ea5e9',
      defaultTenant.is_initialized !== undefined ? defaultTenant.is_initialized : 1,
      defaultTenant.is_demo_mode !== undefined ? defaultTenant.is_demo_mode : 0
    );
  }

  // Garantizar título institucional canónico oficial en tenant_settings
  try {
    db.prepare("UPDATE tenant_settings SET entity_name = 'Sistema de Gestión de Beneficios para los Trabajadores' WHERE id = 'current_tenant'").run();
  } catch (e) {}

  // Inicializar una campaña fija institucional ÚNICAMENTE si la tabla está absolutamente vacía y sin nube
  const totalCampaigns = db.prepare("SELECT count(*) as count FROM delivery_campaigns").get().count;
  if (totalCampaigns === 0) {
    let isSbConfigured = false;
    try {
      const { isSupabaseConfigured } = require('./supabase');
      isSbConfigured = isSupabaseConfigured();
    } catch (e) {}
    if (!isSbConfigured) {
      const campId = '51f3c32c-3b68-40f6-97ed-37f7c8e9441b';
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];
    const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const endOfMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;
    const comboViveres = 'c1a2b3c4-1111-2222-3333-444455556666';
    const firstPoint = db.prepare("SELECT id FROM distribution_points WHERE location_code = 'ALM-MIPPCI' LIMIT 1").get()
      || db.prepare("SELECT id FROM distribution_points LIMIT 1").get();
    const pointId = firstPoint ? firstPoint.id : null;

    db.prepare(`
      INSERT OR IGNORE INTO delivery_campaigns (id, name, description, start_date, end_date, combo_id, target_group, distribution_point_id, status, notification_sent)
      VALUES (?, 'Gran Jornada Integral de Víveres y Proteína - Mes en Curso', 'Despacho institucional para todo el personal activo y jubilado en Almacén Central', ?, ?, ?, 'all', ?, 'en_curso', 1)
    `).run(campId, todayStr, endOfMonthStr, comboViveres, pointId);

    // Notificación inicial de la jornada
    db.prepare(`
      INSERT OR IGNORE INTO system_notifications (id, campaign_id, title, message, target_group, notification_type)
      VALUES (?, ?, '📢 ¡Jornada de Despacho Activa!', 'Se encuentra activo el despacho de tu Bolsa de Víveres y Proteína en el Almacén Central. Recuerda presentar tu código QR biométrico o documento.', 'all', 'jornada')
    `).run(crypto.randomUUID(), campId);
    }
  }

  // Regla de Exclusividad: Garantizar que no hayan 2 o más jornadas activas al mismo tiempo
  try {
    // Purgar duplicados huérfanos sin entregas
    db.prepare("DELETE FROM delivery_campaigns WHERE id IN ('00b0edff-a9db-4dcf-84fa-25b9cea1ae9b', '725f2015-ec78-4b2d-a601-e85c31153321')").run();

    const activeCamps = db.prepare("SELECT id FROM delivery_campaigns WHERE status = 'en_curso' ORDER BY created_at DESC, id DESC").all();
    if (activeCamps.length > 1) {
      // Priorizar la campaña fija institucional '51f3c32c-3b68-40f6-97ed-37f7c8e9441b' si está en el grupo
      const mainActive = activeCamps.find(c => c.id === '51f3c32c-3b68-40f6-97ed-37f7c8e9441b') || activeCamps[0];
      db.prepare("UPDATE delivery_campaigns SET status = 'suspendida' WHERE status = 'en_curso' AND id != ?").run(mainActive.id);
    }

    // Regla de Integridad de Fechas: Campañas futuras (start_date > now) deben estar en estado 'programada', nunca 'en_curso'
    db.prepare("UPDATE delivery_campaigns SET status = 'programada' WHERE status = 'en_curso' AND date(start_date) > date('now')").run();
  } catch (e) {
    console.warn('[DB INIT] Ajuste de jornadas activas:', e.message);
  }

  // Actualizar detalle de rubros para los cuatro combos institucionales
  try {
    db.prepare(`
      UPDATE combos 
      SET items_detail = '4 kg Harina de Maíz Precocida, 2 kg Arroz Blanco, 2 kg Pasta Larga, 1 Lt Aceite Vegetal, 1 kg Azúcar, 1 kg Granos Negros (Caraotas), 2 Latas de Sardinas en Aceite',
          icon = '🌾',
          weight_kg = 14.5,
          is_active = 1
      WHERE category = 'bolsa_viveres' OR category = 'almuerzo' OR id = 'c1a2b3c4-1111-2222-3333-444455556666'
    `).run();

    db.prepare(`
      UPDATE combos 
      SET items_detail = '4 artículos esenciales: 4 Jabones de Tocador, 1 Crema Dental (100ml), 1 Champú Familiar (400ml), 4 Rollos de Papel Higiénico',
          icon = '🧼',
          weight_kg = 5.2,
          is_active = 1
      WHERE id = '3df50537-3333-4fce-8bdc-f4ecbb567adf' OR (name LIKE '%Higiene%' AND name NOT LIKE '%Limpieza%')
    `).run();

    db.prepare(`
      UPDATE combos 
      SET items_detail = 'Artículos de limpieza: 1 Detergente en Polvo (1kg), 1 Jabón Lavaplatos en Crema (500g), 1 Desinfectante Multiuso (1 Lt), 1 Cloro Concentrado (1 Lt)',
          icon = '🧹',
          weight_kg = 5.2,
          is_active = 1
      WHERE id = '2e39c4a5-0611-4a03-b10c-08ef7e270684' OR name LIKE '%Limpieza%'
    `).run();

    db.prepare(`
      UPDATE combos 
      SET items_detail = 'Cadena de frío: 1 Pieza Queso Blanco Semiduro (1.2 kg), 1 Jamón de Espalda Cocido (1.0 kg), 1 Mortadela Especial (1.0 kg), 1 Paquete de Salchichas (500g)',
          icon = '🧀',
          weight_kg = 3.7,
          is_active = 1
      WHERE id = 'c1a2b3c4-1111-2222-3333-444455557777' OR name LIKE '%Charcuter%'
    `).run();

    // Sincronizar combos de la jornada activa (asegurar su combo_id respectivo en campaign_combos)
    const activeCamp = db.prepare("SELECT id, combo_id FROM delivery_campaigns WHERE status = 'en_curso' LIMIT 1").get();
    if (activeCamp) {
      const campCombosCount = db.prepare("SELECT COUNT(*) as c FROM campaign_combos WHERE campaign_id = ?").get(activeCamp.id)?.c || 0;
      if (campCombosCount === 0 && activeCamp.combo_id) {
        db.prepare("INSERT OR IGNORE INTO campaign_combos (campaign_id, combo_id) VALUES (?, ?)").run(activeCamp.id, activeCamp.combo_id);
      }
    }

    // Garantizar asignaciones para los combos de la jornada activa para hoy (en bloque atómico)
    const today = new Date().toISOString().split('T')[0];
    const entCount = db.prepare("SELECT COUNT(*) as c FROM daily_entitlements WHERE valid_date = ?").get()?.c || 0;
    if (entCount === 0) {
      const allWorkers = db.prepare("SELECT id FROM workers WHERE status = 'active'").all();
      let assignedCombos = [];
      if (activeCamp) {
        assignedCombos = db.prepare(`
          SELECT cb.id FROM campaign_combos cc
          JOIN combos cb ON cc.combo_id = cb.id
          WHERE cc.campaign_id = ? AND cb.is_active = 1
        `).all(activeCamp.id);
      }
      if (!assignedCombos || assignedCombos.length === 0) {
        assignedCombos = db.prepare("SELECT id FROM combos WHERE is_active = 1").all();
      }
      if (assignedCombos.length > 0 && allWorkers && allWorkers.length > 0) {
        const assignTx = db.transaction((workersList) => {
          const insEnt = db.prepare(`
            INSERT OR IGNORE INTO daily_entitlements (id, worker_id, combo_id, valid_date, shift, status)
            VALUES (?, ?, ?, ?, 'jornada_continua', 'pending')
          `);
          for (const w of workersList) {
            for (const c of assignedCombos) {
              insEnt.run(crypto.randomUUID(), w.id, c.id, today);
            }
          }
        });
        assignTx(allWorkers);
      }
    }
  } catch (e) {}

  // Ejecutar migraciones declarativas versionadas (database-migrations)
  try {
    const { runMigrations } = require('./migrator');
    runMigrations(db);
  } catch (mErr) {
    console.warn('[DB MIGRATIONS WARNING]', mErr.message);
  }

  console.log('[DB] Esquema relacional verificado e inicializado con soporte Multi-Ente, Jornadas, Migraciones e Idempotencia.');
}

// Almacén seguro en memoria para simulación de llaves privadas (Secure Enclave simulado)
// (declarado al inicio del archivo)

function seedDatabase(force = false) {
  if (force) {
    try {
      db.exec(`
        DELETE FROM deliveries;
        DELETE FROM daily_entitlements;
        DELETE FROM passkey_credentials;
        DELETE FROM nfc_cards;
        DELETE FROM workers;
      `);
      if (secureEnclaveSimulator && typeof secureEnclaveSimulator.clear === 'function') {
        secureEnclaveSimulator.clear();
      }
    } catch (e) {
      console.warn('[DB SEED] Error limpiando datos previos:', e.message);
    }
  } else {
    const rowCount = db.prepare('SELECT COUNT(*) as count FROM workers').get();
    if (rowCount && rowCount.count >= 1000) {
      return; // Ya existen datos maestros completos
    }
  }

  console.log('[DB] Insertando datos maestros iniciales (Seeds Oficiales MIPPCI)...');
  const productionSeed = getProductionSeed();

  // 1. Departamentos
  if (productionSeed && Array.isArray(productionSeed.departments)) {
    const insertDept = db.prepare('INSERT OR IGNORE INTO departments (id, code, name, cost_center) VALUES (?, ?, ?, ?)');
    const seedDeptsTx = db.transaction((depts) => {
      for (const d of depts) {
        insertDept.run(d.id, d.code, d.name, d.cost_center || null);
      }
    });
    seedDeptsTx(productionSeed.departments);
  } else {
    let deptGestionHumana = db.prepare("SELECT id FROM departments WHERE code = 'DGGH_01'").get()?.id;
    if (!deptGestionHumana) {
      deptGestionHumana = crypto.randomUUID();
      db.prepare("INSERT INTO departments (id, code, name, cost_center) VALUES (?, 'DGGH_01', 'Dirección General de Gestión Humana', 'CC-1010')").run(deptGestionHumana);
    }
    let deptComunicacion = db.prepare("SELECT id FROM departments WHERE code = 'DGCD_02'").get()?.id;
    if (!deptComunicacion) {
      deptComunicacion = crypto.randomUUID();
      db.prepare("INSERT INTO departments (id, code, name, cost_center) VALUES (?, 'DGCD_02', 'Dirección General de Comunicación Digital', 'CC-2020')").run(deptComunicacion);
    }
    let deptJubilados = db.prepare("SELECT id FROM departments WHERE code = 'CJP_03'").get()?.id;
    if (!deptJubilados) {
      deptJubilados = crypto.randomUUID();
      db.prepare("INSERT INTO departments (id, code, name, cost_center) VALUES (?, 'CJP_03', 'Coordinación de Jubilados y Pensionados (MIPPCI)', 'CC-3030')").run(deptJubilados);
    }
  }

  // 2. Puntos de Distribución
  if (productionSeed && Array.isArray(productionSeed.distribution_points)) {
    const insertPoint = db.prepare('INSERT OR IGNORE INTO distribution_points (id, name, location_code, address, is_active) VALUES (?, ?, ?, ?, ?)');
    for (const p of productionSeed.distribution_points) {
      insertPoint.run(p.id, p.name, p.location_code, p.address, p.is_active ?? 1);
    }
    // Asegurar estaciones oficiales de despacho
    insertPoint.run('dist-point-station-1', 'Estación 1: Bulto Víveres Secos (Sótano 1)', 'EST-01', 'Estación 1 [Ambiente] - Almacén Central Sótano 1', 1);
    insertPoint.run('dist-point-station-2', 'Estación 2: Combo Proteico Fresco (Cadena de Frío)', 'EST-02', 'Estación 2 [Cavas Frías] - Almacén Central Sótano 1', 1);
  } else {
    const pointPlantaA = '5b0f10e3-7eac-4872-bf96-74ecd359be7e';
    const pointPlantaB = '550e8400-e29b-41d4-a716-446655440001';
    db.prepare('INSERT OR IGNORE INTO distribution_points (id, name, location_code, address) VALUES (?, ?, ?, ?)').run(pointPlantaA, 'Almacén Central - Sótano 1 (Sede Principal)', 'ALM-S1', 'Edificio Principal MIPPCI, Sótano 1');
    db.prepare('INSERT OR IGNORE INTO distribution_points (id, name, location_code, address) VALUES (?, ?, ?, ?)').run(pointPlantaB, 'Mesa de Despacho 2 (Auditorio Central)', 'MESA-AUD', 'Planta Baja, Auditorio Principal');
    db.prepare('INSERT OR IGNORE INTO distribution_points (id, name, location_code, address) VALUES (?, ?, ?, ?)').run('dist-point-station-1', 'Estación 1: Bulto Víveres Secos (Sótano 1)', 'EST-01', 'Estación 1 [Ambiente] - Almacén Sótano 1');
    db.prepare('INSERT OR IGNORE INTO distribution_points (id, name, location_code, address) VALUES (?, ?, ?, ?)').run('dist-point-station-2', 'Estación 2: Combo Proteico Fresco (Cadena de Frío)', 'EST-02', 'Estación 2 [Cavas Frías] - Almacén Sótano 1');
  }

  // 3. Catálogo de Combos
  const comboViveres = 'c1a2b3c4-1111-2222-3333-444455556666';
  const comboProteico = 'c1a2b3c4-1111-2222-3333-444455557777';
  const comboNavideno = 'c1a2b3c4-1111-2222-3333-444455558888';
  const comboComplementario = 'c1a2b3c4-1111-2222-3333-444455559999';

  if (productionSeed && Array.isArray(productionSeed.combos)) {
    const insertCombo = db.prepare('INSERT OR IGNORE INTO combos (id, name, description, category, calories, dietary_info, is_active, items_detail, icon, mesa_number, mesa_name, conservation, target_qty, weight_kg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const seedCombosTx = db.transaction((combosList) => {
      for (const c of combosList) {
        insertCombo.run(
          c.id, c.name, c.description, c.category || 'bolsa_viveres', c.calories || 0, c.dietary_info || 'Estándar', c.is_active ?? 1,
          c.items_detail || '', c.icon || '🍱', c.mesa_number || 1, c.mesa_name || '', c.conservation || 'Ambiente', c.target_qty || '1', c.weight_kg || 14.0
        );
      }
    });
    seedCombosTx(productionSeed.combos);
  } else {
    const insertCombo = db.prepare('INSERT OR IGNORE INTO combos (id, name, description, category, calories, dietary_info, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)');
    insertCombo.run(comboViveres, 'Bolsa de Víveres Secos (12 rubros)', 'Harina de maíz, arroz, pasta, caraotas negras, aceite comestible, azúcar, leche en polvo', 'bolsa_viveres', 12000, 'Alimentos no perecederos', 1);
    insertCombo.run(comboProteico, 'Combo Proteico Fresco', 'Pollo beneficiado entero, carne de res molida y mortadela especial', 'combo_proteico', 6500, 'Cadena de frío / Consumo familiar', 1);
    insertCombo.run(comboNavideno, 'Combo Navideño Especial', 'Pernil navideño deshuesado, jamón planchado, aceitunas y alcaparras', 'combo_navideno', 9000, 'Edición decembrina', 1);
    insertCombo.run(comboComplementario, 'Combo Complementario Especial', 'Granos variados (lentejas, arvejas) y sardina enlatada', 'combo_especial', 4000, 'Refuerzo nutricional', 1);
  }

  // 4. Beneficiarios y Personal Oficial
  const insertWorker = db.prepare(`
    INSERT OR REPLACE INTO workers (
      id, document_id, full_name, email, department_id, ente, shift, status, worker_type, role, has_smartphone, contingency_reason, phone_number, avatar_url, job_title, hire_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  if (productionSeed && Array.isArray(productionSeed.workers) && productionSeed.workers.length > 0) {
    const seedWorkersTx = db.transaction((workersList) => {
      for (const w of workersList) {
        insertWorker.run(
          w.id,
          w.document_id,
          w.full_name,
          w.email,
          w.department_id,
          w.ente || 'MIPPCI',
          w.shift || 'jornada_continua',
          w.status || 'active',
          w.worker_type || 'activo',
          w.role || 'worker',
          w.has_smartphone ? 1 : 0,
          w.contingency_reason || null,
          w.phone_number || null,
          w.avatar_url || null,
          w.job_title || '',
          w.hire_date || ''
        );
      }
    });
    seedWorkersTx(productionSeed.workers);
  } else {
    const deptGestionHumana = db.prepare("SELECT id FROM departments WHERE code = 'DGGH_01'").get()?.id;
    const deptComunicacion = db.prepare("SELECT id FROM departments WHERE code = 'DGCD_02'").get()?.id;
    const deptJubilados = db.prepare("SELECT id FROM departments WHERE code = 'CJP_03'").get()?.id;

    insertWorker.run('a8b19654-8d50-4c60-a99a-259d6960a62f', 'V-13537582', 'Msc. Sahib A Franco', 'Sfranco@mippci.gob.ve', deptComunicacion, 'MIPPCI', 'jornada_continua', 'active', 'activo', 'admin', 1, null, '+584129743120', null, '', '');
    insertWorker.run('fdb4d82c-e11f-4d44-998d-b3cc0fa57d90', 'V-18456123', 'Carlos Eduardo Mendoza', 'carlos.mendoza@mippci.gob.ve', deptGestionHumana, 'MIPPCI', 'jornada_continua', 'active', 'activo', 'worker', 1, null, '+58 412 1112233', null, '', '');
    insertWorker.run('594a7451-f3b9-4c58-9a26-78eb132d5300', 'V-06894321', 'Hilda Teresa Domínguez', 'hilda.dominguez@mippci.gob.ve', deptJubilados, 'JUBILADOS', 'jornada_continua', 'active', 'jubilado', 'worker', 0, 'adulto_mayor_sin_smartphone', '+58 412 1112233', null, '', '');
    insertWorker.run('23eb7b65-d7f0-4281-a940-63db5302fdf7', 'V-12345678', 'Roberto Alexander Gómez', 'roberto.gomez@mippci.gob.ve', deptComunicacion, 'MIPPCI', 'jornada_continua', 'active', 'activo', 'worker', 1, 'device_lost', '+58 412 1112233', null, '', '');
    insertWorker.run('d1794f4a-7dfa-47d6-97ed-0aee326a3aa4', 'V-21555666', 'Elena Sofía Morales', 'elena.morales@mippci.gob.ve', deptGestionHumana, 'MIPPCI', 'mañana', 'active', 'activo', 'worker', 1, null, '+58 412 1112233', null, '', '');
    insertWorker.run('d8e1ab71-354c-409d-977a-f7fa510ca31e', 'V-15888999', 'Andrés David Silva', 'andres.silva@mippci.gob.ve', deptComunicacion, 'MIPPCI', 'tarde', 'active', 'contratado', 'worker', 1, null, '+58 412 1112233', null, '', '');
    insertWorker.run('03ff49f9-70c7-4177-9d28-ad833563d6f1', 'V-14111222', 'Miguel Ángel Torres', 'miguel.torres@mippci.gob.ve', deptGestionHumana, 'MIPPCI', 'jornada_continua', 'active', 'activo', 'operator', 1, null, '+58 412 1112233', null, '', '');
    insertWorker.run('d1388f41-9015-430f-891a-55ebee18fd5c', 'V-13222333', 'Claudia Patricia Vega', 'claudia.vega@mippci.gob.ve', deptGestionHumana, 'MIPPCI', 'jornada_continua', 'active', 'activo', 'supervisor', 1, null, '+58 412 1112233', null, '', '');
    insertWorker.run('0149e33b-892d-43e3-92e8-f635e7a1d001', 'V-11123987', 'Juan Carlos Rivas', 'juan.rivas@mippci.gob.ve', deptGestionHumana, 'MIPPCI', 'jornada_continua', 'active', 'activo', 'admin', 1, null, '+58 412 1112233', null, '', '');
  }

  // 5. Enrolamiento y llaves criptográficas reales ECDSA P-256
  const workerCarlos = db.prepare("SELECT id FROM workers WHERE UPPER(document_id) LIKE '%18456123%'").get()?.id || 'fdb4d82c-e11f-4d44-998d-b3cc0fa57d90';
  const supervisorClaudia = db.prepare("SELECT id FROM workers WHERE UPPER(document_id) LIKE '%13222333%'").get()?.id || 'd1388f41-9015-430f-891a-55ebee18fd5c';
  const workerRoberto = db.prepare("SELECT id FROM workers WHERE UPPER(document_id) LIKE '%12345678%'").get()?.id || '23eb7b65-d7f0-4281-a940-63db5302fdf7';
  const workerHilda = db.prepare("SELECT id FROM workers WHERE UPPER(document_id) LIKE '%06894321%'").get()?.id || '594a7451-f3b9-4c58-9a26-78eb132d5300';
  const operatorMiguel = db.prepare("SELECT id FROM workers WHERE UPPER(document_id) LIKE '%14111222%'").get()?.id || '03ff49f9-70c7-4177-9d28-ad833563d6f1';
  const adminSahib = db.prepare("SELECT id FROM workers WHERE UPPER(document_id) LIKE '%13537582%'").get()?.id || 'a8b19654-8d50-4c60-a99a-259d6960a62f';

  // Llaves para Carlos Mendoza
  const carlosKeyPair = generateP256KeyPair();
  const carlosCredId = 'K38aXm_SecureEnclave_' + crypto.randomBytes(8).toString('base64url');
  secureEnclaveSimulator.set(workerCarlos, {
    credentialId: carlosCredId,
    privateKeyPem: carlosKeyPair.privateKey,
    publicKeyPem: carlosKeyPair.publicKey
  });
  secureEnclaveSimulator.set('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', {
    credentialId: carlosCredId,
    privateKeyPem: carlosKeyPair.privateKey,
    publicKeyPem: carlosKeyPair.publicKey
  });
  secureEnclaveSimulator.set('V-18456123', {
    credentialId: carlosCredId,
    privateKeyPem: carlosKeyPair.privateKey,
    publicKeyPem: carlosKeyPair.publicKey
  });

  const insertPasskey = db.prepare(`
    INSERT OR REPLACE INTO passkey_credentials (id, worker_id, credential_id, public_key, sign_count, device_name, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertPasskey.run(crypto.randomUUID(), workerCarlos, carlosCredId, carlosKeyPair.publicKey, 42, 'iPhone 15 Pro (Secure Enclave)', 'active');

  // Llaves para Supervisora Claudia Vega
  const claudiaKeyPair = generateP256KeyPair();
  const claudiaCredId = 'Supervisor_Passkey_' + crypto.randomBytes(8).toString('base64url');
  secureEnclaveSimulator.set(supervisorClaudia, {
    credentialId: claudiaCredId,
    privateKeyPem: claudiaKeyPair.privateKey,
    publicKeyPem: claudiaKeyPair.publicKey
  });
  insertPasskey.run(crypto.randomUUID(), supervisorClaudia, claudiaCredId, claudiaKeyPair.publicKey, 15, 'Pixel 8 (Titan M2 TEE)', 'active');

  // Credencial revocada para Roberto Gómez
  const robertoKeyPair = generateP256KeyPair();
  const robertoCredId = 'Lost_Device_Credential_' + crypto.randomBytes(8).toString('base64url');
  insertPasskey.run(crypto.randomUUID(), workerRoberto, robertoCredId, robertoKeyPair.publicKey, 7, 'Samsung Galaxy S22 (Extraviado)', 'revoked');

  // Tarjeta NFC para Hilda Domínguez (Jubilada) y Roberto Gómez
  const insertNfc = db.prepare(`
    INSERT OR REPLACE INTO nfc_cards (id, worker_id, card_uid, status, issued_by)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertNfc.run(crypto.randomUUID(), workerHilda, '04A1B2C3D4E5F6', 'active', operatorMiguel);
  insertNfc.run(crypto.randomUUID(), workerRoberto, '04F9E8D7C6B5A4', 'active', supervisorClaudia);

  // 6. Asignaciones de la Jornada (4 Combos Institucionales Activos) para hoy
  const today = new Date().toISOString().split('T')[0];
  const todayVzla = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
  const insertEntitlement = db.prepare(`
    INSERT OR IGNORE INTO daily_entitlements (id, worker_id, combo_id, valid_date, shift, status)
    VALUES (?, ?, ?, ?, 'jornada_continua', 'pending')
  `);

  try {
    const allActiveWorkers = db.prepare("SELECT id, shift FROM workers WHERE status = 'active'").all();
    const allActiveCombos = db.prepare("SELECT id FROM combos WHERE is_active = 1 AND name NOT LIKE '__SYSTEM_%'").all();

    const seedEntTx = db.transaction((workersList) => {
      for (const w of workersList) {
        for (const c of allActiveCombos) {
          insertEntitlement.run(crypto.randomUUID(), w.id, c.id, today);
          if (todayVzla !== today) {
            insertEntitlement.run(crypto.randomUUID(), w.id, c.id, todayVzla);
          }
        }
      }
    });
    seedEntTx(allActiveWorkers);
  } catch (entErr) {
    console.warn('[DB SEED] Aviso asignando derechos diarios:', entErr.message);
  }

  console.log('[DB] Seeds oficiales cargados exitosamente (4 Combos asignados por funcionario para la jornada).');

  // Auto-consolidación canónica idempotente de departamentos (evita departamentos duplicados por errores de transcripción o símbolos °)
  consolidateDuplicateDepartmentsIdempotent();
}

/**
 * Auto-consolidación idempotente de departamentos duplicados:
 * Agrupa por clave canónica (removiendo símbolos °, acentos y espacios extra)
 * y unifica a los trabajadores bajo un único departamento oficial.
 */
function consolidateDuplicateDepartmentsIdempotent() {
  try {
    const depts = db.prepare("SELECT id, code, name, cost_center FROM departments").all();
    if (!depts || depts.length === 0) return;

    const canonicalize = (s) => String(s || '')
      .replace(/[\xB0\xBA\xAA*~_\"'\`\^\.\,\;\:\/\\]/g, ' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();

    const sanitize = (s) => String(s || '')
      .replace(/[\xB0\xBA\xAA*~_\"'\`\^]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const groups = new Map();
    for (const d of depts) {
      const cKey = canonicalize(d.name);
      if (!cKey) continue;
      if (!groups.has(cKey)) groups.set(cKey, []);
      groups.get(cKey).push(d);
    }

    for (const [cKey, list] of groups.entries()) {
      if (list.length <= 1) {
        const cleanName = sanitize(list[0].name);
        if (cleanName !== list[0].name) {
          db.prepare("UPDATE departments SET name = ? WHERE id = ?").run(cleanName, list[0].id);
        }
        continue;
      }

      const ranked = [...list].sort((a, b) => {
        const aNoise = /[\xB0\xBA\xAA*~_\"'\`\^]/.test(a.name);
        const bNoise = /[\xB0\xBA\xAA*~_\"'\`\^]/.test(b.name);
        if (aNoise !== bNoise) return aNoise ? 1 : -1;

        const aOfficial = !a.code.startsWith('DEP_');
        const bOfficial = !b.code.startsWith('DEP_');
        if (aOfficial !== bOfficial) return bOfficial ? 1 : -1;

        const aWorkers = db.prepare("SELECT COUNT(*) as c FROM workers WHERE department_id = ?").get(a.id)?.c || 0;
        const bWorkers = db.prepare("SELECT COUNT(*) as c FROM workers WHERE department_id = ?").get(b.id)?.c || 0;
        return bWorkers - aWorkers;
      });

      const canonical = ranked[0];
      const duplicates = ranked.slice(1);
      const cleanName = sanitize(canonical.name);

      db.prepare("UPDATE departments SET name = ? WHERE id = ?").run(cleanName, canonical.id);

      for (const dup of duplicates) {
        db.prepare("UPDATE workers SET department_id = ? WHERE department_id = ?").run(canonical.id, dup.id);
        try {
          db.prepare("UPDATE department_batch_orders SET department_id = ? WHERE department_id = ?").run(canonical.id, dup.id);
        } catch (e) {}
        db.prepare("DELETE FROM departments WHERE id = ?").run(dup.id);
      }
    }
  } catch (err) {
    console.warn('[DB AUTO-CONSOLIDATION WARNING]', err.message);
  }
}

// ----------------------------------------------------------------------------
// INICIALIZACIÓN DEL MOTOR DE BASE DE DATOS (NATIVO O WEBASSEMBLY)
// ----------------------------------------------------------------------------
const isServerless = Boolean(
  process.env.VERCEL || 
  process.env.AWS_LAMBDA_FUNCTION_NAME || 
  process.env.LAMBDA_TASK_ROOT || 
  process.env.NOW_REGION
);

let Database = null;
// En Vercel / Serverless no intentar cargar better-sqlite3 nativo para evitar SIGABRT de binarios C++
if (!isServerless) {
  try {
    Database = require('better-sqlite3');
  } catch (nativeErr) {
    console.warn('[DB] better-sqlite3 nativo no disponible en este entorno:', nativeErr.message);
  }
}

const SYNC_WORKERS_META_STORE_UUID = 'c0000000-ca11-4000-8000-000000000002';

async function syncWorkersMetaToCloud() {
  try {
    const { supabase, isSupabaseConfigured, fetchAllRows } = require('./supabase');
    if (!isSupabaseConfigured() || !supabase) return false;
    const rows = db.prepare("SELECT document_id, ente, job_title, hire_date FROM workers WHERE status = 'active' OR ente IS NOT NULL").all();
    const metaMap = {};
    for (const r of rows) {
      if (!r.document_id) continue;
      const entry = {};
      if (r.ente && r.ente !== 'MIPPCI') entry.e = r.ente;
      else if (r.ente === 'MIPPCI') entry.e = 'MIPPCI';
      if (r.job_title) entry.j = r.job_title;
      if (r.hire_date) entry.h = r.hire_date;
      if (Object.keys(entry).length > 0) metaMap[r.document_id] = entry;
    }
    await supabase.from('combos').upsert({
      id: SYNC_WORKERS_META_STORE_UUID,
      name: '__SYSTEM_WORKERS_ENTE_STORE__',
      category: 'bolsa_viveres',
      description: JSON.stringify(metaMap),
      calories: 0,
      dietary_info: 'Cloud Workers Ente Store',
      is_active: false
    }, { onConflict: 'id' });
    return true;
  } catch (e) {
    console.warn('[CLOUD WORKERS META SYNC WARN]', e.message);
    return false;
  }
}

// Función de sincronización bidireccional / hidratación con Supabase Cloud
async function syncFromSupabase() {
  try {
    const { supabase, isSupabaseConfigured, fetchAllRows } = require('./supabase');
    if (!isSupabaseConfigured() || !supabase) return;

    // 0. Hidratar departamentos desde Supabase Cloud
    try {
      const { data: remoteDepts, error: depErr } = await supabase.from('departments').select('*');
      if (!depErr && Array.isArray(remoteDepts) && remoteDepts.length > 0) {
        const upsertDept = db.prepare(`
          INSERT INTO departments (id, code, name, cost_center)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            cost_center = COALESCE(excluded.cost_center, departments.cost_center)
        `);
        const txDepts = db.transaction((list) => {
          for (const d of list) {
            try {
              upsertDept.run(d.id, d.code, d.name, d.cost_center || 'CC-NOMINA');
            } catch (e) {}
          }
        });
        txDepts(remoteDepts);
      }
    } catch (dCatch) {}

    let workersMetaMap = {};

    // Hidratar combos desde Supabase Cloud
    try {
      const { data: rawRemoteCombos, error: cErr } = await supabase.from('combos').select('*');
      if (!cErr && Array.isArray(rawRemoteCombos) && rawRemoteCombos.length > 0) {
        // Extraer almacén en la nube de entes/cargos de trabajadores si existe
        const metaStore = rawRemoteCombos.find(r => r.id === SYNC_WORKERS_META_STORE_UUID || r.name === '__SYSTEM_WORKERS_ENTE_STORE__');
        if (metaStore && metaStore.description) {
          try {
            workersMetaMap = JSON.parse(metaStore.description) || {};
          } catch (metaErr) {}
        }

        // Extraer almacén en la nube de jornadas si existe
        const campStore = rawRemoteCombos.find(r => r.id === 'c0000000-ca11-4000-8000-000000000001' || r.name === '__SYSTEM_CAMPAIGNS_STORE__');
        if (campStore && campStore.description) {
          try {
            const parsed = JSON.parse(campStore.description);
            if (parsed && Array.isArray(parsed.campaigns)) {
              // Reconciliar eliminaciones: las jornadas que ya no existan en la nube se eliminan de SQLite
              const remoteCampIds = new Set(parsed.campaigns.map(c => c.id));
              const localCamps = db.prepare('SELECT id FROM delivery_campaigns').all();
              for (const loc of localCamps) {
                if (!remoteCampIds.has(loc.id)) {
                  try {
                    db.prepare("DELETE FROM campaign_combos WHERE campaign_id = ?").run(loc.id);
                    db.prepare("DELETE FROM system_notifications WHERE campaign_id = ?").run(loc.id);
                    db.prepare("DELETE FROM delivery_campaigns WHERE id = ?").run(loc.id);
                  } catch (e) {}
                }
              }

              const insertCamp = db.prepare(`
                INSERT INTO delivery_campaigns (id, name, description, start_date, end_date, combo_id, target_group, distribution_point_id, status, notification_sent, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  name = excluded.name,
                  description = excluded.description,
                  start_date = excluded.start_date,
                  end_date = excluded.end_date,
                  combo_id = excluded.combo_id,
                  target_group = excluded.target_group,
                  distribution_point_id = excluded.distribution_point_id,
                  status = excluded.status,
                  notification_sent = excluded.notification_sent
              `);
              for (const c of parsed.campaigns) {
                try {
                  insertCamp.run(c.id, c.name, c.description || '', c.start_date, c.end_date, c.combo_id, c.target_group || 'all', c.distribution_point_id, c.status || 'programada', c.notification_sent || 0, c.created_at || new Date().toISOString());
                } catch (e) {}
              }
              if (Array.isArray(parsed.campaign_combos)) {
                for (const cc of parsed.campaign_combos) {
                  try {
                    db.prepare(`INSERT OR IGNORE INTO campaign_combos (campaign_id, combo_id, distribution_point_id) VALUES (?, ?, ?)`).run(cc.campaign_id, cc.combo_id, cc.distribution_point_id || null);
                  } catch (e) {}
                }
              }

              // Regla de Exclusividad: Garantizar que exista como máximo 1 sola jornada activa tras hidratar
              const activeCamps = db.prepare("SELECT id FROM delivery_campaigns WHERE status = 'en_curso' ORDER BY created_at DESC, id DESC").all();
              if (activeCamps.length > 1) {
                const keepId = activeCamps[0].id;
                db.prepare("UPDATE delivery_campaigns SET status = 'suspendida' WHERE status = 'en_curso' AND id != ?").run(keepId);
              }
              // Regla de Integridad de Fechas: Campañas futuras (start_date > now) deben estar en estado 'programada', nunca 'en_curso'
              db.prepare("UPDATE delivery_campaigns SET status = 'programada' WHERE status = 'en_curso' AND date(start_date) > date('now')").run();

              console.log(`[SUPABASE HYDRATION] ${parsed.campaigns.length} jornadas sincronizadas desde Supabase Cloud.`);
            }
          } catch (campErr) {
            console.warn('[SUPABASE HYDRATION WARN] Error parseando jornadas remotas:', campErr.message);
          }
        }

        const remoteCombos = rawRemoteCombos.filter(r =>
          r.id !== 'c0000000-ca11-4000-8000-000000000001' &&
          r.id !== 'c0000000-ca11-4000-8000-000000000003' &&
          r.id !== SYNC_WORKERS_META_STORE_UUID &&
          !String(r.name || '').startsWith('__SYSTEM_')
        );
        const remoteIds = new Set(remoteCombos.map(r => r.id));
        const localCombos = db.prepare("SELECT id FROM combos WHERE name NOT LIKE '__SYSTEM_%'").all();
        for (const loc of localCombos) {
          if (!remoteIds.has(loc.id)) {
            try {
              db.prepare("DELETE FROM daily_entitlements WHERE combo_id = ? AND status = 'pending'").run(loc.id);
              db.prepare('DELETE FROM delivery_campaigns WHERE combo_id = ?').run(loc.id);
              db.prepare('DELETE FROM combos WHERE id = ?').run(loc.id);
            } catch (e) {}
          }
        }

        for (const c of remoteCombos) {
          try {
            db.prepare(`
              INSERT INTO combos (id, name, description, category, calories, dietary_info, is_active, items_detail, icon, mesa_number, mesa_name, conservation, target_qty, weight_kg, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                category = excluded.category,
                calories = excluded.calories,
                dietary_info = excluded.dietary_info,
                is_active = excluded.is_active
            `).run(
              c.id, c.name, c.description, c.category || 'combo_especial', c.calories || 0, c.dietary_info || 'Estándar', c.is_active ? 1 : 0,
              c.description || '', '🍱', 1, 'Mesa 1', 'Ambiente', '1', 14.0, c.created_at || new Date().toISOString()
            );
          } catch (e) {}
        }
        if (remoteCombos && remoteCombos.length > 0) {
          const remoteIds = remoteCombos.map(c => c.id);
          const placeholders = remoteIds.map(() => '?').join(',');
          try {
            db.prepare(`UPDATE combos SET is_active = 0 WHERE id NOT IN (${placeholders})`).run(...remoteIds);
          } catch (e) {}
        }
        console.log(`[SUPABASE HYDRATION] ${remoteCombos.length} combos sincronizados desde Supabase Cloud.`);
      }
    } catch (e) {}

    let remoteWorkers = [];
    try {
      let page = 0;
      const pageSize = 1000;
      while (page < 5) {
        const { data, error } = await supabase.from('workers').select('*').range(page * pageSize, (page + 1) * pageSize - 1);
        if (error || !Array.isArray(data) || data.length === 0) break;
        remoteWorkers = remoteWorkers.concat(data);
        if (data.length < pageSize) break;
        page++;
      }
    } catch (wCatch) {}

    if (Array.isArray(remoteWorkers) && remoteWorkers.length > 0) {
      const insertWorker = db.prepare(`
        INSERT INTO workers (
          id, document_id, full_name, email, department_id, ente, job_title, hire_date, shift, status, worker_type, role, has_smartphone, contingency_reason, phone_number, avatar_url, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          document_id = excluded.document_id,
          full_name = excluded.full_name,
          email = excluded.email,
          department_id = excluded.department_id,
          ente = COALESCE(NULLIF(excluded.ente, ''), workers.ente, 'MIPPCI'),
          job_title = CASE WHEN excluded.job_title != '' THEN excluded.job_title ELSE workers.job_title END,
          hire_date = CASE WHEN excluded.hire_date != '' THEN excluded.hire_date ELSE workers.hire_date END,
          shift = excluded.shift,
          status = excluded.status,
          worker_type = excluded.worker_type,
          role = excluded.role,
          has_smartphone = excluded.has_smartphone,
          contingency_reason = excluded.contingency_reason,
          phone_number = excluded.phone_number,
          avatar_url = CASE WHEN excluded.avatar_url IS NOT NULL AND excluded.avatar_url != '' THEN excluded.avatar_url ELSE workers.avatar_url END,
          updated_at = excluded.updated_at
      `);
      const txWorkers = db.transaction((workersList) => {
        for (const w of workersList) {
          try {
            const workerEmail = (w.document_id === '13537582' || String(w.document_id).includes('13537582'))
              ? 'Sfranco@mippci.gob.ve'
              : w.email;
            const normDoc = (w.document_id && !w.document_id.includes('-') && /^\d+$/.test(w.document_id))
              ? `V-${w.document_id}`
              : w.document_id;
            const meta = workersMetaMap[normDoc] || workersMetaMap[w.document_id] || {};
            const resolvedEnte = w.ente || meta.e || 'MIPPCI';
            const resolvedJobTitle = w.job_title || meta.j || '';
            const resolvedHireDate = w.hire_date || meta.h || '';
            insertWorker.run(
              w.id,
              w.document_id,
              w.full_name,
              workerEmail,
              w.department_id,
              resolvedEnte,
              resolvedJobTitle,
              resolvedHireDate,
              w.shift || 'jornada_continua',
              w.status || 'active',
              w.worker_type || 'activo',
              w.role || 'worker',
              w.has_smartphone ? 1 : 0,
              w.contingency_reason,
              w.phone_number,
              w.avatar_url,
              w.created_at || new Date().toISOString(),
              w.updated_at || new Date().toISOString()
            );
          } catch (singleErr) {
            // Si hay conflicto de email o document_id con ID distinto, no detener la sincronización
          }
        }
      });
      txWorkers(remoteWorkers);
      // Reconciliar eliminaciones y fusiones remotas en SQLite
      const remoteIds = new Set(remoteWorkers.map(rw => rw.id));
      const localWorkers = db.prepare('SELECT id FROM workers').all();
      for (const loc of localWorkers) {
        if (!remoteIds.has(loc.id)) {
          try {
            db.prepare('DELETE FROM daily_entitlements WHERE worker_id = ?').run(loc.id);
            db.prepare('DELETE FROM passkey_credentials WHERE worker_id = ?').run(loc.id);
            db.prepare('DELETE FROM deliveries WHERE worker_id = ?').run(loc.id);
            db.prepare('DELETE FROM workers WHERE id = ?').run(loc.id);
          } catch (e) {}
        }
      }
      try {
        db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_workers_document_id ON workers(document_id)').run();
      } catch (idxErr) {}
      try {
        db.prepare("UPDATE workers SET document_id = 'V-' || document_id WHERE document_id GLOB '[0-9]*'").run();
        db.prepare("UPDATE workers SET email = 'Sfranco@mippci.gob.ve' WHERE document_id IN ('13537582', 'V-13537582')").run();
      } catch (e) {}
      console.log(`[SUPABASE HYDRATION] ${remoteWorkers.length} funcionarios procesados desde Supabase Cloud.`);
    }

    // Hidratar credenciales Passkey (FIDO2) registradas en la nube
    const { data: remotePasskeys, error: pkErr } = await supabase.from('passkey_credentials').select('*');
    if (!pkErr && Array.isArray(remotePasskeys) && remotePasskeys.length > 0) {
      const insertRemotePasskey = db.prepare(`
        INSERT INTO passkey_credentials (id, worker_id, credential_id, public_key, sign_count, device_name, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(credential_id) DO UPDATE SET
          worker_id = excluded.worker_id,
          public_key = excluded.public_key,
          sign_count = excluded.sign_count,
          device_name = excluded.device_name,
          status = excluded.status
      `);
      const txPasskeys = db.transaction((pkList) => {
        for (const pk of pkList) {
          insertRemotePasskey.run(
            pk.id,
            pk.worker_id,
            pk.credential_id,
            pk.public_key,
            pk.sign_count || 0,
            pk.device_name || 'Dispositivo Móvil',
            pk.status || 'active'
          );

          if (pk.status === 'active') {
            if (pk.credential_id && (pk.credential_id.startsWith('formalized_pwd_') || pk.aaguid === 'beneficiary_formalization')) {
              try {
                db.prepare(`
                  UPDATE workers
                  SET enrollment_status = 'registrado',
                      password_hash = ?,
                      bound_device_id = ?,
                      enrolled_at = COALESCE(?, enrolled_at, CURRENT_TIMESTAMP)
                  WHERE id = ?
                `).run(pk.public_key, pk.device_name, pk.enrolled_at, pk.worker_id);
              } catch (e) {}
            } else if (pk.credential_id && (pk.credential_id.startsWith('admin_pin_') || pk.aaguid === 'admin_security_pin')) {
              try {
                db.prepare(`
                  UPDATE workers
                  SET admin_pin_hash = ?
                  WHERE id = ?
                `).run(pk.public_key, pk.worker_id);
              } catch (e) {}
            } else {
              try {
                db.prepare("UPDATE workers SET enrollment_status = 'registrado' WHERE id = ?").run(pk.worker_id);
              } catch (e) {}
            }
          }
        }
      });
      txPasskeys(remotePasskeys);
      console.log(`[SUPABASE HYDRATION] ${remotePasskeys.length} passkeys sincronizadas desde Supabase Cloud.`);
    }

    // Hidratar asignaciones de la jornada (daily_entitlements) de hoy (soportando UTC y Zona Horaria Venezuela)
    const todayUtc = new Date().toISOString().split('T')[0];
    const todayVzla = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
    const remoteEntitlements = await fetchAllRows('daily_entitlements', {
      filters: (q) => q.in('valid_date', [todayUtc, todayVzla])
    });
    if (Array.isArray(remoteEntitlements) && remoteEntitlements.length > 0) {
      const insertRemoteEnt = db.prepare(`
        INSERT OR REPLACE INTO daily_entitlements (id, worker_id, combo_id, valid_date, shift, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const txEntitlements = db.transaction((entList) => {
        for (const ent of entList) {
          try {
            insertRemoteEnt.run(
              ent.id,
              ent.worker_id,
              ent.combo_id,
              ent.valid_date,
              ent.shift || 'jornada_continua',
              ent.status || 'pending'
            );
          } catch (e) {}
        }
      });
      txEntitlements(remoteEntitlements);
      console.log(`[SUPABASE HYDRATION] ${remoteEntitlements.length} asignaciones de hoy sincronizadas desde Supabase Cloud.`);
    }

    // Hidratar y reconciliar entregas registradas en Supabase Cloud para que Vercel Serverless las reconozca de inmediato
    const remoteDeliveries = await fetchAllRows('deliveries', {
      orderBy: 'delivered_at',
      ascending: false
    });
    if (Array.isArray(remoteDeliveries)) {
      if (remoteDeliveries.length === 0) {
        db.prepare('DELETE FROM deliveries').run();
        db.prepare("UPDATE daily_entitlements SET status = 'pending' WHERE status = 'claimed'").run();
        console.log('[SUPABASE HYDRATION] 0 entregas en Supabase Cloud. Entregas locales reconciliadas a 0.');
      } else {
        const remoteIds = new Set(remoteDeliveries.map(d => d.id));
        const localDeliveries = db.prepare('SELECT id, entitlement_id FROM deliveries').all();
        for (const loc of localDeliveries) {
          if (!remoteIds.has(loc.id)) {
            db.prepare('DELETE FROM deliveries WHERE id = ?').run(loc.id);
            if (loc.entitlement_id) {
              db.prepare("UPDATE daily_entitlements SET status = 'pending' WHERE id = ?").run(loc.entitlement_id);
            }
          }
        }

        const insertRemoteDelivery = db.prepare(`
          INSERT OR IGNORE INTO deliveries (
            id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
            verification_method, signature_proof, challenge_nonce, is_offline_sync, delivered_at, campaign_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const markClaimedStmt = db.prepare("UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?");
        const txDeliveries = db.transaction((delList) => {
          for (const d of delList) {
            try {
              insertRemoteDelivery.run(
                d.id,
                d.entitlement_id,
                d.worker_id,
                d.distribution_point_id,
                d.delivered_by_user_id,
                d.verification_method || 'passkey_qr',
                d.signature_proof,
                d.challenge_nonce,
                d.is_offline_sync ? 1 : 0,
                d.delivered_at,
                d.campaign_id
              );

              if (d.entitlement_id) {
                markClaimedStmt.run(d.entitlement_id);
              }
            } catch (e) {}
          }
        });
        txDeliveries(remoteDeliveries);
        console.log(`[SUPABASE HYDRATION] ${remoteDeliveries.length} entregas sincronizadas desde Supabase Cloud.`);
      }
    }

    // Hidratar órdenes de lotes departamentales desde Supabase Cloud
    try {
      const { syncBatchOrdersFromCloud, syncMinisterialActasFromCloud } = require('./services/cloud_sync.service');
      await syncBatchOrdersFromCloud(db);
      await syncMinisterialActasFromCloud(db);
    } catch (batchHydErr) {
      console.warn('[SUPABASE HYDRATION WARN] Lotes departamentales / Actas:', batchHydErr.message);
    }

    // Saneamiento estricto anti-simulaciones:
    // Nunca fabricar entregas sintéticas (AUTO_INTEGRITY_SYNC) a partir de derechos huérfanos.
    // Si existiera alguna entrega sintética previa en SQLite, eliminarla para preservar la integridad real.
    try {
      db.prepare("DELETE FROM deliveries WHERE signature_proof = 'AUTO_INTEGRITY_SYNC'").run();
    } catch (e) {}

    // Hidratar tarjetas NFC vinculadas desde Supabase Cloud
    const { data: remoteNfc, error: nfcErr } = await supabase.from('nfc_cards').select('*');
    if (!nfcErr && Array.isArray(remoteNfc) && remoteNfc.length > 0) {
      const insertRemoteNfc = db.prepare(`
        INSERT INTO nfc_cards (id, worker_id, card_uid, status, issued_by, issued_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(card_uid) DO UPDATE SET
          worker_id = excluded.worker_id,
          status = excluded.status,
          revoked_at = excluded.revoked_at
      `);
      for (const card of remoteNfc) {
        insertRemoteNfc.run(
          card.id,
          card.worker_id,
          card.card_uid,
          card.status || 'active',
          card.issued_by,
          card.issued_at || new Date().toISOString(),
          card.revoked_at
        );
      }
      console.log(`[SUPABASE HYDRATION] ${remoteNfc.length} tarjetas NFC sincronizadas desde Supabase Cloud.`);
    }
  } catch (err) {
    console.warn('[SUPABASE HYDRATION WARNING] Error sincronizando con Supabase:', err.message);
  }
}

if (Database) {
  try {
    rawDb = new Database(DB_PATH);
    rawDb.pragma('foreign_keys = ON');
    rawDb.pragma('journal_mode = WAL');
    rawDb.pragma('synchronous = NORMAL');
    rawDb.pragma('busy_timeout = 5000');
    rawDb.pragma('temp_store = MEMORY');
    rawDb.pragma('cache_size = -32000');
    rawDb.pragma('mmap_size = 268435456');

    initializeDatabase();
    seedDatabase();

    // Cold-Start Instantáneo (< 50ms): Desbloquear inmediatamente el servidor
    readyResolve(true);
    console.log('[DB] Motor better-sqlite3 nativo activo exitosamente.');

    // Streaming asíncrono no bloqueante de Supabase Cloud en segundo plano
    setImmediate(() => {
      syncFromSupabase().catch((err) => {
        console.warn('[SUPABASE HYDRATION BACKGROUND ERROR]', err.message);
      }).finally(() => {
        if (cloudHydrationResolve) cloudHydrationResolve(true);
      });
    });
  } catch (err) {
    console.warn('[DB] Fallo al iniciar better-sqlite3, pasando a motor WebAssembly:', err.message);
    rawDb = null;
  }
}

// Si better-sqlite3 no está disponible o estamos en Vercel Serverless, activar sql.js (WebAssembly)
if (!rawDb) {
  isWasmMode = true;
  // Usar la versión inline de WebAssembly para garantizar 100% de compatibilidad sin dependencias externas
  const initSqlJs = require('sql.js/dist/sql-wasm-inline.js');

  initSqlJs().then(async (SQL) => {
    try {
      if (isVercel && fs.existsSync(DB_PATH)) {
        try {
          const fileBuf = fs.readFileSync(DB_PATH);
          if (fileBuf && fileBuf.length > 1000) {
            rawDb = new SQL.Database(fileBuf);
            console.log('[DB] Base de datos SQLite restaurada desde caché /tmp en Vercel.');
          } else {
            rawDb = new SQL.Database();
          }
        } catch (readErr) {
          rawDb = new SQL.Database();
        }
      } else {
        rawDb = new SQL.Database();
      }

      console.log('[DB] Base de datos SQLite inicializada en memoria WASM.');

      initializeDatabase();
      seedDatabase();

      if (isVercel && rawDb) {
        try {
          const data = rawDb.export();
          fs.writeFileSync(DB_PATH, Buffer.from(data));
        } catch (e) {}
      }

      // Cold-Start Instantáneo (< 100ms) para Vercel Serverless
      readyResolve(true);
      console.log('[DB] Motor SQLite WebAssembly (sql-wasm-inline) listo y operativo para Vercel.');

      // Streaming asíncrono no bloqueante de Supabase Cloud en segundo plano
      setImmediate(() => {
        syncFromSupabase().catch((syncErr) => {
          console.warn('[DB] Advertencia en syncFromSupabase en segundo plano:', syncErr.message);
        }).finally(() => {
          if (cloudHydrationResolve) cloudHydrationResolve(true);
        });
      });
    } catch (wasmErr) {
      console.error('[DB FATAL] Fallo al inicializar sql.js:', wasmErr);
      readyResolve(false);
    }
  }).catch((loadErr) => {
    console.error('[DB FATAL] Fallo al cargar módulo sql.js:', loadErr);
    readyResolve(false);
  });
}

module.exports = {
  db,
  readyPromise,
  cloudHydrationPromise,
  secureEnclaveSimulator,
  seedDatabase,
  syncFromSupabase,
  syncWorkersMetaToCloud
};
