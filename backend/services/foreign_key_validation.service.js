// Validaciones explícitas para referencias que se escriben en relaciones SQLite.
// Evita que un identificador stale llegue a better-sqlite3 y se convierta en un
// "FOREIGN KEY constraint failed" poco accionable para el usuario.

const REFERENCE_SPECS = {
  campaignIds: {
    table: 'delivery_campaigns',
    label: 'jornada'
  },
  comboIds: {
    table: 'combos',
    label: 'combo'
  },
  distributionPointIds: {
    table: 'distribution_points',
    label: 'punto de distribución'
  }
};

function normalizeOptionalId(value) {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

function normalizeIds(values) {
  const list = Array.isArray(values) ? values : [values];
  return [...new Set(list.map(normalizeOptionalId).filter(Boolean))];
}

/**
 * Devuelve las referencias inexistentes sin ejecutar ninguna escritura.
 *
 * @param {object} db - Adaptador de base de datos del proyecto.
 * @param {object} references - IDs agrupados por campaignIds/comboIds/distributionPointIds.
 * @returns {Array<{field: string, id: string, entity: string}>}
 */
function findMissingForeignKeys(db, references = {}) {
  const missing = [];

  for (const [field, spec] of Object.entries(REFERENCE_SPECS)) {
    const ids = normalizeIds(references[field]);
    if (ids.length === 0) continue;

    const placeholders = ids.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT id FROM ${spec.table} WHERE id IN (${placeholders})`)
      .all(...ids);
    const existing = new Set(rows.map(row => String(row.id)));

    for (const id of ids) {
      if (!existing.has(id)) {
        missing.push({ field, id, entity: spec.label });
      }
    }
  }

  return missing;
}

function foreignKeyErrorPayload(missing) {
  const details = missing
    .map(item => `${item.entity} "${item.id}"`)
    .join(', ');

  return {
    error: `No se puede guardar: no existe(n) ${details} en la base de datos local.`,
    code: 'INVALID_FOREIGN_KEY',
    invalid_references: missing
  };
}

/**
 * Separa una lista de IDs en existentes e inexistentes para una tabla dada.
 * Consulta en bloques para respetar el límite de parámetros de SQLite.
 */
function filterExistingIds(db, table, values) {
  const ids = normalizeIds(values);
  if (ids.length === 0) return { existing: [], missing: [] };

  const existingSet = new Set();
  const chunkSize = 400;
  for (let offset = 0; offset < ids.length; offset += chunkSize) {
    const chunk = ids.slice(offset, offset + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id FROM ${table} WHERE id IN (${placeholders})`)
      .all(...chunk);
    for (const row of rows) existingSet.add(String(row.id));
  }

  return {
    existing: ids.filter(id => existingSet.has(id)),
    missing: ids.filter(id => !existingSet.has(id))
  };
}

module.exports = {
  findMissingForeignKeys,
  foreignKeyErrorPayload,
  filterExistingIds,
  normalizeIds,
  normalizeOptionalId
};
