-- Existing turns are included in the initial window. Only subsequent writes need a revision.
ALTER TABLE conversation_turns ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS conversation_turns_revision ON conversation_turns(thread_id, rev);
PRAGMA user_version = 123;
