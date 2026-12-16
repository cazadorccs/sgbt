// backend/controllers/operador.controller.js
// Controlador para el Puesto de Supervisión & Despacho Manual (Operador)
// Ventana minimalista: solo tipeo de cédula y aprobar entrega. Sin desplegar contenido de combos.

const crypto = require('crypto');
const { db } = require('../db');
const { generateSessionToken } = require('../crypto-utils');
const { cache } = require('../services/cache.service');

function getTodayVzla() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
}

function normalizeCedula(input) {
  if (!input) return '';
  const trimmed = input.toString().trim().toUpperCase();
  const digitsOnly = trimmed.replace(/[^0-9]/g, '');
  const prefixMatch = trimmed.match(/^([VvEeJjGg])[-_ ]?/);
  const prefix = prefixMatch ? prefixMatch[1].toUpperCase() : 'V';
  return {
    raw: trimmed,
    digits: digitsOnly,
    formatted: digitsOnly ? `${prefix}-${digitsOnly}` : trimmed
  };
}

function getActiveCampaign() {
  return db.prepare(`
    SELECT c.id, c.name, c.combo_id, c.start_date, c.end_date, c.distribution_point_id,
           dp.name as point_name
    FROM delivery_campaigns c
    LEFT JOIN distribution_points dp ON dp.id = c.distribution_point_id
    WHERE c.status = 'en_curso'
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT 1
  `).get();
}

function getCampaignComboIds(campaignId) {
  if (!campaignId) return [];
  const rows = db.prepare(`
    SELECT cc.combo_id
    FROM campaign_combos cc
    JOIN combos cb ON cb.id = cc.combo_id
    WHERE cc.campaign_id = ? AND cb.name NOT LIKE '__SYSTEM_%'
    UNION
    SELECT c.combo_id
    FROM delivery_campaigns c
    JOIN combos cb ON cb.id = c.combo_id
    WHERE c.id = ? AND c.combo_id IS NOT NULL AND cb.name NOT LIKE '__SYSTEM_%'
  `).all(campaignId, campaignId);
  return [...new Set(rows.map(r => r.combo_id).filter(Boolean))];
}

function getCampaignComboPointMap(campaignId) {
  const pointMap = new Map();
  if (!campaignId) return pointMap;
  const rows = db.prepare('SELECT combo_id, distribution_point_id FROM campaign_combos WHERE campaign_id = ?').all(campaignId);
  for (const row of rows) {
    if (row.combo_id && row.distribution_point_id) pointMap.set(row.combo_id, row.distribution_point_id);
  }
  return pointMap;
}

function resolveDistributionPointId(campaign, comboPointMap, comboId, entitlementPointId) {
  const candidates = [
    entitlementPointId,
    comboPointMap && comboId ? comboPointMap.get(comboId) : null,
    campaign ? campaign.distribution_point_id : null
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const exists = db.prepare('SELECT id FROM distribution_points WHERE id = ?').get(candidate);
    if (exists) return candidate;
  }
  const fallback = db.prepare('SELECT id FROM distribution_points LIMIT 1').get();
  return fallback ? fallback.id : '550e8400-e29b-41d4-a716-446655440000';
}

// Resuelve un operador a un worker local válido para las FK de deliveries (o null si no existe).
function resolveOperatorWorkerId(...candidates) {
  for (const rawCandidate of candidates) {
    if (!rawCandidate) continue;
    const candidate = String(rawCandidate).trim();
    if (!candidate) continue;

    const byWorkerId = db.prepare('SELECT id FROM workers WHERE id = ?').get(candidate);
    if (byWorkerId) return byWorkerId.id;

    const op = db.prepare(`
      SELECT document_id FROM operadores_puesto_autorizados
      WHERE id = ? OR document_id = ? OR REPLACE(document_id, 'V-', '') = ?
      LIMIT 1
    `).get(candidate, candidate, candidate);
    if (op && op.document_id) {
      const digits = String(op.document_id).replace(/[^0-9]/g, '');
      const worker = db.prepare(`
        SELECT id FROM workers
        WHERE document_id = ?
           OR REPLACE(REPLACE(document_id, 'V-', ''), 'E-', '') = ?
        LIMIT 1
      `).get(op.document_id, digits);
      if (worker) return worker.id;
    }
  }
  return null;
}

function getPendingEntitlementsForOperator(workerId, today) {
  const activeCamp = getActiveCampaign();
  const campaignId = activeCamp ? activeCamp.id : null;
  let rows = [];

  if (campaignId) {
    rows = db.prepare(`
      SELECT e.id, e.combo_id, e.valid_date, e.campaign_id, e.distribution_point_id, c.name as combo_name
      FROM daily_entitlements e
      JOIN combos c ON e.combo_id = c.id
      WHERE e.worker_id = ? AND e.campaign_id = ?
        AND e.status = 'pending'
        AND c.name NOT LIKE '__SYSTEM_%'
        AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.entitlement_id = e.id)
      ORDER BY c.created_at ASC, c.id ASC
    `).all(workerId, campaignId);
  } else {
    rows = db.prepare(`
      SELECT e.id, e.combo_id, e.valid_date, e.campaign_id, e.distribution_point_id, c.name as combo_name
      FROM daily_entitlements e
      JOIN combos c ON e.combo_id = c.id
      WHERE e.worker_id = ? AND e.valid_date = ?
        AND e.status = 'pending'
        AND c.is_active = 1
        AND c.name NOT LIKE '__SYSTEM_%'
        AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.entitlement_id = e.id)
      ORDER BY c.created_at ASC, c.id ASC
    `).all(workerId, today);
  }

  // Un solo derecho pendiente por combo
  const seen = new Set();
  return rows.filter(item => {
    if (seen.has(item.combo_id)) return false;
    seen.add(item.combo_id);
    return true;
  });
}

// 1. Login de operador por cédula (público, sin contraseña)
const operadorLogin = (req, res) => {
  const { document_id } = req.body || {};
  if (!document_id || !document_id.trim()) {
    return res.status(400).json({ error: 'Debe ingresar su Cédula de Identidad' });
  }

  const { formatted, digits, raw } = normalizeCedula(document_id);

  try {
    const operador = db.prepare(`
      SELECT id, document_id, full_name, mesa, role, status
      FROM operadores_puesto_autorizados
      WHERE (document_id = ? OR document_id = ? OR REPLACE(document_id, 'V-', '') = ?)
        AND role = 'operator'
        AND status = 'active'
      LIMIT 1
    `).get(formatted, raw, digits);

    if (!operador) {
      return res.status(404).json({ error: 'Cédula no registrada como operador de despacho. Acceso denegado.' });
    }

    const deviceId = req.headers['x-device-id'] || req.body.device_id || null;
    const token = generateSessionToken({
      userId: operador.id,
      role: operador.role,
      documentId: operador.document_id,
      deviceId,
      scope: 'beneficiary'
    }, 12);

    // Registrar sesión de dispositivo
    try {
      const { createDeviceSession } = require('../services/session.service');
      const jti = token.split('.')[1]; // payload contiene jti
      const payload = JSON.parse(Buffer.from(jti, 'base64url').toString());
      createDeviceSession(operador.id, deviceId || 'dispositivo_operador', 'Puesto de Despacho Manual', req.ip || '127.0.0.1', req.headers['user-agent'] || '');
    } catch (e) {}

    return res.json({
      success: true,
      message: 'Inicio de sesión de operador exitoso',
      token,
      operador: {
        id: operador.id,
        document_id: operador.document_id,
        full_name: operador.full_name,
        role: operador.role,
        mesa: operador.mesa
      },
      expires_in_hours: 12
    });
  } catch (err) {
    console.error('[OPERADOR LOGIN ERROR]', err);
    return res.status(500).json({ error: 'Error autenticando operador: ' + err.message });
  }
};

// 2. Buscar trabajador por cédula para despacho (vista minimalista del operador)
// Devuelve SOLO: nombre, cédula, departamento, cantidad de pendientes. SIN contenido de combos.
const operadorSearchWorker = (req, res) => {
  const query = req.params.cedula || req.query.cedula || req.query.q;
  if (!query) {
    return res.status(400).json({ error: 'Debe ingresar un número de cédula' });
  }

  const { digits, formatted, raw } = normalizeCedula(query);
  const today = getTodayVzla();

  try {
    const worker = db.prepare(`
      SELECT w.id, w.document_id, w.full_name, w.email, w.role, w.shift, w.status, w.worker_type,
             d.id as department_id, d.name as department_name, d.code as department_code
      FROM workers w
      LEFT JOIN departments d ON w.department_id = d.id
      WHERE w.document_id = ?
         OR w.document_id = ?
         OR w.document_id LIKE ?
         OR REPLACE(REPLACE(w.document_id, 'V-', ''), 'E-', '') = ?
      LIMIT 1
    `).get(formatted, raw, `%${digits}%`, digits);

    if (!worker) {
      return res.json({
        found: false,
        searched_term: query,
        suggested_cedula: formatted,
        message: `El funcionario con cédula "${query}" no se encuentra en la nómina institucional.`
      });
    }

    // Asegurar asignaciones para la jornada activa (o para hoy si no hay jornada)
    try {
      const { ensureTodayEntitlementsForWorker } = require('./manual_dispatch.controller');
      if (typeof ensureTodayEntitlementsForWorker === 'function') {
        ensureTodayEntitlementsForWorker(worker.id, today);
      }
    } catch (e) {
      console.warn('[OPERADOR] Aviso asegurando entitlements:', e.message);
    }

    const activeCamp = getActiveCampaign();
    const campId = activeCamp ? activeCamp.id : null;

    let pendingCount = 0;
    let totalCount = 0;
    let deliveredCount = 0;

    if (activeCamp) {
      pendingCount = db.prepare(`
        SELECT COUNT(DISTINCT e.combo_id) as cnt FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.worker_id = ? AND e.campaign_id = ?
          AND e.status = 'pending' AND c.name NOT LIKE '__SYSTEM_%'
      `).get(worker.id, campId)?.cnt || 0;

      totalCount = db.prepare(`
        SELECT COUNT(DISTINCT e.combo_id) as cnt FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.worker_id = ? AND e.campaign_id = ?
          AND e.status IN ('pending', 'claimed') AND c.name NOT LIKE '__SYSTEM_%'
      `).get(worker.id, campId)?.cnt || 0;

      deliveredCount = db.prepare(`
        SELECT COUNT(DISTINCT e.combo_id) as cnt FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.worker_id = ? AND e.campaign_id = ?
          AND e.status = 'claimed' AND c.name NOT LIKE '__SYSTEM_%'
      `).get(worker.id, campId)?.cnt || 0;
    } else {
      pendingCount = db.prepare(`
        SELECT COUNT(DISTINCT e.combo_id) as cnt FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.worker_id = ? AND e.valid_date = ?
          AND e.status = 'pending' AND c.is_active = 1 AND c.name NOT LIKE '__SYSTEM_%'
      `).get(worker.id, today)?.cnt || 0;

      totalCount = db.prepare(`
        SELECT COUNT(DISTINCT e.combo_id) as cnt FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.worker_id = ? AND e.valid_date = ?
          AND e.status IN ('pending', 'claimed') AND c.is_active = 1 AND c.name NOT LIKE '__SYSTEM_%'
      `).get(worker.id, today)?.cnt || 0;

      deliveredCount = db.prepare(`
        SELECT COUNT(DISTINCT e.combo_id) as cnt FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.worker_id = ? AND e.valid_date = ?
          AND e.status = 'claimed' AND c.is_active = 1 AND c.name NOT LIKE '__SYSTEM_%'
      `).get(worker.id, today)?.cnt || 0;
    }

    if (deliveredCount > totalCount) totalCount = deliveredCount;
    if (pendingCount > totalCount) totalCount = pendingCount;

    return res.json({
      found: true,
      worker: {
        id: worker.id,
        document_id: worker.document_id,
        full_name: worker.full_name,
        department_name: worker.department_name || 'Sin Dirección Asignada',
        worker_type: worker.worker_type || 'activo',
        shift: worker.shift || 'jornada_continua'
      },
      summary: {
        today,
        total_combos: totalCount,
        pending_combos: pendingCount,
        delivered_combos: deliveredCount,
        is_fully_delivered: totalCount > 0 && pendingCount === 0,
        has_pending: pendingCount > 0
      }
    });
  } catch (err) {
    console.error('[OPERADOR SEARCH ERROR]', err);
    res.status(500).json({ error: 'Error consultando funcionario: ' + err.message });
  }
};

// 3. Despachar / entregar todos los combos pendientes del trabajador (descontar)
// Minimalista: no requiere seleccionar combos individuales, entrega hasta 4 combos únicos activos.
const operadorDeliver = async (req, res) => {
  const { worker_id, note, delivered_by_user_id } = req.body || {};
  const today = getTodayVzla();
  const operatorUserId = resolveOperatorWorkerId(
    req.user && req.user.id,
    req.user && req.user.document_id,
    delivered_by_user_id,
    req.user && req.user.sub
  );

  if (!worker_id) {
    return res.status(400).json({ error: 'worker_id es requerido' });
  }

  try {
    const worker = db.prepare(`
      SELECT w.id, w.document_id, w.full_name, w.worker_type, d.name as department_name
      FROM workers w
      LEFT JOIN departments d ON w.department_id = d.id
      WHERE w.id = ?
    `).get(worker_id);

    if (!worker) {
      return res.status(404).json({ error: 'Trabajador no encontrado' });
    }

    // Asegurar derechos para la jornada activa (o para hoy si no hay jornada)
    try {
      const { ensureTodayEntitlementsForWorker } = require('./manual_dispatch.controller');
      if (typeof ensureTodayEntitlementsForWorker === 'function') {
        ensureTodayEntitlementsForWorker(worker.id, today);
      }
    } catch (e) {}

    const activeCamp = getActiveCampaign();
    const campaignId = activeCamp ? activeCamp.id : null;
    const comboPointMap = getCampaignComboPointMap(campaignId);
    const strictlyPending = getPendingEntitlementsForOperator(worker.id, today);

    if (strictlyPending.length === 0) {
      return res.status(400).json({
        error: 'No hay combos pendientes para entregar a este trabajador en la jornada activa. Ya fueron despachados.'
      });
    }

    const insertDelivery = db.prepare(`
      INSERT INTO deliveries (
        id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
        verification_method, signature_proof, challenge_nonce, supervisor_id,
        override_reason, is_offline_sync, delivered_at, campaign_id
      ) VALUES (?, ?, ?, ?, ?, 'manual_operador', ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, ?)
    `);
    const markCampaignComboClaimed = db.prepare(`
      UPDATE daily_entitlements
      SET status = 'claimed'
      WHERE worker_id = ? AND combo_id = ? AND (id = ? OR campaign_id = ?)
    `);
    const markSingleClaimed = db.prepare("UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?");

    const deliveredItems = [];
    const tx = db.transaction(() => {
      for (const ent of strictlyPending) {
        const deliveryId = crypto.randomUUID();
        const nonce = crypto.randomBytes(8).toString('hex');
        const sigProof = 'OPERADOR_DESPATCH_' + Date.now();
        const overrideReason = note || 'Despacho por operador de puesto de supervisión';
        const finalCampaignId = campaignId || ent.campaign_id || null;
        const finalPointId = resolveDistributionPointId(activeCamp, comboPointMap, ent.combo_id, ent.distribution_point_id);

        insertDelivery.run(
          deliveryId,
          ent.id,
          worker.id,
          finalPointId,
          operatorUserId,
          sigProof,
          nonce,
          operatorUserId,
          overrideReason,
          finalCampaignId
        );

        if (campaignId) {
          markCampaignComboClaimed.run(worker.id, ent.combo_id, ent.id, campaignId);
        } else {
          markSingleClaimed.run(ent.id);
        }

        deliveredItems.push({
          delivery_id: deliveryId,
          entitlement_id: ent.id,
          combo_id: ent.combo_id,
          combo_name: ent.combo_name,
          valid_date: ent.valid_date,
          distribution_point_id: finalPointId,
          campaign_id: finalCampaignId,
          signature_proof: sigProof,
          challenge_nonce: nonce,
          override_reason: overrideReason
        });
      }
    });
    tx();

    // Notificar evento SSE para sincronizar paneles en tiempo real
    try {
      const { notifyDeliveryStream } = require('../services/sse.service');
      notifyDeliveryStream(worker.id, {
        valid: true,
        type: 'manual_operador',
        worker_id: worker.id,
        worker_name: worker.full_name,
        document_id: worker.document_id,
        combos_delivered: deliveredItems,
        delivered_at: new Date().toISOString()
      });
    } catch (e) {}

    // Respaldo garantizado en Supabase Cloud (otras instancias/laptops lo hidratarán desde aquí)
    let cloudPersisted = false;
    try {
      const { persistDeliveries } = require('../services/cloud_sync.service');
      cloudPersisted = await persistDeliveries(deliveredItems.map(item => ({
        id: item.delivery_id,
        entitlement_id: item.entitlement_id,
        worker_id: worker.id,
        combo_id: item.combo_id,
        valid_date: item.valid_date || today,
        distribution_point_id: item.distribution_point_id,
        campaign_id: item.campaign_id || campaignId,
        delivered_by_user_id: operatorUserId,
        verification_method: 'manual_operador',
        signature_proof: item.signature_proof,
        challenge_nonce: item.challenge_nonce,
        override_reason: item.override_reason,
        delivered_at: new Date().toISOString()
      })));
      if (!cloudPersisted) {
        console.warn('[OPERADOR DELIVER] Respaldo en Supabase pendiente de reintento.');
      }
    } catch (e) {
      console.warn('[OPERADOR DELIVER CLOUD WARN]', e.message);
    }

    try {
      await cache.delPattern('kpis:*');
      await cache.delPattern('ministerial:*');
    } catch (e) {}

    return res.json({
      success: true,
      message: `¡Se entregaron ${strictlyPending.length} combo(s) a ${worker.full_name} (${worker.document_id}) con éxito!`,
      delivered_count: strictlyPending.length,
      cloud_persisted: cloudPersisted,
      worker: {
        id: worker.id,
        document_id: worker.document_id,
        full_name: worker.full_name,
        department: worker.department_name
      },
      delivered_items: deliveredItems
    });
  } catch (err) {
    console.error('[OPERADOR DELIVER ERROR]', err);
    if (err.message && err.message.includes('idx_unique_daily_claim')) {
      return res.status(409).json({ error: 'Uno de los combos ya fue registrado como entregado.' });
    }
    res.status(500).json({ error: 'Error procesando la entrega: ' + err.message });
  }
};

// 4. Descargar padrón completo de la jornada para operar sin conexión (Modo Offline)
const operadorOfflinePack = (req, res) => {
  const today = getTodayVzla();
  try {
    const activeCamp = db.prepare("SELECT id, start_date, end_date FROM delivery_campaigns WHERE status = 'en_curso' LIMIT 1").get();
    const campId = activeCamp ? activeCamp.id : null;
    const campStart = activeCamp ? activeCamp.start_date : today;
    const campEnd = activeCamp ? (activeCamp.end_date || today) : today;

    const workers = db.prepare(`
      SELECT w.id, w.document_id, w.full_name, w.worker_type,
             COALESCE(d.name, 'Sin Dirección') as department_name,
             CASE WHEN EXISTS (
               SELECT 1 FROM daily_entitlements de
               JOIN combos c ON de.combo_id = c.id
               WHERE de.worker_id = w.id 
                 AND (de.valid_date = ? OR (de.campaign_id IS NOT NULL AND de.campaign_id = ?))
                 AND de.status = 'claimed' 
                 AND c.is_active = 1
             ) OR EXISTS (
               SELECT 1 FROM deliveries del
               WHERE del.worker_id = w.id 
                 AND (del.campaign_id = ? OR (date(del.delivered_at, '-4 hours') >= date(?) AND date(del.delivered_at, '-4 hours') <= date(?)))
             ) THEN 1 ELSE 0 END as is_delivered
      FROM workers w
      LEFT JOIN departments d ON w.department_id = d.id
      WHERE w.status = 'active'
      ORDER BY w.full_name ASC
    `).all(today, campId, campId, campStart, campEnd);

    return res.json({
      success: true,
      today,
      total_workers: workers.length,
      workers
    });
  } catch (err) {
    console.error('[OPERADOR OFFLINE PACK ERROR]', err);
    return res.status(500).json({ error: 'Error generando padrón offline: ' + err.message });
  }
};

// 5. Sincronizar lote de entregas diferidas realizadas sin conexión
const operadorSyncBatch = async (req, res) => {
  const { deliveries } = req.body || {};
  const today = getTodayVzla();

  if (!Array.isArray(deliveries) || deliveries.length === 0) {
    return res.json({ success: true, processed: 0, already_delivered: 0, total: 0 });
  }

  let processed = 0;
  let alreadyDelivered = 0;
  const errors = [];
  const activeCamp = getActiveCampaign();
  const campaignId = activeCamp ? activeCamp.id : null;
  const comboPointMap = getCampaignComboPointMap(campaignId);

  for (const item of deliveries) {
    const workerId = item.worker_id || item.workerId;
    const docId = item.document_id || item.documentId;
    if (!workerId && !docId) continue;

    try {
      let worker = null;
      if (workerId) {
        worker = db.prepare("SELECT id, document_id, full_name, worker_type FROM workers WHERE id = ?").get(workerId);
      }
      if (!worker && docId) {
        const { formatted, raw, digits } = normalizeCedula(docId);
        worker = db.prepare("SELECT id, document_id, full_name, worker_type FROM workers WHERE document_id = ? OR document_id = ? OR REPLACE(document_id, 'V-', '') = ? LIMIT 1").get(formatted, raw, digits);
      }
      if (!worker) {
        errors.push({ docId, error: 'Trabajador no encontrado en el servidor' });
        continue;
      }

      // Asegurar entitlements si faltan
      try {
        const { ensureTodayEntitlementsForWorker } = require('./manual_dispatch.controller');
        if (typeof ensureTodayEntitlementsForWorker === 'function') {
          ensureTodayEntitlementsForWorker(worker.id, today);
        }
      } catch (e) {}

      const strictlyPending = getPendingEntitlementsForOperator(worker.id, today);

      if (strictlyPending.length === 0) {
        alreadyDelivered++;
        continue;
      }

      const opUserId = resolveOperatorWorkerId(
        item.delivered_by_user_id,
        req.user && req.user.id,
        req.user && req.user.document_id,
        req.user && req.user.sub
      );

      const deliveredItems = [];
      const tx = db.transaction(() => {
        for (const ent of strictlyPending) {
          const deliveryId = crypto.randomUUID();
          const nonce = crypto.randomBytes(8).toString('hex');
          const deliveredAt = item.delivered_at || new Date().toISOString();
          const sigProof = 'OFFLINE_SYNC_' + Date.now();
          const overrideReason = item.note || 'Sincronización diferida desde Puesto de Operador Offline';
          const finalCampaignId = campaignId || ent.campaign_id || null;
          const finalPointId = resolveDistributionPointId(activeCamp, comboPointMap, ent.combo_id, ent.distribution_point_id);

          db.prepare(`
            INSERT INTO deliveries (
              id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
              verification_method, signature_proof, challenge_nonce, supervisor_id,
              override_reason, is_offline_sync, delivered_at, campaign_id
            ) VALUES (?, ?, ?, ?, ?, 'manual_operador_offline', ?, ?, ?, ?, 1, ?, ?)
          `).run(
            deliveryId,
            ent.id,
            worker.id,
            finalPointId,
            opUserId,
            sigProof,
            nonce,
            opUserId,
            overrideReason,
            deliveredAt,
            finalCampaignId
          );

          if (campaignId) {
            db.prepare(`
              UPDATE daily_entitlements
              SET status = 'claimed'
              WHERE worker_id = ? AND combo_id = ? AND (id = ? OR campaign_id = ?)
            `).run(worker.id, ent.combo_id, ent.id, campaignId);
          } else {
            db.prepare("UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?").run(ent.id);
          }

          deliveredItems.push({
            delivery_id: deliveryId,
            entitlement_id: ent.id,
            combo_id: ent.combo_id,
            valid_date: ent.valid_date,
            distribution_point_id: finalPointId,
            campaign_id: finalCampaignId,
            signature_proof: sigProof,
            challenge_nonce: nonce,
            override_reason: overrideReason
          });
        }
      });
      tx();

      // Respaldo en Supabase (otras instancias lo hidratarán desde ahí)
      try {
        const { persistDeliveries } = require('../services/cloud_sync.service');
        const cloudOk = await persistDeliveries(deliveredItems.map(d => ({
          id: d.delivery_id,
          entitlement_id: d.entitlement_id,
          worker_id: worker.id,
          combo_id: d.combo_id,
          valid_date: d.valid_date || today,
          distribution_point_id: d.distribution_point_id,
          campaign_id: d.campaign_id || campaignId,
          delivered_by_user_id: opUserId,
          verification_method: 'manual_operador_offline',
          signature_proof: d.signature_proof,
          challenge_nonce: d.challenge_nonce,
          override_reason: d.override_reason,
          delivered_at: item.delivered_at || new Date().toISOString()
        })));
        if (!cloudOk) {
          console.warn('[OPERADOR SYNC BATCH] Respaldo en Supabase pendiente de reintento.');
        }
      } catch (e) {}

      processed++;
    } catch (errOne) {
      console.warn(`[SYNC ONE ERR] Error sincronizando ${docId}:`, errOne.message);
      errors.push({ docId, error: errOne.message });
    }
  }

  try {
    await cache.delPattern('kpis:*');
    await cache.delPattern('ministerial:*');
  } catch (e) {}

  return res.json({
    success: true,
    total: deliveries.length,
    processed,
    already_delivered: alreadyDelivered,
    errors: errors.length > 0 ? errors : undefined,
    message: `Sincronización finalizada: ${processed} despachos procesados, ${alreadyDelivered} ya estaban registrados.`
  });
};

module.exports = {
  operadorLogin,
  operadorSearchWorker,
  operadorDeliver,
  operadorOfflinePack,
  operadorSyncBatch
};
