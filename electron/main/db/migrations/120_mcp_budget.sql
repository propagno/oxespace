-- A legacy handoff has no verifiable intent. Keep its destination and never replay creation.
CREATE TABLE IF NOT EXISTS mcp_handoff_intents (
  destination_thread_id TEXT PRIMARY KEY REFERENCES mcp_thread_handoffs(destination_thread_id) ON DELETE CASCADE,
  input_sha256 TEXT NOT NULL
);

-- Owner keys come from main, never from MCP arguments. Reservations are bound before
-- launching a child so even its first call is charged to the same root execution.
CREATE TABLE IF NOT EXISTS mcp_execution_lineage (
  node_id TEXT PRIMARY KEY,
  root_execution_id TEXT NOT NULL,
  parent_execution_id TEXT NOT NULL,
  parent_node_id TEXT,
  owner_key TEXT UNIQUE,
  depth INTEGER NOT NULL CHECK (depth > 0),
  access_level TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  cancelled INTEGER NOT NULL DEFAULT 0 CHECK (cancelled IN (0, 1)),
  execution_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_mcp_lineage_root ON mcp_execution_lineage(root_execution_id, active);
CREATE INDEX IF NOT EXISTS idx_mcp_lineage_parent ON mcp_execution_lineage(parent_node_id);
CREATE INDEX IF NOT EXISTS idx_mcp_lineage_execution ON mcp_execution_lineage(execution_id);

CREATE TABLE IF NOT EXISTS mcp_budget_usage (
  root_execution_id TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  input_bytes INTEGER NOT NULL,
  expansions INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

PRAGMA user_version = 120;
