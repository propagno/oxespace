CREATE TABLE IF NOT EXISTS thread_execution_v3 (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq > 0),
  event_id TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL CHECK(size >= 0),
  slot INTEGER NOT NULL CHECK(slot >= 0),
  digest TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY(thread_id,seq)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS thread_execution_slot ON thread_execution_v3(thread_id,slot,seq DESC);
CREATE TABLE IF NOT EXISTS thread_execution_snapshots (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY(thread_id,seq)
) WITHOUT ROWID;
PRAGMA user_version = 121;
