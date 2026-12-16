// backend/services/delivery_hydration.service.js
// Hidratación resiliente de asignaciones y entregas desde Supabase Cloud hacia SQLite local.
// Regla: nunca elimina registros locales; resuelve entitlements por ID remoto o clave natural
// (worker_id + combo_id + valid_date + campaign_id) para soportar múltiples instancias/laptops.

function toChunks(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Hidrata asignaciones (daily_entitlements) remotas en la base local.
 * Devuelve un Map<remoteEntitlementId, localEntitlementId>.
 */
function syncRemoteEntitlements(db, entitlementRows = []) {
  const remoteToLocalId = new Map();
  if (!Array.isArray(entitlementRows) || entitlementRows.length === 0) {
    return remoteToLocalId;
  }

  const findLocalById = db.prepare('SELECT id, status FROM daily_entitlements WHERE id = ?');
  const findLocalByNaturalKey = db.prepare(`
    SELECT id, status FROM daily_entitlements
    WHERE worker_id = ? AND combo_id = ? AND valid_date = ?
    ORDER BY
      CASE WHEN campaign_id = ? THEN 0 ELSE 1 END,
      CASE WHEN status = 'claimed' THEN 0 ELSE 1 END,
      id ASC
    LIMIT 1
  `);
  const insertIgnore = db.prepare(`
    INSERT OR IGNORE INTO daily_entitlements (
      id, worker_id, combo_id, valid_date, shift, status, campaign_id, distribution_point_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const markClaimed = db.prepare("UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?");

  const tx = db.transaction((rows) => {
    for (const ent of rows) {
      if (!ent) continue;
      const remoteId = ent.id;
      const workerId = ent.worker_id;
      const comboId = ent.combo_id;
      const validDate = ent.valid_date;
      if (!remoteId || !workerId || !comboId || !validDate) continue;

      const normalizedStatus = ent.status === 'claimed' ? 'claimed' : (ent.status || 'pending');
      let local = findLocalById.get(remoteId);

      if (!local) {
        try {
          insertIgnore.run(
            remoteId,
            workerId,
            comboId,
            validDate,
            ent.shift || 'jornada_continua',
            normalizedStatus,
            ent.campaign_id || null,
            ent.distribution_point_id || null
          );
        } catch (insertErr) {
          // Conflicto con otra restricción (clave natural, FK, etc.); se intenta resolver abajo
        }
        local = findLocalById.get(remoteId);
      }

      if (!local) {
        // Misma asignación lógica con otro ID local: resolver por clave natural
        local = findLocalByNaturalKey.get(workerId, comboId, validDate, ent.campaign_id || null);
      }

      if (local) {
        if (normalizedStatus === 'claimed' && local.status !== 'claimed') {
          try { markClaimed.run(local.id); } catch (e) {}
          local.status = 'claimed';
        }
        remoteToLocalId.set(remoteId, local.id);
      }
    }
  });

  tx(entitlementRows);
  return remoteToLocalId;
}

/**
 * Sincroniza entregas remotas hacia SQLite local.
 * Acepta options.entitlements (filas remotas de daily_entitlements) para hidratar
 * entitlements faltantes o resolver IDs distintos por clave natural.
 */
function syncRemoteDeliveries(db, snapshot, options = {}) {
  if (!snapshot || snapshot.ok !== true || !Array.isArray(snapshot.rows)) {
    return { skipped: true, synced: 0, failed: 0, errors: [] };
  }

  const rows = snapshot.rows;
  if (rows.length === 0) {
    // Un snapshot vacío no es permiso para borrar historial local.
    return { skipped: false, synced: 0, failed: 0, errors: [] };
  }

  const entitlementRows = Array.isArray(options.entitlements) ? options.entitlements : [];
  const remoteToLocalEntitlement = entitlementRows.length > 0
    ? syncRemoteEntitlements(db, entitlementRows)
    : new Map();

  const findEntitlementById = db.prepare('SELECT id FROM daily_entitlements WHERE id = ?');
  const checkDistributionPoint = db.prepare('SELECT id FROM distribution_points WHERE id = ?');
  const checkWorker = db.prepare('SELECT id FROM workers WHERE id = ?');
  const fallbackPointRow = db.prepare('SELECT id FROM distribution_points LIMIT 1').get();
  const fallbackPointId = fallbackPointRow ? fallbackPointRow.id : '550e8400-e29b-41d4-a716-446655440000';

  const insertDelivery = db.prepare(`
    INSERT OR IGNORE INTO deliveries (
      id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
      verification_method, signature_proof, challenge_nonce, is_offline_sync,
      delivered_at, campaign_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const markClaimed = db.prepare(
    "UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?"
  );

  const syncTransaction = db.transaction(deliveryRows => {
    let synced = 0;
    let failed = 0;
    const errors = [];

    for (const delivery of deliveryRows) {
      try {
        if (!delivery || !delivery.id || !delivery.worker_id) {
          failed++;
          if (errors.length < 5) errors.push({ id: delivery && delivery.id, reason: 'Entrega remota incompleta' });
          continue;
        }

        let localEntitlementId = delivery.entitlement_id || null;
        if (localEntitlementId && remoteToLocalEntitlement.has(localEntitlementId)) {
          localEntitlementId = remoteToLocalEntitlement.get(localEntitlementId);
        }

        const entitlement = localEntitlementId ? findEntitlementById.get(localEntitlementId) : null;
        if (!entitlement) {
          failed++;
          if (errors.length < 5) {
            errors.push({ id: delivery.id, reason: 'Asignación local no encontrada para la entrega remota' });
          }
          continue;
        }

        // Verificar worker local (la FK de deliveries es estricta)
        if (!checkWorker.get(delivery.worker_id)) {
          failed++;
          if (errors.length < 5) {
            errors.push({ id: delivery.id, reason: 'Trabajador local no encontrado para la entrega remota' });
          }
          continue;
        }

        let distPointId = delivery.distribution_point_id || null;
        if (!distPointId || !checkDistributionPoint.get(distPointId)) {
          distPointId = fallbackPointId;
        }

        let deliveredBy = delivery.delivered_by_user_id || null;
        if (deliveredBy && !checkWorker.get(deliveredBy)) {
          deliveredBy = null;
        }

        const result = insertDelivery.run(
          delivery.id,
          entitlement.id,
          delivery.worker_id,
          distPointId,
          deliveredBy,
          delivery.verification_method || 'passkey_qr',
          delivery.signature_proof || null,
          delivery.challenge_nonce || null,
          delivery.is_offline_sync ? 1 : 0,
          delivery.delivered_at || null,
          delivery.campaign_id || null
        );
        synced += result.changes || 0;
        markClaimed.run(entitlement.id);
      } catch (rowErr) {
        failed++;
        if (errors.length < 5) {
          errors.push({ id: delivery && delivery.id, reason: rowErr.message });
        }
      }
    }

    return { synced, failed, errors };
  });

  const result = syncTransaction(rows);
  return { skipped: false, ...result };
}

/**
 * Consulta en Supabase únicamente las asignaciones referenciadas por entregas remotas
 * que no existan localmente y luego sincroniza las entregas.
 */
async function hydrateRemoteDeliveries(db, remoteDeliveries, options = {}) {
  if (!Array.isArray(remoteDeliveries) || remoteDeliveries.length === 0) {
    return syncRemoteDeliveries(db, { ok: true, rows: [] });
  }

  const referencedEntitlementIds = [...new Set(
    remoteDeliveries.map(d => d && d.entitlement_id).filter(Boolean)
  )];

  let missingEntitlementIds = referencedEntitlementIds;
  try {
    const existingLocalIds = new Set();
    for (const chunk of toChunks(referencedEntitlementIds, 400)) {
      if (chunk.length === 0) continue;
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db.prepare(`SELECT id FROM daily_entitlements WHERE id IN (${placeholders})`).all(...chunk);
      for (const row of rows) existingLocalIds.add(row.id);
    }
    missingEntitlementIds = referencedEntitlementIds.filter(id => !existingLocalIds.has(id));
  } catch (e) {
    // Si falla la consulta local, se intentará resolver con todas las referencias
  }

  let entitlementRows = [];
  if (missingEntitlementIds.length > 0) {
    try {
      const { supabase, isSupabaseConfigured, fetchAllRows } = require('../supabase');
      if (isSupabaseConfigured() && supabase) {
        for (const chunk of toChunks(missingEntitlementIds, 80)) {
          try {
            const rows = await fetchAllRows('daily_entitlements', {
              pageSize: options.entitlementPageSize || 1000,
              maxPages: 5,
              filters: (q) => q.in('id', chunk)
            });
            if (Array.isArray(rows)) entitlementRows = entitlementRows.concat(rows);
          } catch (chunkErr) {
            console.warn('[DELIVERY HYDRATION] No se pudieron consultar asignaciones remotas:', chunkErr.message);
          }
        }
      }
    } catch (e) {}
  }

  return syncRemoteDeliveries(
    db,
    { ok: true, rows: remoteDeliveries },
    { entitlements: entitlementRows }
  );
}

module.exports = {
  syncRemoteDeliveries,
  syncRemoteEntitlements,
  hydrateRemoteDeliveries
};
