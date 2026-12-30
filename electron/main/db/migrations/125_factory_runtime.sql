CREATE TABLE IF NOT EXISTS factory_evidence (
  id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, node TEXT NOT NULL, attempt INTEGER NOT NULL, sha TEXT NOT NULL,
  proof TEXT NOT NULL, UNIQUE(run,version,node,attempt)
);
CREATE INDEX IF NOT EXISTS factory_proof_scope ON factory_evidence(run,version,sha);
CREATE TABLE IF NOT EXISTS factory_delivery (
  operation TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, effect TEXT NOT NULL, sha TEXT NOT NULL, target TEXT NOT NULL,
  UNIQUE(run,version,effect,sha)
);
CREATE TABLE IF NOT EXISTS factory_templates (
  workspace TEXT NOT NULL, root_hash TEXT NOT NULL, name TEXT NOT NULL, plan TEXT NOT NULL,
  PRIMARY KEY(workspace, root_hash, name)
);
CREATE TABLE IF NOT EXISTS factory_integrations (
  run TEXT NOT NULL REFERENCES factory_runs(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  path TEXT NOT NULL UNIQUE, PRIMARY KEY(run,version)
);
PRAGMA user_version = 125;
