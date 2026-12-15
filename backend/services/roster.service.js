// backend/services/roster.service.js
// Padrón institucional versionado por jornada.
// Directorio maestro único (workers) + snapshot congelado por campaña (campaign_rosters / campaign_roster_members).

const crypto = require('crypto');

const EXCLUDED_DOCS = "('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000', '')";

function workerConditionForTargetGroup(targetGroup) {
  let cond = `status = 'active' AND document_id NOT IN ${EXCLUDED_DOCS}`;
  if (targetGroup === 'activo') cond += ` AND worker_type = 'activo'`;
  else if (targetGroup === 'jubilado') cond += ` AND worker_type IN ('jubilado', 'pensionado')`;
  else if (targetGroup === 'contratado') cond += ` AND worker_type = 'contratado'`;
  return cond;
}

// Devuelve los trabajadores elegibles del directorio maestro para una jornada
function getEligibleWorkersForCampaign(db, campaign) {
  const cond = workerConditionForTargetGroup(campaign && campaign.target_group);
  return db.prepare(`
    SELECT w.id, w.document_id, w.full_name, w.department_id, d.name as department_name, w.worker_type, w.shift
    FROM workers w
    LEFT JOIN departments d ON w.department_id = d.id
    WHERE ${cond}
    ORDER BY w.document_id ASC
  `).all();
}

// Retorna el padrón activo (última versión) de una jornada
function getActiveRoster(db, campaignId) {
  if (!campaignId) return null;
  return db.prepare(`
    SELECT * FROM campaign_rosters
    WHERE campaign_id = ? AND status = 'active'
    ORDER BY version DESC
    LIMIT 1
  `).get(campaignId);
}

// Cuenta de beneficiarios del padrón activo (null si no existe padrón)
function getActiveRosterCount(db, campaignId) {
  const roster = getActiveRoster(db, campaignId);
  if (!roster) return null;
  if (Number.isFinite(roster.total_beneficiaries) && roster.total_beneficiaries > 0) {
    return roster.total_beneficiaries;
  }
  return db.prepare('SELECT COUNT(*) as c FROM campaign_roster_members WHERE roster_id = ?').get(roster.id)?.c || 0;
}

// Devuelve los miembros del padrón activo de una jornada
function getActiveRosterMembers(db, campaignId) {
  const roster = getActiveRoster(db, campaignId);
  if (!roster) return [];
  return db.prepare(`
    SELECT * FROM campaign_roster_members
    WHERE roster_id = ?
    ORDER BY document_id ASC
  `).all(roster.id);
}

// Crea una nueva versión de padrón para una jornada a partir de una lista de trabajadores.
// - Cierra las versiones activas previas (auditoría).
// - Inserta el padrón y su snapshot de miembros.
function createRosterVersion(db, campaign, { workers, source = 'census_load', sourceFile = null, loadedBy = null, notes = null } = {}) {
  if (!campaign || !campaign.id) throw new Error('Jornada inválida para crear padrón.');

  const list = Array.isArray(workers) ? workers : [];
  const version = (db.prepare('SELECT COALESCE(MAX(version), 0) as v FROM campaign_rosters WHERE campaign_id = ?').get(campaign.id)?.v || 0) + 1;
  const rosterId = crypto.randomUUID();
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    // Cerrar versiones activas previas
    db.prepare("UPDATE campaign_rosters SET status = 'closed' WHERE campaign_id = ? AND status = 'active'").run(campaign.id);

    db.prepare(`
      INSERT INTO campaign_rosters (id, campaign_id, version, source, source_file, status, total_beneficiaries, loaded_by, loaded_at, notes)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
    `).run(rosterId, campaign.id, version, source, sourceFile || null, list.length, loadedBy || null, now, notes || null);

    const insMember = db.prepare(`
      INSERT OR IGNORE INTO campaign_roster_members (roster_id, worker_id, document_id, full_name, department_id, department_name, worker_type, shift)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const w of list) {
      insMember.run(
        rosterId,
        w.id,
        w.document_id || '',
        w.full_name || '',
        w.department_id || null,
        w.department_name || null,
        w.worker_type || 'activo',
        w.shift || 'jornada_continua'
      );
    }
  });
  tx();

  return db.prepare('SELECT * FROM campaign_rosters WHERE id = ?').get(rosterId);
}

// Determina si la jornada ya tiene entregas (para decidir si se puede reemplazar el padrón libremente)
function hasDeliveriesForCampaign(db, campaign) {
  if (!campaign || !campaign.id) return false;
  const direct = db.prepare('SELECT 1 FROM deliveries WHERE campaign_id = ? LIMIT 1').get(campaign.id);
  if (direct) return true;
  // Entregas vinculadas por asignaciones de esa jornada en su rango de fechas
  return Boolean(db.prepare(`
    SELECT 1 FROM deliveries d
    JOIN daily_entitlements de ON d.entitlement_id = de.id
    WHERE (de.campaign_id = ?)
       OR (date(d.delivered_at, '-4 hours') BETWEEN date(?) AND date(?))
    LIMIT 1
  `).get(campaign.id, campaign.start_date || '', campaign.end_date || ''));
}

module.exports = {
  EXCLUDED_DOCS,
  workerConditionForTargetGroup,
  getEligibleWorkersForCampaign,
  getActiveRoster,
  getActiveRosterCount,
  getActiveRosterMembers,
  createRosterVersion,
  hasDeliveriesForCampaign
};
