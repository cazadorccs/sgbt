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

const ROSTERS_STORE_UUID = 'c0000000-ca11-4000-8000-000000000005';
const ROSTERS_STORE_NAME = '__SYSTEM_ROSTERS_STORE__';

function buildActiveRostersSnapshot(db) {
  const rosters = db.prepare("SELECT * FROM campaign_rosters WHERE status = 'active'").all();
  const members = [];
  const selectMembers = db.prepare('SELECT * FROM campaign_roster_members WHERE roster_id = ?');
  for (const roster of rosters) {
    const rows = selectMembers.all(roster.id);
    for (const row of rows) members.push(row);
  }
  return { rosters, members };
}

// Persiste en Supabase el snapshot de los padrones activos (para instancias serverless/multinodo)
async function syncRostersToCloud(db, supabaseClient = null) {
  let client = supabaseClient;
  if (!client) {
    try {
      const { supabase, isSupabaseConfigured } = require('../supabase');
      if (!isSupabaseConfigured() || !supabase) return false;
      client = supabase;
    } catch (e) {
      return false;
    }
  }
  try {
    const snapshot = buildActiveRostersSnapshot(db);
    const payload = JSON.stringify({
      rosters: snapshot.rosters,
      members: snapshot.members,
      updated_at: new Date().toISOString()
    });
    const { error } = await client.from('combos').upsert({
      id: ROSTERS_STORE_UUID,
      name: ROSTERS_STORE_NAME,
      category: 'bolsa_viveres',
      description: payload,
      calories: 0,
      dietary_info: 'Cloud State Store',
      is_active: false
    }, { onConflict: 'id' });
    if (error) throw new Error(error.message);
    console.log(`[ROSTER CLOUD SYNC] ${snapshot.rosters.length} padrón(es) activos y ${snapshot.members.length} miembros sincronizados.`);
    return true;
  } catch (err) {
    console.warn('[ROSTER CLOUD SYNC WARN]', err.message);
    return false;
  }
}

// Restaura desde Supabase los padrones activos cuando la instancia local no los tiene o están desactualizados
async function hydrateRostersFromCloud(db, options = {}) {
  let client;
  try {
    const { supabase } = require('../supabase');
    if (!supabase) return { hydrated: 0, skipped: true };
    client = supabase;
  } catch (e) {
    return { hydrated: 0, skipped: true };
  }

  const meta = Array.isArray(options.meta) ? options.meta : null;
  let needsFetch = true;
  if (meta && meta.length > 0) {
    needsFetch = meta.some(m => {
      if (!m || !m.campaign_id) return false;
      const local = db.prepare(
        "SELECT id, version FROM campaign_rosters WHERE campaign_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1"
      ).get(m.campaign_id);
      if (!local) return true;
      if (local.id === m.id) return false;
      return Number(m.version || 0) > Number(local.version || 0);
    });
  } else {
    const localActiveCount = db.prepare("SELECT COUNT(*) as c FROM campaign_rosters WHERE status = 'active'").get()?.c || 0;
    needsFetch = localActiveCount === 0;
  }
  if (!needsFetch) return { hydrated: 0, skipped: true };

  try {
    const { data, error } = await client
      .from('combos')
      .select('description')
      .eq('id', ROSTERS_STORE_UUID)
      .maybeSingle();
    if (error || !data || !data.description) return { hydrated: 0, skipped: false };

    let parsed;
    try { parsed = JSON.parse(data.description); } catch (e) { return { hydrated: 0, skipped: false }; }
    const rosters = Array.isArray(parsed.rosters) ? parsed.rosters : [];
    const members = Array.isArray(parsed.members) ? parsed.members : [];
    if (rosters.length === 0) return { hydrated: 0, skipped: false };

    const membersByRoster = new Map();
    for (const m of members) {
      if (!m || !m.roster_id) continue;
      if (!membersByRoster.has(m.roster_id)) membersByRoster.set(m.roster_id, []);
      membersByRoster.get(m.roster_id).push(m);
    }

    const membersCountStmt = db.prepare('SELECT COUNT(*) as c FROM campaign_roster_members WHERE roster_id = ?');
    const closeOthers = db.prepare("UPDATE campaign_rosters SET status = 'closed' WHERE campaign_id = ? AND status = 'active' AND id != ?");
    const upsertRoster = db.prepare(`
      INSERT INTO campaign_rosters (id, campaign_id, version, source, source_file, status, total_beneficiaries, loaded_by, loaded_at, notes)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        campaign_id = excluded.campaign_id,
        version = excluded.version,
        source = excluded.source,
        source_file = excluded.source_file,
        status = 'active',
        total_beneficiaries = excluded.total_beneficiaries,
        loaded_by = excluded.loaded_by,
        loaded_at = excluded.loaded_at,
        notes = excluded.notes
    `);
    const deleteMembers = db.prepare('DELETE FROM campaign_roster_members WHERE roster_id = ?');
    const insertMember = db.prepare(`
      INSERT OR REPLACE INTO campaign_roster_members (roster_id, worker_id, document_id, full_name, department_id, department_name, worker_type, shift)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let hydrated = 0;
    const tx = db.transaction(() => {
      for (const r of rosters) {
        if (!r || !r.id || !r.campaign_id) continue;
        const campaignExists = db.prepare('SELECT id FROM delivery_campaigns WHERE id = ?').get(r.campaign_id);
        if (!campaignExists) continue;

        const localActive = db.prepare(
          "SELECT id, version FROM campaign_rosters WHERE campaign_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1"
        ).get(r.campaign_id);
        if (localActive && localActive.id !== r.id && Number(localActive.version || 0) > Number(r.version || 0)) {
          continue;
        }

        const rosterMembers = membersByRoster.get(r.id) || [];
        const localSame = db.prepare('SELECT id, version, status FROM campaign_rosters WHERE id = ?').get(r.id);
        if (localSame && localSame.status === 'active' && Number(localSame.version || 0) === Number(r.version || 0)) {
          const currentMembers = membersCountStmt.get(r.id)?.c || 0;
          if (currentMembers === rosterMembers.length) {
            continue;
          }
        }

        closeOthers.run(r.campaign_id, r.id);
        upsertRoster.run(
          r.id,
          r.campaign_id,
          Number(r.version) || 1,
          r.source || 'census_load',
          r.source_file || null,
          Number(r.total_beneficiaries) || rosterMembers.length,
          r.loaded_by || null,
          r.loaded_at || new Date().toISOString(),
          r.notes || null
        );
        deleteMembers.run(r.id);
        for (const m of rosterMembers) {
          insertMember.run(
            r.id,
            m.worker_id || '',
            m.document_id || '',
            m.full_name || '',
            m.department_id || null,
            m.department_name || null,
            m.worker_type || 'activo',
            m.shift || 'jornada_continua'
          );
        }
        hydrated++;
      }
    });
    tx();

    if (hydrated > 0) {
      console.log(`[ROSTER CLOUD HYDRATE] ${hydrated} padrón(es) restaurados desde Supabase Cloud.`);
    }
    return { hydrated, skipped: false };
  } catch (err) {
    console.warn('[ROSTER CLOUD HYDRATE WARN]', err.message);
    return { hydrated: 0, skipped: false, error: err.message };
  }
}

module.exports = {
  EXCLUDED_DOCS,
  ROSTERS_STORE_UUID,
  ROSTERS_STORE_NAME,
  workerConditionForTargetGroup,
  getEligibleWorkersForCampaign,
  getActiveRoster,
  getActiveRosterCount,
  getActiveRosterMembers,
  createRosterVersion,
  buildActiveRostersSnapshot,
  syncRostersToCloud,
  hydrateRostersFromCloud,
  hasDeliveriesForCampaign
};
