const assert = require('assert');
const Database = require('better-sqlite3');
const { getCampaignPeriodMetrics } = require('../backend/services/campaign_metrics.service');

const db = new Database(':memory:');

db.exec(`
  CREATE TABLE combos (id TEXT PRIMARY KEY, weight_kg REAL);
  CREATE TABLE daily_entitlements (
    id TEXT PRIMARY KEY,
    worker_id TEXT NOT NULL,
    combo_id TEXT NOT NULL,
    valid_date TEXT NOT NULL,
    status TEXT NOT NULL,
    campaign_id TEXT
  );
  CREATE TABLE deliveries (
    id TEXT PRIMARY KEY,
    entitlement_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    campaign_id TEXT
  );

  INSERT INTO combos (id, weight_kg) VALUES ('combo-a', 14), ('combo-b', 5);
  INSERT INTO daily_entitlements (id, worker_id, combo_id, valid_date, status)
    VALUES
      ('ent-a1', 'worker-a', 'combo-a', '2026-11-30', 'claimed'),
      ('ent-b1', 'worker-a', 'combo-b', '2026-11-30', 'claimed'),
      ('ent-a2', 'worker-b', 'combo-a', '2026-12-04', 'claimed'),
      ('ent-a3', 'worker-c', 'combo-a', '2026-12-04', 'pending'),
      ('ent-outside', 'worker-d', 'combo-a', '2026-12-05', 'claimed');
  INSERT INTO deliveries (id, entitlement_id, worker_id, delivered_at)
    VALUES
      ('delivery-1', 'ent-a1', 'worker-a', '2026-11-30T12:00:00.000Z'),
      ('delivery-2', 'ent-b1', 'worker-a', '2026-11-30T12:01:00.000Z'),
      ('delivery-3', 'ent-a2', 'worker-b', '2026-12-04T12:00:00.000Z'),
      ('delivery-outside', 'ent-outside', 'worker-d', '2026-12-05T12:00:00.000Z');
`);

try {
  const campaign = { start_date: '2026-11-30', end_date: '2026-12-04' };

  const allPeriodMetrics = getCampaignPeriodMetrics(db, campaign);
  assert.deepStrictEqual(allPeriodMetrics, {
    entitlements: {
      total_entitlements: 3,
      claimed_count: 2,
      pending_count: 1,
      total_entitlement_rows: 4,
      total_claimed_rows: 3
    },
    deliveryStats: {
      delivered_workers: 2,
      total_deliveries: 3,
      total_weight_kg: 33
    }
  }, 'campaign metrics should count unique beneficiaries and deliveries in the campaign date window');

  const scopedMetrics = getCampaignPeriodMetrics(db, campaign, ['combo-a']);
  assert.strictEqual(scopedMetrics.deliveryStats.delivered_workers, 2);
  assert.strictEqual(scopedMetrics.deliveryStats.total_deliveries, 2);
  assert.strictEqual(scopedMetrics.deliveryStats.total_weight_kg, 28);
  console.log('✅ Campaign metrics use the scheduled period and combo scope.');
} finally {
  db.close();
}
