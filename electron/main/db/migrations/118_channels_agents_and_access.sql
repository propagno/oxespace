ALTER TABLE channels ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'read-only';
ALTER TABLE channel_members ADD COLUMN agent_id TEXT;
ALTER TABLE channel_members ADD COLUMN agent_slug TEXT;
ALTER TABLE channel_members ADD COLUMN access_mode TEXT;
PRAGMA user_version = 118;
