const assert = require('assert');
const Database = require('better-sqlite3');
const {
  findMissingForeignKeys,
  foreignKeyErrorPayload,
  filterExistingIds,
  normalizeIds
} = require('../backend/services/foreign_key_validation.service');

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE delivery_campaigns (id TEXT PRIMARY KEY);
  CREATE TABLE combos (id TEXT PRIMARY KEY);
  CREATE TABLE distribution_points (id TEXT PRIMARY KEY);
  INSERT INTO delivery_campaigns (id) VALUES ('campaign-known');
  INSERT INTO combos (id) VALUES ('combo-known');
  INSERT INTO distribution_points (id) VALUES ('point-known');
`);

try {
  assert.deepStrictEqual(
    normalizeIds([' combo-known ', '', null, 'combo-known']),
    ['combo-known'],
    'IDs should be trimmed, deduplicated and empty values removed'
  );

  const missing = findMissingForeignKeys(db, {
    campaignIds: ['campaign-known', 'campaign-missing'],
    comboIds: ['combo-known'],
    distributionPointIds: ['point-missing']
  });

  assert.deepStrictEqual(
    missing,
    [
      { field: 'campaignIds', id: 'campaign-missing', entity: 'jornada' },
      { field: 'distributionPointIds', id: 'point-missing', entity: 'punto de distribución' }
    ],
    'missing campaign and distribution point references should be reported'
  );

  const payload = foreignKeyErrorPayload(missing);
  assert.strictEqual(payload.code, 'INVALID_FOREIGN_KEY');
  assert.strictEqual(payload.invalid_references.length, 2);
  assert.match(payload.error, /campaign-missing/);
  assert.match(payload.error, /point-missing/);

  const filtered = filterExistingIds(db, 'combos', ['combo-known', 'combo-missing']);
  assert.deepStrictEqual(filtered, {
    existing: ['combo-known'],
    missing: ['combo-missing']
  });

  console.log('✅ Foreign-key validation detects stale jornada/combo references and filters orphan roster IDs.');
} finally {
  db.close();
}
