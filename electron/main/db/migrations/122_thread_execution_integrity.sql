-- Independent of fact retention. Only a single-fact journal can be restored
-- in full from its seed, without trusting the mutable projection.
CREATE TABLE IF NOT EXISTS thread_execution_heads (
  thread_id TEXT PRIMARY KEY REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  size INTEGER NOT NULL,
  digest TEXT NOT NULL,
  seed BLOB,
  dirty INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT OR IGNORE INTO thread_execution_heads(thread_id, seq, size, digest, seed, dirty)
SELECT f.thread_id, f.seq, f.size, f.digest, CASE WHEN f.seq=1 THEN f.data END, 1
FROM thread_execution_v3 f
JOIN (SELECT thread_id, MAX(seq) AS seq FROM thread_execution_v3 GROUP BY thread_id) USING(thread_id,seq);

-- A projection deletion cascades to the envelope. Keep its identity until
-- repair or an intentional rewind, even for slots predating a checkpoint.
CREATE TABLE IF NOT EXISTS thread_execution_deleted_envelopes (
  thread_id TEXT NOT NULL REFERENCES thread_execution_heads(thread_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  operation_id TEXT,
  turn_id TEXT,
  generation INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(thread_id,seq)
) WITHOUT ROWID;

-- Normal writes clear dirty in the same transaction as the journal append.
CREATE TRIGGER IF NOT EXISTS execution_projection_insert AFTER INSERT ON conversation_events BEGIN
  UPDATE thread_execution_heads SET dirty=1 WHERE thread_id=NEW.thread_id AND dirty=0;
END;
CREATE TRIGGER IF NOT EXISTS execution_projection_update AFTER UPDATE OF data_json,turn_id,seq,thread_id ON conversation_events BEGIN
  UPDATE thread_execution_heads SET dirty=1 WHERE thread_id IN (OLD.thread_id,NEW.thread_id) AND dirty=0;
END;
CREATE TRIGGER IF NOT EXISTS execution_projection_delete BEFORE DELETE ON conversation_events
WHEN EXISTS (SELECT 1 FROM thread_execution_heads WHERE thread_id=OLD.thread_id) BEGIN
  UPDATE thread_execution_heads SET dirty=1 WHERE thread_id=OLD.thread_id AND dirty=0;
  INSERT OR IGNORE INTO thread_execution_deleted_envelopes
    SELECT thread_id,seq,event_id,operation_id,turn_id,generation,schema_version,created_at,updated_at
    FROM conversation_event_envelopes WHERE thread_id=OLD.thread_id AND seq=OLD.seq;
END;
PRAGMA user_version = 122;
