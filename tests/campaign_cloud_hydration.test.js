const assert = require('assert');
const Database = require('better-sqlite3');
const { hydrateCampaignsIntoLocalDb } = require('../backend/services/campaign_sync.service');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE combos (id TEXT PRIMARY KEY);
  CREATE TABLE distribution_points (id TEXT PRIMARY KEY);
  CREATE TABLE delivery_campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    combo_id TEXT REFERENCES combos(id) ON DELETE SET NULL,
    target_group TEXT NOT NULL DEFAULT 'all',
    distribution_point_id TEXT REFERENCES distribution_points(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'programada',
    notification_sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE campaign_combos (
    campaign_id TEXT NOT NULL REFERENCES delivery_campaigns(id),
    combo_id TEXT NOT NULL REFERENCES combos(id),
    distribution_point_id TEXT REFERENCES distribution_points(id),
    UNIQUE(campaign_id, combo_id, distribution_point_id)
  );
  INSERT INTO combos (id) VALUES ('combo-known');
  INSERT INTO distribution_points (id) VALUES ('point-known');
`);

try {
  const result = hydrateCampaignsIntoLocalDb(db, {
    campaigns: [
      {
        id: 'campaign-active',
        name: 'Jornada activa',
        start_date: '2026-11-30',
        end_date: '2026-12-04',
        combo_id: 'combo-missing-from-cloud-catalog',
        distribution_point_id: 'point-known',
        status: 'en_curso'
      },
      {
        id: 'campaign-suspended',
        name: 'Jornada suspendida',
        start_date: '2026-11-25',
        end_date: '2026-11-28',
        combo_id: 'combo-known',
        distribution_point_id: 'point-known',
        status: 'suspendida'
      }
    ],
    campaign_combos: [
      {
        campaign_id: 'campaign-active',
        combo_id: 'combo-missing-from-cloud-catalog',
        distribution_point_id: 'point-known'
      },
      {
        campaign_id: 'campaign-suspended',
        combo_id: 'combo-known',
        distribution_point_id: 'point-known'
      }
    ]
  });

  const campaigns = db.prepare(
    'SELECT id, status, combo_id FROM delivery_campaigns ORDER BY id'
  ).all();

  assert.deepStrictEqual(
    campaigns.map(({ id, status }) => ({ id, status })),
    [
      { id: 'campaign-active', status: 'en_curso' },
      { id: 'campaign-suspended', status: 'suspendida' }
    ],
    'all cloud campaigns should hydrate even if an optional combo reference is stale'
  );
  assert.strictEqual(
    campaigns.find(campaign => campaign.id === 'campaign-active').combo_id,
    null,
    'a missing combo foreign key should be omitted rather than blocking its campaign'
  );
  assert.strictEqual(
    db.prepare('SELECT COUNT(*) AS count FROM campaign_combos').get().count,
    1,
    'only campaign-combo links with valid local foreign keys should be hydrated'
  );
  assert.strictEqual(result.hydratedCampaigns, 2);
  assert.strictEqual(result.skippedComboLinks, 1);
  console.log('✅ Cloud campaign hydration preserves active and suspended campaigns.');
} finally {
  db.close();
}
