-- The thread journal remains the only transcript. Receipts hold opaque choices only.
CREATE TABLE IF NOT EXISTS agent_switch_receipts (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(thread_id, operation_id)
);
CREATE TABLE IF NOT EXISTS agent_runtime_bindings (
  thread_id TEXT PRIMARY KEY REFERENCES conversation_threads(id) ON DELETE CASCADE,
  active_scope TEXT,
  pending_scope TEXT,
  context_due INTEGER NOT NULL DEFAULT 0,
  source_ids TEXT,
  delivered_turn_id TEXT
);
PRAGMA user_version = 126;
