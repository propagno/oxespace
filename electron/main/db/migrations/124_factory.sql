CREATE TABLE IF NOT EXISTS factory_runs (
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, root_hash TEXT NOT NULL, owner TEXT NOT NULL,
  snapshot TEXT NOT NULL, created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS factory_scope ON factory_runs(workspace, root_hash, created, id);
CREATE TABLE IF NOT EXISTS factory_plans (
  run TEXT REFERENCES factory_runs(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  plan TEXT NOT NULL, PRIMARY KEY(run,version)
);
CREATE TABLE IF NOT EXISTS factory_events (
  run TEXT REFERENCES factory_runs(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
  cursor TEXT NOT NULL UNIQUE, event TEXT NOT NULL, origin TEXT NOT NULL, request TEXT NOT NULL,
  digest TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(run,revision), UNIQUE(origin,request)
);
CREATE TABLE IF NOT EXISTS factory_attempts (
  run TEXT NOT NULL, version INTEGER NOT NULL, node TEXT NOT NULL, attempt INTEGER NOT NULL,
  operation TEXT NOT NULL UNIQUE, intent TEXT NOT NULL, task TEXT UNIQUE, state TEXT NOT NULL,
  PRIMARY KEY(run, node, attempt),
  FOREIGN KEY (run, version) REFERENCES factory_plans(run, version) ON DELETE CASCADE
);
PRAGMA user_version = 124;
