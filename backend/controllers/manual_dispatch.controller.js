// backend/controllers/manual_dispatch.controller.js
// Controlador para despacho manual de combos por cédula e incorporación rápida a nómina
// Diseñado para contingencia y primera jornada de entrega sin QR/NFC.

const crypto = require('crypto');
const { db } = require('../db');
const { resetDeliveriesAndSeedToday } = require('../reset-and-seed-today');
const { cache } = require('../services/cache.service');
const { getCampaignPeriodMetrics } = require('../services/campaign_metrics.service');
const rosterService = require('../services/roster.service');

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

// Helpers de alcance de jornada activa (multi-combo, independiente de combos.is_active)
function getActiveCampaign() {
  return db.prepare(`
    SELECT c.id, c.name, c.combo_id, c.start_date, c.end_date, c.distribution_point_id, c.target_group,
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
    if (row.combo_id && row.distribution_point_id) {
      pointMap.set(row.combo_id, row.distribution_point_id);
    }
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

// 1. Búsqueda de trabajador por cédula
const searchWorkerByCedula = (req, res) => {
  const query = req.params.cedula || req.query.cedula || req.query.q;
  if (!query) {
    return res.status(400).json({ error: 'Debe ingresar un número de cédula' });
  }

  const { digits, formatted, raw } = normalizeCedula(query);
  const today = getTodayVzla();

  try {
    // Buscar trabajador por coincidencia de cédula (exacta, formateada o dígitos)
    let worker = db.prepare(`
      SELECT 
        w.id, w.document_id, w.full_name, w.email, w.role, w.shift, w.status, w.worker_type,
        w.phone_number, w.job_title,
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
        message: `El trabajador con cédula "${query}" no fue encontrado en la base de datos.`
      });
    }

    // Asegurar asignaciones del trabajador para la jornada activa (o para hoy si no hay jornada)
    ensureTodayEntitlementsForWorker(worker.id, today);

    const activeCamp = getActiveCampaign();
    const campId = activeCamp ? activeCamp.id : null;
    let entitlements = [];

    if (activeCamp) {
      // Los combos de la jornada activa son válidos aunque su flag global is_active esté desactivado
      const rows = db.prepare(`
        SELECT
          e.id as entitlement_id, e.shift, e.valid_date,
          c.id as combo_id, c.name as combo_name, c.category, c.items_detail,
          c.icon, c.weight_kg, c.mesa_name,
          d.id as delivery_id, d.delivered_at,
          d.verification_method, d.override_reason,
          sup.full_name as supervisor_name,
          CASE WHEN d.id IS NOT NULL OR e.status = 'claimed' THEN 'claimed' ELSE 'pending' END as status
        FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        LEFT JOIN deliveries d ON d.entitlement_id = e.id
        LEFT JOIN workers sup ON d.delivered_by_user_id = sup.id
        WHERE e.worker_id = ?
          AND e.campaign_id = ?
          AND c.name NOT LIKE '__SYSTEM_%'
        ORDER BY c.created_at ASC, c.id ASC, date(e.valid_date) ASC
      `).all(worker.id, campId);

      // Un registro por combo: si alguna fila figura reclamada, prevalece sobre pendientes duplicados
      const byCombo = new Map();
      for (const row of rows) {
        const prev = byCombo.get(row.combo_id);
        if (!prev || (prev.status !== 'claimed' && row.status === 'claimed')) {
          byCombo.set(row.combo_id, row);
        }
      }
      entitlements = Array.from(byCombo.values());
    } else {
      const rows = db.prepare(`
        SELECT
          e.id as entitlement_id, e.shift, e.valid_date,
          c.id as combo_id, c.name as combo_name, c.category, c.items_detail,
          c.icon, c.weight_kg, c.mesa_name,
          d.id as delivery_id, d.delivered_at,
          d.verification_method, d.override_reason,
          sup.full_name as supervisor_name,
          CASE WHEN d.id IS NOT NULL OR e.status = 'claimed' THEN 'claimed' ELSE 'pending' END as status
        FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        LEFT JOIN deliveries d ON d.entitlement_id = e.id
        LEFT JOIN workers sup ON d.delivered_by_user_id = sup.id
        WHERE e.worker_id = ? AND e.valid_date = ?
          AND c.name NOT LIKE '__SYSTEM_%'
          AND (c.is_active = 1 OR d.id IS NOT NULL)
        ORDER BY c.created_at ASC, c.id ASC
      `).all(worker.id, today);
      const byCombo = new Map();
      for (const row of rows) {
        const prev = byCombo.get(row.combo_id);
        if (!prev || (prev.status !== 'claimed' && row.status === 'claimed')) {
          byCombo.set(row.combo_id, row);
        }
      }
      entitlements = Array.from(byCombo.values());
    }

    const totalCombos = entitlements.length;
    const claimedCombos = entitlements.filter(e => e.status === 'claimed').length;
    const pendingCombos = entitlements.filter(e => e.status === 'pending').length;

    return res.json({
      found: true,
      worker,
      summary: {
        today,
        total_combos: totalCombos,
        claimed_combos: claimedCombos,
        pending_combos: pendingCombos,
        is_fully_delivered: totalCombos > 0 && pendingCombos === 0,
        has_partial_delivery: claimedCombos > 0 && pendingCombos > 0
      },
      entitlements
    });
  } catch (err) {
    console.error('[MANUAL SEARCH ERROR]', err);
    res.status(500).json({ error: 'Error consultando trabajador: ' + err.message });
  }
};

// 2. Despachar / Entregar combos manualmente y descontar
const deliverManualCombos = async (req, res) => {
  const { worker_id, entitlement_ids, quantity, note, supervisor_id } = req.body;
  const today = getTodayVzla();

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

    const activeCampaign = getActiveCampaign();
    const campaignId = activeCampaign ? activeCampaign.id : null;
    const campaignComboIds = campaignId ? getCampaignComboIds(campaignId) : [];
    const campaignComboPointMap = getCampaignComboPointMap(campaignId);

    // Buscar derechos pendientes del trabajador dentro de la jornada activa (o de hoy si no hay jornada)
    let pendingCandidates = [];
    const requestedEntitlementIds = Array.isArray(entitlement_ids)
      ? entitlement_ids.filter(Boolean)
      : [];

    if (requestedEntitlementIds.length > 0) {
      const placeholders = requestedEntitlementIds.map(() => '?').join(',');
      const params = [...requestedEntitlementIds, worker_id];
      let scopeSql = '';
      if (campaignId) {
        scopeSql = ' AND e.campaign_id = ?';
        params.push(campaignId);
      } else {
        scopeSql = ' AND e.valid_date = ?';
        params.push(today);
      }
      pendingCandidates = db.prepare(`
        SELECT e.id, e.combo_id, e.valid_date, e.campaign_id, e.distribution_point_id, c.name as combo_name
        FROM daily_entitlements e
        JOIN combos c ON e.combo_id = c.id
        WHERE e.id IN (${placeholders}) AND e.worker_id = ?
          AND e.status = 'pending'
          AND c.name NOT LIKE '__SYSTEM_%'
          AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.entitlement_id = e.id)
          ${scopeSql}
        ORDER BY c.created_at ASC, c.id ASC
      `).all(...params);
    } else {
      const rawLimit = parseInt(quantity, 10);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 50;
      if (campaignId) {
        pendingCandidates = db.prepare(`
          SELECT e.id, e.combo_id, e.valid_date, e.campaign_id, e.distribution_point_id, c.name as combo_name
          FROM daily_entitlements e
          JOIN combos c ON e.combo_id = c.id
          WHERE e.worker_id = ? AND e.campaign_id = ?
            AND e.status = 'pending'
            AND c.name NOT LIKE '__SYSTEM_%'
            AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.entitlement_id = e.id)
          ORDER BY c.created_at ASC, c.id ASC
          LIMIT ?
        `).all(worker_id, campaignId, limit);
      } else {
        pendingCandidates = db.prepare(`
          SELECT e.id, e.combo_id, e.valid_date, e.campaign_id, e.distribution_point_id, c.name as combo_name
          FROM daily_entitlements e
          JOIN combos c ON e.combo_id = c.id
          WHERE e.worker_id = ? AND e.valid_date = ?
            AND e.status = 'pending'
            AND c.is_active = 1
            AND c.name NOT LIKE '__SYSTEM_%'
            AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.entitlement_id = e.id)
          ORDER BY c.created_at ASC, c.id ASC
          LIMIT ?
        `).all(worker_id, today, limit);
      }
    }

    // Máximo un derecho pendiente por tipo de combo
    const seenCombos = new Set();
    const strictlyPending = [];
    for (const item of pendingCandidates) {
      if (seenCombos.has(item.combo_id)) continue;
      seenCombos.add(item.combo_id);
      strictlyPending.push(item);
    }

    if (strictlyPending.length === 0) {
      return res.status(400).json({
        error: 'No hay combos pendientes para entregar a este trabajador en la jornada activa. Ya fueron despachados o no tiene asignación.'
      });
    }

    const operatorId = (req.user && req.user.id) || supervisor_id || null;

    const deliveredItems = [];
    const insertDelivery = db.prepare(`
      INSERT INTO deliveries (
        id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
        verification_method, signature_proof, challenge_nonce, supervisor_id,
        override_reason, is_offline_sync, delivered_at, campaign_id
      ) VALUES (?, ?, ?, ?, ?, 'manual_rrhh', ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, ?)
    `);
    const markCampaignComboClaimed = db.prepare(`
      UPDATE daily_entitlements
      SET status = 'claimed'
      WHERE worker_id = ? AND combo_id = ? AND (id = ? OR campaign_id = ?)
    `);
    const markSingleClaimed = db.prepare("UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?");

    const tx = db.transaction(() => {
      for (const ent of strictlyPending) {
        const deliveryId = crypto.randomUUID();
        const nonce = crypto.randomBytes(8).toString('hex');
        const finalCampaignId = campaignId || ent.campaign_id || null;
        const finalPointId = resolveDistributionPointId(
          activeCampaign,
          campaignComboPointMap,
          ent.combo_id,
          ent.distribution_point_id
        );

        insertDelivery.run(
          deliveryId,
          ent.id,
          worker.id,
          finalPointId,
          operatorId,
          'MANUAL_RRHH_DISPATCH_' + Date.now(),
          nonce,
          supervisor_id || operatorId || null,
          note || 'Despacho manual RRHH - Primera Jornada',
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
          campaign_id: finalCampaignId
        });
      }
    });

    tx();

    // Notificar evento a clientes SSE conectados
    try {
      const { notifyDeliveryStream } = require('../services/sse.service');
      notifyDeliveryStream(worker.id, {
        valid: true,
        type: 'manual_rrhh',
        worker_id: worker.id,
        worker_name: worker.full_name,
        document_id: worker.document_id,
        combos_delivered: deliveredItems,
        delivered_at: new Date().toISOString()
      });
    } catch (e) {}

    // Consultar resumen actualizado dentro del alcance de la jornada
    let remainingPending = 0;
    if (campaignId) {
      remainingPending = db.prepare(
        "SELECT COUNT(DISTINCT combo_id) as c FROM daily_entitlements WHERE worker_id = ? AND campaign_id = ? AND status = 'pending'"
      ).get(worker.id, campaignId)?.c || 0;
    } else {
      remainingPending = db.prepare(
        "SELECT COUNT(*) as c FROM daily_entitlements WHERE worker_id = ? AND valid_date = ? AND status = 'pending'"
      ).get(worker.id, today)?.c || 0;
    }

    // Respaldo garantizado en Supabase Cloud con AWAIT (Vercel Serverless)
    try {
      const { persistDeliveries } = require('../services/cloud_sync.service');
      await persistDeliveries(deliveredItems.map(item => ({
        id: item.delivery_id,
        entitlement_id: item.entitlement_id,
        worker_id: worker.id,
        combo_id: item.combo_id,
        valid_date: item.valid_date,
        distribution_point_id: item.distribution_point_id,
        campaign_id: item.campaign_id || campaignId,
        delivered_by_user_id: operatorId,
        override_reason: note || 'Despacho manual RRHH',
        verification_method: 'manual_rrhh',
        delivered_at: new Date().toISOString()
      })));
    } catch (e) {
      console.warn('[MANUAL DISPATCH CLOUD PERSIST WARN]', e.message);
    }

    try {
      await cache.delPattern('kpis:*');
      await cache.delPattern('ministerial:*');
    } catch (e) {}

    return res.json({
      success: true,
      message: `¡Se entregaron ${strictlyPending.length} combo(s) a ${worker.full_name} (${worker.document_id}) con éxito!`,
      delivered_count: strictlyPending.length,
      remaining_pending: remainingPending,
      delivered_items: deliveredItems,
      worker: {
        id: worker.id,
        document_id: worker.document_id,
        full_name: worker.full_name,
        department: worker.department_name
      }
    });
  } catch (err) {
    console.error('[MANUAL DISPATCH ERROR]', err);
    if (err.message && err.message.includes('idx_unique_daily_claim')) {
      return res.status(409).json({ error: 'Alerta de duplicidad: uno de los combos ya fue registrado como entregado.' });
    }
    res.status(500).json({ error: 'Error procesando la entrega: ' + err.message });
  }
};

// 3. Incorporación rápida a nómina y despacho inmediato
const incorporateAndDeliver = async (req, res) => {
  const {
    document_id,
    full_name,
    department_id,
    department_name,
    worker_type,
    shift,
    phone_number,
    combos_qty,
    deliver_now,
    note,
    supervisor_id
  } = req.body;

  if (!document_id || !full_name) {
    return res.status(400).json({ error: 'Cédula y Nombres y Apellidos son obligatorios' });
  }

  const { digits, formatted } = normalizeCedula(document_id);
  const cleanName = full_name.trim();
  const today = getTodayVzla();

  try {
    // Verificar si ya existe
    const existing = db.prepare("SELECT id, document_id, full_name FROM workers WHERE document_id = ? OR REPLACE(REPLACE(document_id, 'V-', ''), 'E-', '') = ?").get(formatted, digits);
    if (existing) {
      return res.status(409).json({
        error: `Ya existe un funcionario registrado con esa cédula: ${existing.full_name} (${existing.document_id})`,
        worker_id: existing.id
      });
    }

    // Resolver departamento
    let depId = department_id;
    if (!depId && department_name) {
      const existingDep = db.prepare("SELECT id FROM departments WHERE name LIKE ?").get(`%${department_name.trim()}%`);
      if (existingDep) {
        depId = existingDep.id;
      } else {
        depId = crypto.randomUUID();
        const depCode = 'DEP_' + crypto.randomBytes(3).toString('hex').toUpperCase();
        db.prepare("INSERT INTO departments (id, code, name) VALUES (?, ?, ?)").run(depId, depCode, department_name.trim());
      }
    }

    const workerId = crypto.randomUUID();
    const workerEmail = `${digits}@mippci.gob.ve`;

    // 1. Insertar trabajador
    db.prepare(`
      INSERT INTO workers (
        id, document_id, full_name, email, department_id, shift, status, worker_type, role, has_smartphone, phone_number
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 'worker', 1, ?)
    `).run(
      workerId,
      formatted,
      cleanName,
      workerEmail,
      depId || null,
      shift || 'jornada_continua',
      worker_type || 'activo',
      phone_number || null
    );

    // 2. Asignar todos los combos activos del catálogo institucional para hoy
    const activeCombos = db.prepare("SELECT id, name FROM combos WHERE is_active = 1").all();

    const insEnt = db.prepare(`
      INSERT INTO daily_entitlements (id, worker_id, combo_id, valid_date, shift, status)
      VALUES (?, ?, ?, ?, ?, 'pending')
    `);

    const createdEnts = [];
    for (const c of activeCombos) {
      const entId = crypto.randomUUID();
      insEnt.run(entId, workerId, c.id, today, 'jornada_continua');
      createdEnts.push({ id: entId, combo_id: c.id, name: c.name });
    }

    // 3. Si se marcó despacho inmediato, entregar de una vez
    const shouldDeliver = deliver_now === true || deliver_now === 'true' || deliver_now === 1;
    let deliveredCount = 0;

    if (shouldDeliver) {
      const distPoint = db.prepare("SELECT id FROM distribution_points LIMIT 1").get();
      const distPointId = distPoint ? distPoint.id : '550e8400-e29b-41d4-a716-446655440000';
      const insertDelivery = db.prepare(`
        INSERT INTO deliveries (
          id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
          verification_method, signature_proof, challenge_nonce, supervisor_id,
          override_reason, is_offline_sync, delivered_at
        ) VALUES (?, ?, ?, ?, ?, 'manual_incorporation_rrhh', ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)
      `);
      const markClaimed = db.prepare("UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?");

      for (const ent of createdEnts) {
        const dId = crypto.randomUUID();
        insertDelivery.run(
          dId,
          ent.id,
          workerId,
          distPointId,
          supervisor_id || null,
          'INCORPORATION_MANUAL_' + Date.now(),
          crypto.randomBytes(8).toString('hex'),
          supervisor_id || null,
          note || 'Incorporación directa en jornada RRHH'
        );
        markClaimed.run(ent.id);
        deliveredCount++;
      }
    }

    // Sincronizar nuevo trabajador con Supabase Cloud si está disponible
    try {
      const { supabase, isSupabaseConfigured } = require('../supabase');
      if (isSupabaseConfigured() && supabase) {
        supabase.from('workers').insert([{
          id: workerId,
          document_id: formatted,
          full_name: cleanName,
          email: workerEmail,
          department_id: depId || null,
          worker_type: worker_type || 'activo',
          status: 'active',
          role: 'worker'
        }]).catch(() => {});
      }
    } catch (e) {}

    const workerRecord = db.prepare(`
      SELECT w.*, d.name as department_name 
      FROM workers w 
      LEFT JOIN departments d ON w.department_id = d.id 
      WHERE w.id = ?
    `).get(workerId);

    try {
      await cache.delPattern('kpis:*');
      await cache.delPattern('ministerial:*');
    } catch (e) {}

    return res.status(201).json({
      success: true,
      message: shouldDeliver 
        ? `Trabajador ${cleanName} (${formatted}) incorporado a nómina y ${deliveredCount} combo(s) despachado(s) exitosamente.`
        : `Trabajador ${cleanName} (${formatted}) incorporado a nómina con ${createdEnts.length} combo(s) asignado(s).`,
      worker: workerRecord,
      delivered_immediately: shouldDeliver,
      delivered_count: deliveredCount,
      combos_assigned: createdEnts.length
    });

  } catch (err) {
    console.error('[INCORPORATION ERROR]', err);
    res.status(500).json({ error: 'Error incorporando trabajador: ' + err.message });
  }
};

let lastSummaryCloudSyncMs = 0;

// 4. Estadísticas del día y lista de despachos recientes
const getTodayStatsAndRecent = async (req, res) => {
  const todayVzla = getTodayVzla();
  const today = todayVzla;
  let cloudSyncWarning = null;

  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Detectar si existe una Jornada Activa en curso:
    let activeCampToday = db.prepare(`
      SELECT c.id, c.name, c.target_group, c.start_date, c.end_date, c.combo_id 
      FROM delivery_campaigns c
      WHERE c.status = 'en_curso'
      ORDER BY c.created_at DESC
      LIMIT 1
    `).get();

    if (activeCampToday && activeCampToday.end_date < todayVzla) {
      try {
        db.prepare("UPDATE delivery_campaigns SET end_date = ? WHERE id = ?").run(todayVzla, activeCampToday.id);
        activeCampToday.end_date = todayVzla;
      } catch (e) {}
    }

    const campId = activeCampToday ? activeCampToday.id : null;
    const campStartDate = activeCampToday ? activeCampToday.start_date : todayVzla;
    const campEndDate = activeCampToday ? (activeCampToday.end_date || todayVzla) : todayVzla;

    // Resiliencia Serverless (Vercel Cold-Start / Multi-Contenedor):
    // Sincronizar entregas reales de la jornada activa desde Supabase Cloud
    try {
      const localCount = db.prepare(`
        SELECT COUNT(*) as c FROM deliveries d
        WHERE (
          date(d.delivered_at, '-4 hours') = ? 
          OR d.delivered_at = ?
          OR (d.campaign_id IS NOT NULL AND d.campaign_id = ?)
          OR (date(d.delivered_at, '-4 hours') >= ? AND date(d.delivered_at, '-4 hours') <= ?)
        )
      `).get(todayVzla, todayVzla, campId, campStartDate, campEndDate)?.c || 0;

      if (localCount === 0) {
        const { cloudHydrationPromise } = require('../db');
        if (cloudHydrationPromise) {
          await Promise.race([
            cloudHydrationPromise,
            new Promise((resolve) => setTimeout(resolve, 800))
          ]);
        }
      }

      const nowMs = Date.now();
      const shouldSyncCloud = localCount === 0 || (nowMs - lastSummaryCloudSyncMs > 5000);
      if (shouldSyncCloud) {
        const { supabase, isSupabaseConfigured, fetchAllRows } = require('../supabase');
        if (isSupabaseConfigured() && supabase) {
          lastSummaryCloudSyncMs = nowMs;
          const startOfCampVzlaUtc = `${campStartDate}T04:00:00.000Z`;
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout Supabase')), 6000));
          const queryPromise = fetchAllRows('deliveries', {
            orderBy: 'delivered_at',
            ascending: false,
            filters: (q) => q.gte('delivered_at', startOfCampVzlaUtc)
          });
          const remoteDeliveries = await Promise.race([queryPromise, timeoutPromise]);
          if (Array.isArray(remoteDeliveries)) {
            const { hydrateRemoteDeliveries } = require('../services/delivery_hydration.service');
            const hydration = await hydrateRemoteDeliveries(db, remoteDeliveries);
            if (hydration && hydration.failed > 0) {
              cloudSyncWarning = `${hydration.failed} entrega(s) remotas no pudieron importarse al resumen local.`;
              console.warn('[SUMMARY CLOUD HYDRATION WARN]', hydration);
            }
            if (hydration && hydration.synced > 0) {
              console.log(`[SUMMARY CLOUD HYDRATION] ${hydration.synced} entrega(s) importadas desde Supabase Cloud.`);
            }
          }
        }
      }
    } catch (sbSyncErr) {
      cloudSyncWarning = 'No se pudo consultar Supabase Cloud para actualizar las entregas.';
      console.warn('[SUMMARY CLOUD SYNC WARN]', sbSyncErr && sbSyncErr.message ? sbSyncErr.message : sbSyncErr);
    }

    const totalWorkers = db.prepare("SELECT COUNT(*) as c FROM workers WHERE status = 'active' AND document_id NOT IN ('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000', '')").get().c;

    // Beneficiarios en Nómina según el padrón cargado de la jornada activa (directorio único + snapshot versionado)
    if (campId && !rosterService.getActiveRoster(db, campId)) {
      try { await rosterService.hydrateRostersFromCloud(db); } catch (e) {}
    }
    const activeRoster = rosterService.getActiveRoster(db, campId);
    const rosterLoaded = Boolean(activeRoster);
    const activeRosterCount = rosterService.getActiveRosterCount(db, campId);
    const beneficiariesInPayroll = rosterLoaded ? activeRosterCount : totalWorkers;

    // Fuente de verdad unificada para entregas REALES de la jornada de hoy (Hora Venezuela):
    // Excluye fixtures E2E, cuentas técnicas y entregas sintéticas (AUTO_INTEGRITY_SYNC)
    const rawDeliveries = db.prepare(`
      SELECT 
        d.id as delivery_id,
        d.delivered_at,
        COALESCE(d.verification_method, 'passkey_qr') as verification_method,
        d.override_reason,
        w.document_id,
        COALESCE(NULLIF(TRIM(w.full_name), ''), 'Funcionario C.I. ' || w.document_id) as full_name,
        COALESCE(w.worker_type, 'activo') as worker_type,
        COALESCE(dep.name, 'Nómina Central') as department_name,
        COALESCE(c.name, 'Bolsa de Víveres Secos (Canasta Básica MIPPCI)') as combo_name, 
        COALESCE(c.icon, '📦') as combo_icon,
        sup.full_name as supervisor_name
      FROM deliveries d
      JOIN workers w ON d.worker_id = w.id
      LEFT JOIN daily_entitlements e ON d.entitlement_id = e.id
      LEFT JOIN combos c ON COALESCE(e.combo_id, (SELECT id FROM combos WHERE is_active = 1 LIMIT 1)) = c.id
      LEFT JOIN departments dep ON w.department_id = dep.id
      LEFT JOIN workers sup ON d.delivered_by_user_id = sup.id
      WHERE (
        (date(d.delivered_at, '-4 hours') = ? OR d.delivered_at = ?)
        OR (d.campaign_id IS NOT NULL AND d.campaign_id = ?)
        OR (date(d.delivered_at, '-4 hours') >= ? AND date(d.delivered_at, '-4 hours') <= ?)
      )
      AND w.document_id IS NOT NULL 
      AND w.document_id NOT IN ('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000', '')
      AND d.id NOT LIKE 'e2e-%'
      AND COALESCE(d.signature_proof, '') NOT LIKE '%TEST%'
      AND COALESCE(d.signature_proof, '') != 'AUTO_INTEGRITY_SYNC'
      ORDER BY d.delivered_at DESC
      LIMIT 6000
    `).all(todayVzla, todayVzla, campId, campStartDate, campEndDate);

    // Contar combos entregados directamente de rawDeliveries
    const totalCombosDelivered = rawDeliveries.length;

    let totalAssigned = 0;
    let activeCombosCount = db.prepare("SELECT COUNT(*) as c FROM combos WHERE is_active = 1 AND name NOT LIKE '__SYSTEM_%'").get()?.c || 1;
    if (activeCampToday) {
      const campCombosCount = db.prepare("SELECT COUNT(*) as c FROM campaign_combos WHERE campaign_id = ?").get(activeCampToday.id)?.c || 0;
      if (campCombosCount > 0) activeCombosCount = campCombosCount;

      // Beneficiarios: usar padrón cargado si existe; si no, contar trabajadores elegibles del directorio maestro
      let eligibleCampWorkers;
      if (rosterLoaded) {
        eligibleCampWorkers = activeRosterCount;
      } else {
        let campWorkersCond = "status = 'active' AND document_id NOT IN ('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000', '')";
        if (activeCampToday.target_group === 'activo') campWorkersCond += " AND worker_type = 'activo'";
        else if (activeCampToday.target_group === 'jubilado') campWorkersCond += " AND worker_type IN ('jubilado', 'pensionado')";
        else if (activeCampToday.target_group === 'contratado') campWorkersCond += " AND worker_type = 'contratado'";
        eligibleCampWorkers = db.prepare(`SELECT COUNT(*) as c FROM workers WHERE ${campWorkersCond}`).get()?.c || totalWorkers;
      }
      totalAssigned = eligibleCampWorkers * activeCombosCount;
    } else {
      // Combos Programados = Total de beneficiarios × cantidad de combos activos del catálogo
      totalAssigned = beneficiariesInPayroll * activeCombosCount;
    }

    // Combos Pendientes = Remanente real de combos (Combos Programados - Combos Entregados)
    const totalPending = Math.max(0, totalAssigned - totalCombosDelivered);

    // Agrupar entregas por funcionario y momento de despacho para simplificar la vista
    const groupedMap = new Map();
    for (const d of rawDeliveries) {
      const timeKey = (d.delivered_at || '').substring(0, 19);
      const groupKey = `${d.document_id}_${timeKey}`;

      if (!groupedMap.has(groupKey)) {
        groupedMap.set(groupKey, {
          delivery_id: d.delivery_id,
          delivered_at: d.delivered_at,
          verification_method: d.verification_method,
          override_reason: d.override_reason,
          document_id: d.document_id,
          full_name: d.full_name,
          worker_type: d.worker_type,
          department_name: d.department_name,
          supervisor_name: d.supervisor_name,
          combos_count: 0,
          combos: []
        });
      }

      const grp = groupedMap.get(groupKey);
      grp.combos_count++;
      grp.combos.push({
        name: d.combo_name,
        icon: d.combo_icon || '🍱'
      });
    }

    const recentDeliveries = Array.from(groupedMap.values()).slice(0, 100);
    const uniqueWorkersAttended = new Set(rawDeliveries.map(d => d.document_id)).size;

    res.json({
      success: true,
      today,
      stats: {
        total_workers: beneficiariesInPayroll,
        roster_loaded: rosterLoaded,
        roster_version: activeRoster ? activeRoster.version : null,
        roster_total: activeRoster ? activeRoster.total_beneficiaries : null,
        active_combos_count: activeCombosCount,
        combos_programmed: totalAssigned,
        combos_assigned_today: totalAssigned,
        combos_delivered_today: totalCombosDelivered,
        combos_pending_today: totalPending,
        workers_attended_today: uniqueWorkersAttended || Math.floor(totalCombosDelivered / (activeCombosCount || 4))
      },
      cloud_sync_ok: !cloudSyncWarning,
      cloud_sync_warning: cloudSyncWarning,
      recent_deliveries: recentDeliveries
    });
  } catch (err) {
    console.error('[STATS ERROR]', err);
    res.status(500).json({ error: err.message });
  }
};

// 5B. Resumen de TODAS las jornadas institucionales (orden cronológico, activa primero)
const getJornadasSummary = async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Refrescar jornadas locales desde la nube antes de listar (para reflejar la jornada activa más reciente)
    try {
      const { syncCampaignsFromCloud } = require('../controllers/campaigns.controller');
      await syncCampaignsFromCloud();
    } catch (e) {
      console.warn('[JORNADAS SUMMARY] No se pudo sincronizar jornadas desde la nube:', e.message);
    }

    const campaigns = db.prepare(`
      SELECT c.*, dp.name as point_name, dp.location_code as point_code
      FROM delivery_campaigns c
      LEFT JOIN distribution_points dp ON c.distribution_point_id = dp.id
      ORDER BY
        CASE c.status
          WHEN 'en_curso' THEN 0
          WHEN 'programada' THEN 1
          WHEN 'suspendida' THEN 2
          ELSE 3
        END,
        c.start_date DESC,
        c.created_at DESC
    `).all();

    const EXCLUDED_DOCS = "('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000', '')";

    const result = campaigns.map((camp) => {
      // Combos vinculados a esta jornada (multi-combo)
      let campCombos = [];
      try {
        campCombos = db.prepare(`
          SELECT cb.id, cb.name, cb.category, cb.icon, cb.weight_kg, cb.mesa_name,
                 cc.distribution_point_id, dp2.name as point_name
          FROM campaign_combos cc
          JOIN combos cb ON cc.combo_id = cb.id
          LEFT JOIN distribution_points dp2 ON cc.distribution_point_id = dp2.id
          WHERE cc.campaign_id = ?
          ORDER BY cb.created_at ASC, cb.id ASC
        `).all(camp.id);
      } catch (e) {}

      if (campCombos.length === 0 && camp.combo_id) {
        const direct = db.prepare('SELECT id, name, category, icon, weight_kg, mesa_name FROM combos WHERE id = ?').get(camp.combo_id);
        if (direct) campCombos = [{ ...direct, distribution_point_id: camp.distribution_point_id, point_name: camp.point_name }];
      }

      // Beneficiarios en nómina: padrón cargado de la jornada si existe; si no, trabajadores elegibles del directorio maestro
      const roster = rosterService.getActiveRoster(db, camp.id);
      const rosterCount = rosterService.getActiveRosterCount(db, camp.id);
      const rosterLoaded = Boolean(roster);

      let workerCondition = "status = 'active' AND document_id NOT IN " + EXCLUDED_DOCS;
      if (camp.target_group === 'activo') workerCondition += " AND worker_type = 'activo'";
      else if (camp.target_group === 'jubilado') workerCondition += " AND worker_type IN ('jubilado', 'pensionado')";
      else if (camp.target_group === 'contratado') workerCondition += " AND worker_type = 'contratado'";

      const eligibleWorkers = db.prepare(`SELECT COUNT(*) as count FROM workers WHERE ${workerCondition}`).get().count;
      const totalEligible = rosterLoaded ? rosterCount : eligibleWorkers;

      const comboIds = campCombos.map((c) => c.id);
      const { entitlements, deliveryStats } = getCampaignPeriodMetrics(db, camp, comboIds);

      const combosCount = campCombos.length || 0;
      const totalCombosProgramados = combosCount > 0 ? (totalEligible * combosCount) : 0;
      const totalCombosDelivered = deliveryStats ? (deliveryStats.total_deliveries || 0) : 0;
      const totalCombosRemaining = Math.max(0, totalCombosProgramados - totalCombosDelivered);

      return {
        id: camp.id,
        name: camp.name,
        description: camp.description,
        status: camp.status,
        target_group: camp.target_group,
        start_date: camp.start_date,
        end_date: camp.end_date,
        created_at: camp.created_at,
        point_name: camp.point_name,
        combos: campCombos,
        combos_count: combosCount,
        total_eligible: totalEligible,
        roster_loaded: rosterLoaded,
        roster_version: roster ? roster.version : null,
        roster_total: roster ? roster.total_beneficiaries : null,
        roster_source: roster ? roster.source : null,
        total_combos_programados: totalCombosProgramados,
        total_combos_delivered: totalCombosDelivered,
        total_combos_remaining: totalCombosRemaining,
        workers_claimed: Math.max(
          entitlements ? (entitlements.claimed_count || 0) : 0,
          deliveryStats ? (deliveryStats.delivered_workers || 0) : 0
        )
      };
    });

    res.json({ success: true, jornadas: result });
  } catch (err) {
    console.error('[JORNADAS SUMMARY ERROR]', err);
    res.status(500).json({ error: err.message });
  }
};

// 5C. Consultar el padrón (versión activa) de una jornada
const getCampaignRoster = async (req, res) => {
  const { id } = req.params;
  try {
    const campaign = db.prepare('SELECT id, name, target_group, start_date, end_date FROM delivery_campaigns WHERE id = ?').get(id);
    if (!campaign) return res.status(404).json({ error: 'Jornada no encontrada.' });

    if (!rosterService.getActiveRoster(db, id)) {
      try { await rosterService.hydrateRostersFromCloud(db); } catch (e) {}
    }
    const roster = rosterService.getActiveRoster(db, id);
    const members = roster ? rosterService.getActiveRosterMembers(db, id) : [];

    res.json({
      success: true,
      campaign,
      roster: roster || null,
      roster_loaded: Boolean(roster),
      total_beneficiaries: roster
        ? roster.total_beneficiaries
        : rosterService.getEligibleWorkersForCampaign(db, campaign).length,
      members_count: members.length,
      members
    });
  } catch (err) {
    console.error('[ROSTER GET ERROR]', err);
    res.status(500).json({ error: err.message });
  }
};

// 5D. Crear nueva versión de padrón a partir del directorio maestro (carga previa de la jornada)
const snapshotCampaignRoster = async (req, res) => {
  const { id } = req.params;
  const { worker_ids, loaded_by, source_file, notes } = req.body || {};
  try {
    const campaign = db.prepare('SELECT * FROM delivery_campaigns WHERE id = ?').get(id);
    if (!campaign) return res.status(404).json({ error: 'Jornada no encontrada.' });

    let workers;
    if (Array.isArray(worker_ids) && worker_ids.length > 0) {
      const placeholders = worker_ids.map(() => '?').join(',');
      workers = db.prepare(`
        SELECT w.id, w.document_id, w.full_name, w.department_id, d.name as department_name, w.worker_type, w.shift
        FROM workers w
        LEFT JOIN departments d ON w.department_id = d.id
        WHERE w.id IN (${placeholders})
      `).all(...worker_ids);
    } else {
      workers = rosterService.getEligibleWorkersForCampaign(db, campaign);
    }

    if (!workers || workers.length === 0) {
      return res.status(400).json({ error: 'No hay beneficiarios elegibles para crear el padrón de esta jornada.' });
    }

    const hasDeliveries = rosterService.hasDeliveriesForCampaign(db, campaign);
    const loadedBy = loaded_by || (req.user ? (req.user.document_id || req.user.id || req.user.name) : null);
    const roster = rosterService.createRosterVersion(db, campaign, {
      workers,
      source: 'census_load',
      sourceFile: source_file || null,
      loadedBy,
      notes: notes || null
    });

    try {
      await rosterService.syncRostersToCloud(db);
      const { syncCampaignsToCloud } = require('./campaigns.controller');
      await syncCampaignsToCloud();
    } catch (syncErr) {
      console.warn('[ROSTER SNAPSHOT CLOUD SYNC WARN]', syncErr.message);
    }

    res.status(201).json({
      success: true,
      message: `Padrón de la jornada cargado con ${roster.total_beneficiaries} beneficiarios (versión ${roster.version}).`,
      roster,
      has_deliveries: hasDeliveries
    });
  } catch (err) {
    console.error('[ROSTER SNAPSHOT ERROR]', err);
    res.status(500).json({ error: err.message });
  }
};

// 5. Reiniciar todas las entregas a 0 (Acción crítica protegida con clave de seguridad y RBAC)
const resetDeliveriesAction = async (req, res) => {
  const { key, pin, password } = req.body || {};
  const providedKey = String(key || pin || password || '').trim();
  const configuredSecret = String(
    process.env.SYSTEM_RESET_SECRET
    || (process.env.NODE_ENV === 'test' ? '0578' : '')
  ).trim();

  if (
    !configuredSecret
    || process.env.ALLOW_DESTRUCTIVE_DELIVERY_RESET !== 'true'
    || (process.env.NODE_ENV === 'production' && (configuredSecret.length < 16 || configuredSecret === '0578'))
  ) {
    return res.status(503).json({
      success: false,
      error: 'El reinicio destructivo de entregas está deshabilitado. Configure una aprobación operativa explícita.',
      code: 'DELIVERY_RESET_DISABLED'
    });
  }

  if (!providedKey || providedKey !== configuredSecret) {
    return res.status(403).json({
      success: false,
      error: 'Clave de seguridad de reinicio no válida o denegada.'
    });
  }

  try {
    const result = await resetDeliveriesAndSeedToday({ confirmed: true });
    lastSummaryCloudSyncMs = 0;
    try {
      await cache.delPattern('kpis:*');
      await cache.delPattern('ministerial:*');
      await cache.delPattern('campaigns:*');
    } catch (e) {}

    res.json({
      success: true,
      message: 'Todas las entregas han sido reiniciadas a 0. Asignaciones de hoy preparadas en estado pendiente.',
      data: result
    });
  } catch (err) {
    console.error('[RESET ERROR]', err);
    res.status(500).json({ error: 'Error reiniciando entregas: ' + err.message });
  }
};

// Helper interno para asegurar que el trabajador tenga asignaciones para hoy
function ensureTodayEntitlementsForWorker(workerId, today) {
  try {
    const activeCamp = getActiveCampaign();
    let targetCombos = [];
    let campaignId = null;
    let validityDate = today;

    if (activeCamp) {
      campaignId = activeCamp.id;

      // Si el trabajador ya tiene asignaciones en esta jornada (pendientes o reclamadas), no duplicar
      const existingCampaignEnt = db.prepare(
        'SELECT COUNT(*) as c FROM daily_entitlements WHERE worker_id = ? AND campaign_id = ?'
      ).get(workerId, campaignId)?.c || 0;
      if (existingCampaignEnt > 0) return;

      const comboIds = getCampaignComboIds(campaignId);
      if (comboIds.length > 0) {
        const placeholders = comboIds.map(() => '?').join(',');
        targetCombos = db.prepare(`
          SELECT cb.id, cb.name
          FROM combos cb
          WHERE cb.id IN (${placeholders}) AND cb.name NOT LIKE '__SYSTEM_%'
          ORDER BY cb.created_at ASC, cb.id ASC
        `).all(...comboIds);
      } else if (activeCamp.combo_id) {
        const directCb = db.prepare(
          "SELECT id, name FROM combos WHERE id = ? AND name NOT LIKE '__SYSTEM_%'"
        ).get(activeCamp.combo_id);
        if (directCb) targetCombos = [directCb];
      }

      // Si la jornada no tiene combos válidos, nunca caer al catálogo general
      if (targetCombos.length === 0) return;

      if (activeCamp.start_date && today < activeCamp.start_date) validityDate = activeCamp.start_date;
      else if (activeCamp.end_date && today > activeCamp.end_date) validityDate = activeCamp.end_date;
    } else {
      targetCombos = db.prepare(`
        SELECT id, name FROM combos
        WHERE is_active = 1 AND name NOT LIKE '__SYSTEM_%'
        ORDER BY created_at ASC, id ASC
      `).all();
      if (targetCombos.length === 0) return;
    }

    const comboPointMap = getCampaignComboPointMap(campaignId);
    const ins = db.prepare(`
      INSERT OR IGNORE INTO daily_entitlements (id, worker_id, combo_id, valid_date, shift, status, campaign_id, distribution_point_id)
      VALUES (?, ?, ?, ?, 'jornada_continua', 'pending', ?, ?)
    `);
    const findExisting = db.prepare(`
      SELECT id, campaign_id FROM daily_entitlements
      WHERE worker_id = ? AND combo_id = ? AND valid_date = ?
    `);
    const adoptExisting = db.prepare(`
      UPDATE daily_entitlements
      SET campaign_id = ?, distribution_point_id = COALESCE(distribution_point_id, ?)
      WHERE id = ? AND campaign_id IS NULL
    `);

    const newEnts = [];
    for (const combo of targetCombos) {
      const pointId = resolveDistributionPointId(activeCamp, comboPointMap, combo.id, null);
      const entId = crypto.randomUUID();
      const r = ins.run(entId, workerId, combo.id, validityDate, campaignId, pointId);
      if (r.changes > 0) {
        newEnts.push({
          id: entId,
          worker_id: workerId,
          combo_id: combo.id,
          valid_date: validityDate,
          shift: 'jornada_continua',
          status: 'pending',
          campaign_id: campaignId
        });
      } else if (campaignId) {
        // Ya existía un derecho genérico del mismo día/combo: vincularlo a la jornada activa
        const existing = findExisting.get(workerId, combo.id, validityDate);
        if (existing && existing.id) {
          const adopted = adoptExisting.run(campaignId, pointId, existing.id);
          if (adopted.changes > 0) {
            newEnts.push({
              id: existing.id,
              worker_id: workerId,
              combo_id: combo.id,
              valid_date: validityDate,
              shift: 'jornada_continua',
              status: 'pending',
              campaign_id: campaignId
            });
          }
        }
      }
    }

    // Sincronizar de forma asíncrona en Supabase si está disponible
    if (newEnts.length > 0) {
      try {
        const { supabase, isSupabaseConfigured } = require('../supabase');
        if (isSupabaseConfigured() && supabase) {
          const payload = newEnts.map(e => ({
            id: e.id,
            worker_id: e.worker_id,
            combo_id: e.combo_id,
            valid_date: e.valid_date,
            shift: e.shift,
            status: e.status,
            ...(e.campaign_id ? { campaign_id: e.campaign_id } : {})
          }));
          supabase.from('daily_entitlements').upsert(payload, { onConflict: 'worker_id,valid_date,shift,combo_id' }).catch(() => {});
        }
      } catch (e) {}
    }
  } catch (e) {
    console.warn('[ENSURE ENTITLEMENTS WARNING]', e.message);
  }
}

module.exports = {
  searchWorkerByCedula,
  deliverManualCombos,
  incorporateAndDeliver,
  getTodayStatsAndRecent,
  getJornadasSummary,
  getCampaignRoster,
  snapshotCampaignRoster,
  resetDeliveriesAction,
  ensureTodayEntitlementsForWorker
};
