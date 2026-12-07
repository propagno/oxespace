-- Front C · Channels (beta): a room where the person and several agents (each with its own provider and model) work
-- together. State is rebuilt from channel_events; tasks, receipts and summaries are kept beside them.
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
  root_path TEXT NOT NULL,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  lead_member_id TEXT,
  -- The project identity delegation counts by (projectIdentity), so channel work shares the 12 / 4 active limits.
  delegation_project TEXT,
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_channels_workspace ON channels(workspace_id, archived_at);
CREATE TABLE IF NOT EXISTS channel_members (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  thread_id TEXT,
  last_seen_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (channel_id, label)
);
CREATE TABLE IF NOT EXISTS channel_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  author_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_events_channel ON channel_events(channel_id, seq);
CREATE TABLE IF NOT EXISTS channel_command_receipts (
  operation_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_tasks (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  root_request_seq INTEGER NOT NULL,
  assignee_member_id TEXT NOT NULL,
  parent_task_id TEXT,
  -- work: an assignment; reply: a short question another member waits on (no assign, transfer or manage in it).
  kind TEXT NOT NULL DEFAULT 'work',
  -- Set when the member already posted its result with the tool, so its final answer is not posted again.
  result_posted INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  author_json TEXT NOT NULL,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_tasks_channel ON channel_tasks(channel_id, state);
CREATE TABLE IF NOT EXISTS channel_summaries (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  upto_seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (channel_id, member_id)
);
-- Helper conversations of a channel: the router (the lead's model) and the summarizer (a cheap model of the lead's
-- provider). Read-only, no network, no OXESpace tools.
CREATE TABLE IF NOT EXISTS channel_helpers (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  thread_id TEXT NOT NULL,
  PRIMARY KEY (channel_id, purpose, provider, model)
);
CREATE INDEX IF NOT EXISTS idx_channel_tasks_parent ON channel_tasks(parent_task_id);
PRAGMA user_version = 116;
