-- migrations/004_add_campaign_rosters.sql
-- Migración 004: Padrón institucional versionado por jornada (directorio único + snapshot por campaña)

CREATE TABLE IF NOT EXISTS campaign_rosters (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES delivery_campaigns(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'census_load',       -- census_load | manual | sync
  source_file TEXT,
  status TEXT NOT NULL DEFAULT 'active',           -- draft | active | closed
  total_beneficiaries INTEGER NOT NULL DEFAULT 0,
  loaded_by TEXT,
  loaded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_rosters_campaign ON campaign_rosters(campaign_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_rosters_status ON campaign_rosters(campaign_id, status);

CREATE TABLE IF NOT EXISTS campaign_roster_members (
  roster_id TEXT NOT NULL REFERENCES campaign_rosters(id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  full_name TEXT,
  department_id TEXT,
  department_name TEXT,
  worker_type TEXT,
  shift TEXT,
  PRIMARY KEY (roster_id, worker_id)
);

CREATE INDEX IF NOT EXISTS idx_roster_members_roster ON campaign_roster_members(roster_id);
CREATE INDEX IF NOT EXISTS idx_roster_members_worker ON campaign_roster_members(worker_id);
