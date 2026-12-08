const crypto = require('crypto');
const { db } = require('../db');
const fp = require('../services/fingerprint.service');
const { ensureTodayEntitlementsForWorker } = require('./manual_dispatch.controller');
const {
  encryptFingerprintTemplate,
  decryptFingerprintTemplate
} = require('../services/fingerprint_crypto.service');

// Autorizaciones biometricas de corta duracion y un solo uso.
// Se mantienen en memoria porque el lector ZK4500 solo existe en este servidor.
const CHALLENGE_TTL_MS = Number(process.env.ZKFP_CHALLENGE_TTL_MS) || 60000;
const challenges = new Map();

function getTodayVzla() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date());
}

function cleanupChallenges() {
  const now = Date.now();
  for (const [id, challenge] of challenges) {
    if (challenge.expiresAt <= now) challenges.delete(id);
  }
}

function createChallenge(workerId, operatorId) {
  cleanupChallenges();
  const id = crypto.randomUUID();
  challenges.set(id, {
    workerId,
    operatorId,
    expiresAt: Date.now() + CHALLENGE_TTL_MS,
    used: false
  });
  return id;
}

function consumeChallenge(challengeId, operatorId) {
  cleanupChallenges();
  const challenge = challenges.get(challengeId);
  if (!challenge) return null;
  if (challenge.used || challenge.expiresAt <= Date.now()) {
    challenges.delete(challengeId);
    return null;
  }
  if (challenge.operatorId !== operatorId) return null;

  challenge.used = true;
  challenges.delete(challengeId);
  return challenge;
}

function getWorker(workerId) {
  return db.prepare(`
    SELECT w.id, w.document_id, w.full_name, w.role, w.shift, w.status, w.worker_type,
           d.id as department_id, d.name as department_name
    FROM workers w
    LEFT JOIN departments d ON w.department_id = d.id
    WHERE w.id = ? AND w.status = 'active'
  `).get(workerId);
}

function getActiveCampaign() {
  return db.prepare("SELECT id, start_date, end_date FROM delivery_campaigns WHERE status = 'en_curso' LIMIT 1").get();
}

/**
 * Devuelve las asignaciones pendientes de la jornada para un trabajador.
 * Si ya tiene una entrega registrada en la jornada activa, no se vuelven a
 * ofrecer combos para evitar una doble entrega.
 */
function getPendingEntitlements(workerId, today) {
  try {
    ensureTodayEntitlementsForWorker(workerId, today);
  } catch (e) {
    console.warn('[FINGERPRINT] Aviso asegurando asignaciones:', e.message);
  }

  const activeCamp = getActiveCampaign();
  const campId = activeCamp ? activeCamp.id : null;
  const campStart = activeCamp ? activeCamp.start_date : today;
  const campEnd = activeCamp ? (activeCamp.end_date || today) : today;

  let deliveredInCamp = 0;
  if (activeCamp) {
    deliveredInCamp = db.prepare(`
      SELECT COUNT(DISTINCT d.id) as cnt
      FROM deliveries d
      WHERE d.worker_id = ?
        AND (d.campaign_id = ? OR (date(d.delivered_at, '-4 hours') >= date(?) AND date(d.delivered_at, '-4 hours') <= date(?)))
    `).get(workerId, campId, campStart, campEnd)?.cnt || 0;
  }

  if (deliveredInCamp > 0) {
    return { pending: [], total: deliveredInCamp, delivered: deliveredInCamp, campaignId: campId };
  }

  let pendingSql = `
    SELECT MIN(e.id) as entitlement_id, e.combo_id, c.name as combo_name, c.category, c.icon
    FROM daily_entitlements e
    JOIN combos c ON e.combo_id = c.id
    WHERE e.worker_id = ? AND e.valid_date = ? AND e.status = 'pending'
      AND c.is_active = 1 AND c.name NOT LIKE '__SYSTEM_%'
  `;
  const pendingParams = [workerId, today];

  let totalSql = `
    SELECT COUNT(DISTINCT e.combo_id) as cnt
    FROM daily_entitlements e
    JOIN combos c ON e.combo_id = c.id
    WHERE e.worker_id = ? AND e.valid_date = ?
      AND c.is_active = 1 AND c.name NOT LIKE '__SYSTEM_%'
  `;
  const totalParams = [workerId, today];

  if (activeCamp) {
    const campaignFilter = `
      AND (e.campaign_id = ? OR e.combo_id IN (
        SELECT combo_id FROM campaign_combos WHERE campaign_id = ?
        UNION
        SELECT combo_id FROM delivery_campaigns WHERE id = ? AND combo_id IS NOT NULL
      ))
    `;
    pendingSql += campaignFilter;
    totalSql += campaignFilter;
    pendingParams.push(activeCamp.id, activeCamp.id, activeCamp.id);
    totalParams.push(activeCamp.id, activeCamp.id, activeCamp.id);
  }

  pendingSql += ` GROUP BY e.combo_id ORDER BY c.created_at ASC, c.id ASC LIMIT 4`;

  const pending = db.prepare(pendingSql).all(...pendingParams);
  const total = db.prepare(totalSql).get(...totalParams)?.cnt || pending.length;

  return {
    pending,
    total: Math.max(total, pending.length),
    delivered: Math.max(0, total - pending.length),
    campaignId: campId
  };
}

function resolveOperatorWorkerId(user) {
  if (!user) return null;
  try {
    const worker = db.prepare('SELECT id FROM workers WHERE id = ? OR document_id = ? LIMIT 1')
      .get(user.id, user.document_id);
    return worker ? worker.id : null;
  } catch {
    return null;
  }
}

const enroll = async (req, res) => {
  const { worker_id } = req.body;
  if (!worker_id) return res.status(400).json({ error: 'worker_id requerido' });
  try {
    const cap = await fp.capture();
    if (!cap || typeof cap.template !== 'string' || !cap.template) {
      return res.status(502).json({ error: 'El SDK no devolvio una plantilla de huella valida.' });
    }
    if (!process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY) {
      return res.status(503).json({
        error: 'El cifrado de plantillas biométricas no está configurado.',
        code: 'FINGERPRINT_ENCRYPTION_NOT_CONFIGURED'
      });
    }
    const storedTemplate = encryptFingerprintTemplate(
      cap.template,
      process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY
    );
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO fingerprint_templates (id, worker_id, template_base64, finger_index) VALUES (?,?,?,1)').run(id, worker_id, storedTemplate);
    res.json({ success: true, id, worker_id, quality: cap.size ?? null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};

const verify = async (req, res) => {
  const { worker_id } = req.body;
  if (!worker_id) return res.status(400).json({ error: 'worker_id requerido' });
  try {
    const tpl = db.prepare('SELECT template_base64 FROM fingerprint_templates WHERE worker_id=? AND status="active" LIMIT 1').get(worker_id);
    if (!tpl) return res.status(404).json({ error: 'Sin plantilla' });
    const template = decryptFingerprintTemplate(
      tpl.template_base64,
      process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY
    );
    const r = await fp.verify(template);
    const matched = r.match === true || (typeof r.score === 'number' && r.score > 0);
    res.json({ success: matched, score: r.score, ret: matched ? 0 : -1 });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};

/**
 * Captura una huella, identifica al trabajador sin recibir cedula ni worker_id
 * desde el navegador y prepara una autorizacion de un solo uso para descontar.
 */
const identify = async (req, res) => {
  const operatorId = req.user && req.user.id;
  if (!operatorId) {
    return res.status(401).json({ error: 'Sesion de operador requerida.' });
  }

  try {
    const storedTemplates = db.prepare(`
      SELECT f.id, f.worker_id, f.template_base64
      FROM fingerprint_templates f
      JOIN workers w ON w.id = f.worker_id
      WHERE f.status = 'active' AND w.status = 'active'
    `).all();

    const templates = storedTemplates.map(template => ({
      ...template,
      template_base64: decryptFingerprintTemplate(
        template.template_base64,
        process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY
      )
    }));

    if (templates.length === 0) {
      return res.status(409).json({
        error: 'No hay huellas enroladas. Registre al menos una huella antes de usar este modo.'
      });
    }

    let result;
    try {
      result = await fp.identify(templates);
    } catch (e) {
      console.error('[FINGERPRINT IDENTIFY ERROR]', e.message);
      return res.status(503).json({ error: e.message });
    }

    if (!result.matched) {
      if (result.ambiguous) {
        return res.status(409).json({
          error: 'Coincidencia biometrica ambigua. Repita la lectura o solicite apoyo al supervisor.'
        });
      }
      return res.status(404).json({
        error: 'Huella no reconocida. Verifique que el funcionario este enrolado.'
      });
    }

    const worker = getWorker(result.worker_id);
    if (!worker) {
      return res.status(404).json({ error: 'El funcionario identificado no esta activo.' });
    }

    const today = getTodayVzla();
    const { pending, total, delivered } = getPendingEntitlements(worker.id, today);
    const hasPending = pending.length > 0;

    let challengeId = null;
    if (hasPending) {
      challengeId = createChallenge(worker.id, operatorId);
    }

    return res.json({
      success: true,
      matched: true,
      worker: {
        id: worker.id,
        document_id: worker.document_id,
        full_name: worker.full_name,
        department_name: worker.department_name || 'Sin Direccion Asignada',
        worker_type: worker.worker_type || 'activo'
      },
      summary: {
        today,
        total_combos: total,
        pending_combos: pending.length,
        delivered_combos: delivered,
        has_pending: hasPending,
        is_fully_delivered: !hasPending
      },
      entitlements: pending.map(item => ({
        entitlement_id: item.entitlement_id,
        combo_id: item.combo_id,
        combo_name: item.combo_name,
        category: item.category,
        icon: item.icon
      })),
      challenge_id: challengeId,
      expires_in: challengeId ? Math.round(CHALLENGE_TTL_MS / 1000) : 0
    });
  } catch (err) {
    console.error('[FINGERPRINT IDENTIFY ERROR]', err);
    return res.status(500).json({ error: 'Error identificando la huella: ' + err.message });
  }
};

/**
 * Consume la autorizacion biometrica y registra el descuento de forma atomica.
 * Vuelve a consultar las asignaciones pendientes en el servidor; no confia en
 * los IDs de beneficios enviados por el navegador.
 */
const deliverByIdentity = async (req, res) => {
  const { challenge_id } = req.body || {};
  const operatorId = req.user && req.user.id;

  if (!operatorId) {
    return res.status(401).json({ error: 'Sesion de operador requerida.' });
  }
  if (!challenge_id) {
    return res.status(400).json({ error: 'challenge_id es requerido.' });
  }

  const challenge = consumeChallenge(challenge_id, operatorId);
  if (!challenge) {
    return res.status(401).json({
      error: 'Autorizacion biometrica invalida, expirada o ya utilizada. Vuelva a escanear la huella.'
    });
  }

  const today = getTodayVzla();

  try {
    const worker = getWorker(challenge.workerId);
    if (!worker) {
      return res.status(404).json({ error: 'El funcionario identificado no esta activo.' });
    }

    const activeTemplate = db.prepare(
      "SELECT 1 FROM fingerprint_templates WHERE worker_id = ? AND status = 'active' LIMIT 1"
    ).get(worker.id);
    if (!activeTemplate) {
      return res.status(409).json({ error: 'La huella del funcionario ya no esta activa. Vuelva a enrolarla.' });
    }

    const { pending, campaignId } = getPendingEntitlements(worker.id, today);
    if (pending.length === 0) {
      return res.status(409).json({
        error: 'No hay combos pendientes para entregar hoy a este funcionario. Ya fueron despachados.'
      });
    }

    const distPoint = db.prepare('SELECT id FROM distribution_points LIMIT 1').get();
    const distPointId = distPoint ? distPoint.id : '550e8400-e29b-41d4-a716-446655440000';

    const operatorWorkerId = resolveOperatorWorkerId(req.user);
    const operatorLabel = [req.user.document_id, req.user.full_name].filter(Boolean).join(' - ');
    const overrideReason = `Identificacion biometrica ZK4500 por operador ${operatorLabel || operatorId}`;
    const signatureProof = `FINGERPRINT_ZK4500:${operatorId}:${challenge_id}`;

    const insertDelivery = db.prepare(`
      INSERT INTO deliveries (
        id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
        verification_method, signature_proof, challenge_nonce, supervisor_id,
        override_reason, is_offline_sync, delivered_at, campaign_id
      ) VALUES (?, ?, ?, ?, ?, 'fingerprint_zk4500', ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, ?)
    `);

    const markClaimed = db.prepare(`
      UPDATE daily_entitlements
      SET status = 'claimed'
      WHERE worker_id = ? AND valid_date = ? AND combo_id = ?
    `);

    const deliveredItems = [];
    const tx = db.transaction(() => {
      for (const ent of pending) {
        const deliveryId = crypto.randomUUID();
        insertDelivery.run(
          deliveryId,
          ent.entitlement_id,
          worker.id,
          distPointId,
          operatorWorkerId,
          signatureProof,
          challenge_id,
          operatorWorkerId,
          overrideReason,
          campaignId
        );
        markClaimed.run(worker.id, today, ent.combo_id);
        deliveredItems.push({
          delivery_id: deliveryId,
          entitlement_id: ent.entitlement_id,
          combo_id: ent.combo_id,
          combo_name: ent.combo_name
        });
      }
    });

    tx();

    try {
      const { notifyDeliveryStream } = require('../services/sse.service');
      notifyDeliveryStream(worker.id, {
        valid: true,
        type: 'fingerprint_zk4500',
        worker_id: worker.id,
        worker_name: worker.full_name,
        document_id: worker.document_id,
        combos_delivered: deliveredItems,
        delivered_at: new Date().toISOString()
      });
    } catch (e) {}

    try {
      const { persistDeliveries } = require('../services/cloud_sync.service');
      await persistDeliveries(deliveredItems.map(item => ({
        id: item.delivery_id,
        entitlement_id: item.entitlement_id,
        worker_id: worker.id,
        combo_id: item.combo_id,
        campaign_id: campaignId,
        delivered_by_user_id: operatorWorkerId,
        verification_method: 'fingerprint_zk4500',
        signature_proof: signatureProof,
        challenge_nonce: challenge_id,
        override_reason: overrideReason,
        delivered_at: new Date().toISOString()
      })));
    } catch (e) {
      console.warn('[FINGERPRINT DELIVER CLOUD WARN]', e.message);
    }

    try {
      const { cache } = require('../services/cache.service');
      await cache.delPattern('kpis:*');
      await cache.delPattern('ministerial:*');
    } catch (e) {}

    return res.json({
      success: true,
      message: `Se entregaron ${deliveredItems.length} combo(s) a ${worker.full_name} (${worker.document_id}) mediante huella digital.`,
      delivered_count: deliveredItems.length,
      worker: {
        id: worker.id,
        document_id: worker.document_id,
        full_name: worker.full_name,
        department: worker.department_name
      },
      delivered_items: deliveredItems
    });
  } catch (err) {
    console.error('[FINGERPRINT DELIVER ERROR]', err);
    if (err.message && err.message.includes('idx_unique_daily_claim')) {
      return res.status(409).json({ error: 'Uno de los combos ya fue registrado como entregado.' });
    }
    return res.status(500).json({ error: 'Error procesando la entrega biometrica: ' + err.message });
  }
};

module.exports = {
  enroll,
  verify,
  identify,
  deliverByIdentity
};
