-- One row per transport attempt. No arguments, result bodies, credentials or project paths.
CREATE TABLE IF NOT EXISTS mcp_operations (
  id INTEGER PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  principal_hash TEXT NOT NULL,
  workspace_id TEXT,
  actor TEXT NOT NULL,
  request_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  ts INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  terminal INTEGER NOT NULL,
  snapshot TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_operations_ts ON mcp_operations(ts DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_operations_scope ON mcp_operations(principal_hash, ts DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_operations_actor ON mcp_operations(actor, ts DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_operations_active ON mcp_operations(terminal) WHERE terminal = 0;
CREATE TABLE IF NOT EXISTS mcp_operation_events (
  operation_id TEXT NOT NULL REFERENCES mcp_operations(operation_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  recorded_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY(operation_id, sequence)
);
PRAGMA user_version = 119;
