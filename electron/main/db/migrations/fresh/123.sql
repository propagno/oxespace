-- Generated from an empty database by db-fresh-migration-transaction.native.test.ts.
-- Only for new profiles. Upgrades always run the numbered migrations.
CREATE TABLE shell_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  executable TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  layout TEXT NOT NULL,
  default_shell_profile_id TEXT NOT NULL,
  auto_start INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')), editor_visible INTEGER NOT NULL DEFAULT 0, editor_expanded INTEGER NOT NULL DEFAULT 0, editor_width_percent INTEGER NOT NULL DEFAULT 40, theme_id TEXT NOT NULL DEFAULT 'midnight', ui_density TEXT NOT NULL DEFAULT 'compact', layout_preset INTEGER NOT NULL DEFAULT 4, oxe_panel_visible INTEGER NOT NULL DEFAULT 0, oxe_panel_expanded INTEGER NOT NULL DEFAULT 0, oxe_panel_width_percent INTEGER NOT NULL DEFAULT 40, review_panel_visible INTEGER NOT NULL DEFAULT 0, review_panel_expanded INTEGER NOT NULL DEFAULT 0, review_panel_width_percent INTEGER NOT NULL DEFAULT 36, github_panel_visible INTEGER NOT NULL DEFAULT 0, github_panel_expanded INTEGER NOT NULL DEFAULT 0, github_panel_width_percent INTEGER NOT NULL DEFAULT 40, github_active_tab TEXT NOT NULL DEFAULT 'status', background_panel_visible INTEGER NOT NULL DEFAULT 0, background_panel_expanded INTEGER NOT NULL DEFAULT 0, background_panel_width_percent INTEGER NOT NULL DEFAULT 28, worktree_panel_visible INTEGER NOT NULL DEFAULT 0, worktree_panel_expanded INTEGER NOT NULL DEFAULT 0, worktree_panel_width_percent INTEGER NOT NULL DEFAULT 36, sort_order INTEGER, color INTEGER NULL CHECK (color IS NULL OR color BETWEEN 1 AND 8), access_ceiling TEXT NULL CHECK (access_ceiling IS NULL OR access_ceiling IN ('read-only', 'workspace-write', 'full-access')),
  FOREIGN KEY (default_shell_profile_id) REFERENCES shell_profiles(id)
);
CREATE TABLE panes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'terminal',
  row_index INTEGER NOT NULL,
  column_index INTEGER NOT NULL,
  shell_profile_id TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')), agent_profile_id TEXT, agent_name TEXT, display_name TEXT, root_path TEXT,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (shell_profile_id) REFERENCES shell_profiles(id)
);
CREATE TABLE agent_profiles (
  agent_profile_id TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  provider         TEXT NOT NULL,
  command          TEXT NOT NULL,
  command_template TEXT NOT NULL,
  model            TEXT,
  role             TEXT,
  is_builtin       INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL
, system_prompt TEXT NULL, parent_provider TEXT NULL);
CREATE TABLE agent_readiness_cache (
  provider   TEXT PRIMARY KEY,
  status     TEXT NOT NULL,
  version    TEXT,
  details    TEXT,
  checked_at INTEGER NOT NULL
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL DEFAULT '',
  verify_command TEXT NOT NULL DEFAULT '',
  allowed_files_json TEXT NOT NULL DEFAULT '[]',
  column_name TEXT NOT NULL DEFAULT 'backlog',
  run_status TEXT NOT NULL DEFAULT 'idle',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, acceptance_criteria TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE task_executions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  agent_profile_id TEXT,
  prompt TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  exit_code INTEGER,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_profile_id) REFERENCES agent_profiles(agent_profile_id) ON DELETE SET NULL
);
CREATE TABLE github_connected_repositories (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  full_name    TEXT NOT NULL,
  url          TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE(workspace_id, full_name),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE github_checkpoints (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  name            TEXT NOT NULL,
  description     TEXT,
  branch          TEXT,
  base_commit     TEXT,
  patch           TEXT NOT NULL,
  untracked_files TEXT NOT NULL DEFAULT '[]',
  created_at      INTEGER NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE background_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  label TEXT NOT NULL,
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  exit_code INTEGER,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE session_forks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  parent_session_id TEXT NOT NULL,
  fork_session_id TEXT NOT NULL,
  fork_point_message_index INTEGER NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE task_dependencies (
  task_id TEXT NOT NULL,
  depends_on_task_id TEXT NOT NULL,
  PRIMARY KEY (task_id, depends_on_task_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on_task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CHECK (task_id != depends_on_task_id)
);
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  /** When workspace_id is null the server is global (available in all workspaces). */
  workspace_id TEXT,
  name TEXT NOT NULL,
  transport TEXT NOT NULL CHECK(transport IN ('stdio', 'http', 'sse')),
  /** JSON: { command, args[], env{}, url, headers{} } depending on transport. */
  config_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, trusted INTEGER NOT NULL DEFAULT 0, guard_json TEXT,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE integration_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  goal TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  active_workspace_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (active_workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL
);
CREATE TABLE integration_group_members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  pane_id TEXT,
  root_path TEXT,
  role TEXT NOT NULL,
  alias TEXT NOT NULL,
  last_intent TEXT,
  last_result TEXT,
  blockers TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (group_id) REFERENCES integration_groups(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (pane_id) REFERENCES panes(id) ON DELETE SET NULL
);
CREATE TABLE integration_group_sessions (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  root_path TEXT NOT NULL,
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  label TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (group_id) REFERENCES integration_groups(id) ON DELETE CASCADE,
  FOREIGN KEY (member_id) REFERENCES integration_group_members(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE integration_handoffs (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  from_member_id TEXT NOT NULL,
  to_member_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (group_id) REFERENCES integration_groups(id) ON DELETE CASCADE,
  FOREIGN KEY (from_member_id) REFERENCES integration_group_members(id) ON DELETE CASCADE,
  FOREIGN KEY (to_member_id) REFERENCES integration_group_members(id) ON DELETE CASCADE
);
CREATE TABLE internal_mcp_meta (
  id TEXT PRIMARY KEY,
  port INTEGER NOT NULL,
  token TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  server_row_id TEXT
);
CREATE TABLE semantic_embeddings (
  workspace_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  checksum TEXT NOT NULL,
  embedding_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL, embedding_blob BLOB, dim INTEGER, chunk_metadata_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (workspace_id, file_path),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE TABLE semantic_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(workspace_id, file_path),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
);
CREATE VIRTUAL TABLE semantic_documents_fts USING fts5(
  workspace_id UNINDEXED,
  file_path UNINDEXED,
  content,
  content='semantic_documents',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TABLE secure_credentials (
  provider TEXT PRIMARY KEY,
  payload BLOB NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 1,
  label TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE memory_projects (
  id TEXT PRIMARY KEY,
  identity TEXT NOT NULL UNIQUE,
  settings_json TEXT NOT NULL DEFAULT '{"enabled":false,"automaticCapture":false,"automaticContext":false}'
);
CREATE TABLE memory_runtime (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL
);
CREATE TABLE delegation_settings (project TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE delegations (
  id TEXT PRIMARY KEY, origin_execution TEXT NOT NULL, request_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL, payload TEXT NOT NULL,
  UNIQUE(origin_execution, request_key)
);
CREATE TABLE delegation_events (
  cursor INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES delegations(id),
  kind TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE documentation_jobs (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE documentation_checkpoints (
  job_id TEXT NOT NULL REFERENCES documentation_jobs(id),
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(job_id, revision)
);
CREATE TABLE documentation_operations (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES documentation_jobs(id),
  request_key TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE(job_id, request_key)
);
CREATE TABLE coordination_scopes (
  task_id TEXT PRIMARY KEY REFERENCES delegations(id),
  origin_workspace_id TEXT NOT NULL,
  origin_project_id TEXT NOT NULL,
  target_workspace_id TEXT NOT NULL,
  target_project_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
CREATE TABLE coordination_participants (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES coordination_scopes(task_id),
  role TEXT NOT NULL CHECK (role IN ('requester', 'executor', 'observer')),
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL
);
CREATE TABLE coordination_grants (
  participant_id TEXT NOT NULL REFERENCES coordination_participants(id),
  action TEXT NOT NULL CHECK (action IN ('read', 'message', 'report', 'control')),
  expires_at INTEGER NOT NULL CHECK (expires_at > 0),
  revoked_at INTEGER,
  PRIMARY KEY (participant_id, action)
);
CREATE TABLE coordination_routes (
  origin_project TEXT NOT NULL, target_project TEXT NOT NULL,
  target_workspace TEXT NOT NULL, expires_at INTEGER NOT NULL,
  allow_evidence INTEGER NOT NULL DEFAULT 0 CHECK (allow_evidence IN (0, 1)),
  PRIMARY KEY(origin_project, target_workspace)
);
CREATE TABLE coordination_requests (
  origin_pane TEXT NOT NULL, request_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES delegations(id),
  PRIMARY KEY(origin_pane, request_key)
);
CREATE TABLE coordination_receipts (
  task_id TEXT NOT NULL REFERENCES delegations(id),
  stage TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(task_id, stage)
);
CREATE TABLE coordination_results (
  task_id TEXT NOT NULL REFERENCES delegations(id),
  revision INTEGER NOT NULL CHECK(revision > 0), text TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(task_id, revision)
);
CREATE TABLE coordination_subscriptions (
  participant_id TEXT PRIMARY KEY REFERENCES coordination_participants(id),
  cursor INTEGER NOT NULL DEFAULT 0 CHECK(cursor >= 0)
);
CREATE TABLE conversation_events (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  turn_id TEXT,
  data_json TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(thread_id, seq)
);
CREATE TABLE conversation_turns (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data_json TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(thread_id, id)
);
CREATE TABLE conversation_artifacts (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  content TEXT NOT NULL,
  hash TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  truncated INTEGER NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY(thread_id, id)
);
CREATE TABLE conversation_event_envelopes (
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  operation_id TEXT,
  turn_id TEXT,
  generation INTEGER NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 2,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(thread_id, seq),
  UNIQUE(thread_id, event_id),
  FOREIGN KEY(thread_id, seq) REFERENCES conversation_events(thread_id, seq) ON DELETE CASCADE
);
CREATE TABLE conversation_operations (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  turn_id TEXT,
  generation INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('turn', 'queue', 'request', 'configuration', 'command', 'recovery')),
  state TEXT NOT NULL CHECK(state IN ('created', 'sent', 'acknowledged', 'running', 'completed', 'failed', 'cancelled', 'unknown')),
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE conversation_checkpoints (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  turn_id TEXT,
  root_path TEXT NOT NULL,
  base_commit TEXT,
  label TEXT,
  state TEXT NOT NULL CHECK(state IN ('open', 'ready', 'restored', 'conflict', 'failed')),
  before_paths_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  finalized_at INTEGER,
  restored_at INTEGER,
  error TEXT
);
CREATE TABLE conversation_checkpoint_files (
  checkpoint_id TEXT NOT NULL REFERENCES conversation_checkpoints(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  pre_exists INTEGER NOT NULL,
  pre_content BLOB,
  pre_hash TEXT,
  post_exists INTEGER NOT NULL,
  post_hash TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(checkpoint_id, path)
);
CREATE TABLE delegation_task_index (
  task_id TEXT PRIMARY KEY REFERENCES delegations(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  origin_workspace_id TEXT,
  project TEXT NOT NULL,
  state TEXT NOT NULL,
  branch TEXT NOT NULL,
  objective TEXT NOT NULL,
  surface TEXT NOT NULL DEFAULT 'terminal',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE delegation_checkouts (
  task_id TEXT PRIMARY KEY REFERENCES delegations(id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL DEFAULT 1,
  strategy TEXT NOT NULL CHECK(strategy IN ('existing', 'create', 'generated')),
  requested_json TEXT NOT NULL,
  resolved_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE delegation_handoff_revisions (
  task_id TEXT NOT NULL REFERENCES delegations(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  bundle_json TEXT NOT NULL,
  bundle_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(task_id, revision)
);
CREATE TABLE delegation_operation_journal (
  task_id TEXT NOT NULL REFERENCES delegations(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation > 0),
  state TEXT NOT NULL CHECK(state IN ('requested', 'running', 'succeeded', 'failed', 'unknown')),
  receipt_json TEXT,
  error TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  PRIMARY KEY(task_id, operation, generation)
);
CREATE TABLE thread_projects (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL, root_path TEXT NOT NULL,
        display_name TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
CREATE TABLE thread_project_contexts (
        project_id TEXT NOT NULL REFERENCES thread_projects(id) ON DELETE CASCADE,
        root_path TEXT NOT NULL, PRIMARY KEY(project_id, root_path)
      );
CREATE TABLE "conversation_threads" (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        thread_project_id TEXT NOT NULL REFERENCES thread_projects(id),
        data_json TEXT NOT NULL,
        events_json TEXT NOT NULL DEFAULT '[]',
        history_version INTEGER NOT NULL DEFAULT 0
      , epoch TEXT, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE conversation_native_history (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq < 0),
  event_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (thread_id, seq),
  UNIQUE (thread_id, event_id)
);
CREATE TABLE agent_teams (
  id TEXT PRIMARY KEY, project_identity TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE agent_team_members (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES agent_teams(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('coordinator','project-manager','product-manager','developer','reviewer')),
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE TABLE agent_team_bindings (
  member_id TEXT PRIMARY KEY REFERENCES agent_team_members(id),
  provider TEXT NOT NULL CHECK(provider IN ('codex','claude')),
  native_session_id TEXT NOT NULL, canonical_root TEXT NOT NULL,
  surface TEXT NOT NULL CHECK(surface IN ('thread','pane')), surface_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation > 0),
  UNIQUE(provider,native_session_id), UNIQUE(surface,surface_id)
);
CREATE TABLE agent_team_messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  team_id TEXT NOT NULL REFERENCES agent_teams(id),
  sender_id TEXT REFERENCES agent_team_members(id),
  recipient_id TEXT NOT NULL REFERENCES agent_team_members(id),
  request_key TEXT NOT NULL, payload_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('request','progress','question','answer','result','decision')),
  body TEXT NOT NULL, created_at INTEGER NOT NULL,
  received_at INTEGER, reply_to TEXT REFERENCES agent_team_messages(id)
);
CREATE TABLE agent_team_execution_links (
  member_id TEXT PRIMARY KEY REFERENCES agent_team_members(id),
  owner_kind TEXT NOT NULL CHECK(owner_kind IN ('thread','pane')),
  owner_id TEXT NOT NULL, UNIQUE(owner_kind,owner_id)
);
CREATE TABLE agent_team_deliveries (
  message_id TEXT PRIMARY KEY REFERENCES agent_team_messages(id),
  thread_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('dispatching','submitted','unknown')),
  updated_at INTEGER NOT NULL
);
CREATE TABLE mcp_thread_handoffs (
  origin_thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  destination_thread_id TEXT NOT NULL UNIQUE REFERENCES conversation_threads(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (origin_thread_id, request_key)
);
CREATE TABLE mcp_thread_handoff_sends (
  destination_thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  text_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('started', 'submitted', 'unknown')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (destination_thread_id, request_key)
);
CREATE TABLE "oxequery_connections" (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  engine TEXT NOT NULL CHECK(engine IN ('postgres', 'mongodb')),
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  database_name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  ssl_mode TEXT NOT NULL DEFAULT 'disable' CHECK(ssl_mode IN ('disable', 'prefer', 'require', 'verify-ca', 'verify-full')),
  read_only INTEGER NOT NULL DEFAULT 1,
  environment TEXT NOT NULL DEFAULT 'local' CHECK(environment IN ('local', 'dev', 'prod')),
  container_ref TEXT,
  has_password INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  has_ca INTEGER NOT NULL DEFAULT 0,
  has_client_cert INTEGER NOT NULL DEFAULT 0,
  auth_source TEXT NOT NULL DEFAULT '',
  replica_set TEXT NOT NULL DEFAULT '',
  direct_connection INTEGER NOT NULL DEFAULT 1,
  use_srv INTEGER NOT NULL DEFAULT 0,
  extra_hosts TEXT NOT NULL DEFAULT '',
  ssh_enabled INTEGER NOT NULL DEFAULT 0,
  ssh_host TEXT NOT NULL DEFAULT '',
  ssh_port INTEGER NOT NULL DEFAULT 22,
  ssh_user TEXT NOT NULL DEFAULT '',
  ssh_auth TEXT NOT NULL DEFAULT 'key' CHECK(ssh_auth IN ('key', 'password')),
  has_ssh_secret INTEGER NOT NULL DEFAULT 0,
  ssh_key_name TEXT NOT NULL DEFAULT '',
  statement_timeout_ms INTEGER NOT NULL DEFAULT 60000,
  max_rows INTEGER NOT NULL DEFAULT 500,
  agent_access TEXT NOT NULL DEFAULT 'off' CHECK(agent_access IN ('off', 'read', 'write'))
, group_name TEXT NOT NULL DEFAULT '', favorite INTEGER NOT NULL DEFAULT 0, color TEXT NOT NULL DEFAULT '', last_used_at INTEGER NOT NULL DEFAULT 0, mask_patterns TEXT NOT NULL DEFAULT '', keepalive_seconds INTEGER NOT NULL DEFAULT 30, ssh_use_agent INTEGER NOT NULL DEFAULT 0);
CREATE TABLE oxequery_known_hosts (
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  PRIMARY KEY (host, port)
);
CREATE TABLE thread_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT,
  project_root TEXT,
  at INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(actor IN ('user', 'policy', 'system')),
  summary TEXT NOT NULL,
  detail TEXT
);
CREATE TABLE oxequery_saved_queries (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES oxequery_connections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sql TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE oxequery_query_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id TEXT NOT NULL REFERENCES oxequery_connections(id) ON DELETE CASCADE,
  sql TEXT NOT NULL,
  ran_at INTEGER NOT NULL,
  duration_ms INTEGER,
  row_count INTEGER,
  ok INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE oxequery_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  connection_id TEXT,
  connection_name TEXT,
  engine TEXT,
  environment TEXT,
  tool TEXT NOT NULL,
  text_hash TEXT,
  text TEXT,
  decision TEXT NOT NULL,
  outcome TEXT NOT NULL,
  row_count INTEGER,
  duration_ms INTEGER,
  error_code TEXT
);
CREATE TABLE turn_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  project_root TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  at INTEGER NOT NULL,
  usd REAL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_creation_tokens INTEGER
, turn_id TEXT, steps INTEGER);
CREATE TABLE work_runs (
  id TEXT PRIMARY KEY,
  supervisor_thread_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  project_root TEXT NOT NULL,
  request_key TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'failed', 'blocked', 'cancelled')),
  depth INTEGER NOT NULL DEFAULT 1 CHECK(depth BETWEEN 1 AND 2),
  budget_usd REAL,
  budget_turns INTEGER,
  auto_wake INTEGER NOT NULL DEFAULT 1 CHECK(auto_wake IN (0, 1)),
  wakes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(supervisor_thread_id, request_key)
);
CREATE TABLE work_tasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES work_runs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('claude', 'codex')),
  access TEXT NOT NULL CHECK(access IN ('read-only', 'workspace-write')),
  status TEXT NOT NULL CHECK(status IN ('pending', 'ready', 'running', 'blocked', 'succeeded', 'failed', 'cancelled')),
  thread_id TEXT,
  -- Turns the worker had when the current assignment was sent; later turns are this assignment's.
  turn_base INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  result_json TEXT,
  position INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  UNIQUE(run_id, key)
);
CREATE TABLE work_edges (
  task_id TEXT NOT NULL REFERENCES work_tasks(id) ON DELETE CASCADE,
  depends_on TEXT NOT NULL REFERENCES work_tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on)
);
CREATE TABLE work_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES work_runs(id) ON DELETE CASCADE,
  task_id TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE "permission_rules" (
  id TEXT PRIMARY KEY,
  project_root TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('command', 'path', 'tool')),
  pattern TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('allow', 'deny')),
  created_at INTEGER NOT NULL
);
CREATE TABLE oxequery_workspaces (
  connection_id TEXT PRIMARY KEY REFERENCES oxequery_connections(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE oxequery_preferences (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE thread_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE agent_action_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  workspace_id TEXT,
  tool TEXT NOT NULL,
  action TEXT NOT NULL,
  level TEXT NOT NULL,
  text_hash TEXT,
  text TEXT,
  decision TEXT NOT NULL,
  outcome TEXT NOT NULL,
  duration_ms INTEGER,
  error_code TEXT
, path TEXT, line INTEGER, added INTEGER, removed INTEGER);
CREATE TABLE memory_notes (
  project_id TEXT NOT NULL REFERENCES memory_projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  title TEXT,
  text TEXT NOT NULL,
  kind TEXT,
  scope TEXT NOT NULL DEFAULT 'project' CHECK(scope IN ('personal', 'project', 'team')),
  trust TEXT NOT NULL DEFAULT 'untrusted' CHECK(trust IN ('trusted', 'untrusted')),
  suspicious INTEGER NOT NULL DEFAULT 0,
  origin_kind TEXT NOT NULL DEFAULT 'unknown' CHECK(origin_kind IN ('user', 'agent', 'file', 'web', 'tool', 'unknown')),
  origin_agent TEXT,
  origin_session TEXT,
  origin_thread TEXT,
  origin_excerpt TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  wrong INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  deleted_at INTEGER,
  superseded_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE TABLE memory_note_uses (
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  uses INTEGER NOT NULL DEFAULT 1,
  first_used_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  last_session TEXT,
  PRIMARY KEY (project_id, path, agent_id),
  FOREIGN KEY (project_id, path) REFERENCES memory_notes(project_id, path) ON DELETE CASCADE
);
CREATE TABLE thread_sections (
  workspace_id TEXT NOT NULL,
  code_workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  thread_project_id TEXT REFERENCES thread_projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
  PRIMARY KEY (workspace_id, id),
  CHECK ((code_workspace_id IS NULL) <> (thread_project_id IS NULL)),
  CHECK (workspace_id = coalesce(code_workspace_id, 'thread:' || thread_project_id))
);
CREATE TABLE thread_section_assignments (
  conversation_id TEXT PRIMARY KEY REFERENCES conversation_threads(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  section_id TEXT NOT NULL,
  FOREIGN KEY (workspace_id, section_id) REFERENCES thread_sections(workspace_id, id) ON DELETE CASCADE
);
CREATE TABLE activity_entries (
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_json TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  at INTEGER NOT NULL CHECK (at >= 0),
  position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
  PRIMARY KEY (source, id, kind)
);
CREATE TABLE activity_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_seen_at INTEGER NOT NULL CHECK (last_seen_at >= 0)
);
CREATE TABLE remote_devices (
  device_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  public_key_spki BLOB NOT NULL,
  paired_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER
);
CREATE TABLE remote_gateway (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  port INTEGER NOT NULL DEFAULT 47321,
  certificate_der BLOB,
  certificate_key BLOB,
  desktop_name TEXT,
  updated_at INTEGER NOT NULL
, listened_before INTEGER NOT NULL DEFAULT 0);
CREATE TABLE remote_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  device_id TEXT,
  remote_address TEXT,
  detail TEXT
);
CREATE TABLE accepted_project_config (
  subject TEXT NOT NULL,
  file TEXT NOT NULL CHECK (file IN ('policy', 'oxe.yaml')),
  projection_hash TEXT NOT NULL,
  projection_json TEXT NOT NULL,
  intent_hash TEXT,
  rejected_hash TEXT,
  accepted_via TEXT NOT NULL CHECK (accepted_via IN ('app-write', 'person-confirmed', 'narrowed', 'baseline-default', 'inherited')),
  accepted_at INTEGER NOT NULL CHECK (accepted_at >= 0),
  PRIMARY KEY (subject, file)
);
CREATE TABLE agent_seen (
  kind TEXT NOT NULL CHECK (kind IN ('pane', 'thread', 'delegation', 'work')),
  id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);
CREATE TABLE thread_places (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('root', 'worktree', 'checkout', 'outside')),
  path TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  base_commit TEXT,
  base_branch TEXT,
  base_captured_at INTEGER,
  base_turn_id TEXT,
  writes INTEGER NOT NULL DEFAULT 0,
  drift_json TEXT,
  PRIMARY KEY (thread_id, id)
);
CREATE TABLE thread_place_writes (
  thread_id TEXT NOT NULL,
  place_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('add', 'update', 'delete', 'rename')),
  turn_id TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, place_id, path),
  FOREIGN KEY (thread_id, place_id) REFERENCES thread_places(thread_id, id) ON DELETE CASCADE
);
CREATE TABLE thread_turn_cwd (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  PRIMARY KEY (thread_id, turn_id)
);
CREATE TABLE thread_place_counters (
  thread_id TEXT PRIMARY KEY REFERENCES conversation_threads(id) ON DELETE CASCADE,
  refused INTEGER NOT NULL DEFAULT 0,
  capped INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE remote_hidden_panes (
  pane_id TEXT PRIMARY KEY REFERENCES panes(id) ON DELETE CASCADE,
  hidden_at INTEGER NOT NULL
);
CREATE TABLE agent_http_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  session_id TEXT,
  source TEXT NOT NULL,
  tool_use_id TEXT NOT NULL,
  call_index INTEGER NOT NULL,
  tool TEXT NOT NULL,
  method TEXT NOT NULL,
  scheme TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  path_template TEXT NOT NULL,
  query_keys_json TEXT NOT NULL,
  header_names_json TEXT NOT NULL,
  has_body INTEGER NOT NULL DEFAULT 0,
  body_bytes INTEGER,
  status INTEGER,
  duration_ms INTEGER,
  insecure INTEGER NOT NULL DEFAULT 0,
  plain_http_external INTEGER NOT NULL DEFAULT 0,
  command_redacted TEXT NOT NULL,
  output_truncated INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tool_use_id, call_index)
);
CREATE TABLE always_allow_rules (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  rule TEXT NOT NULL,
  file TEXT NOT NULL,
  project TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  thread_id TEXT
);
CREATE TABLE container_starts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engine TEXT NOT NULL,
  target TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('container', 'stack')),
  at INTEGER NOT NULL
);
CREATE TABLE feature_usage_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  since INTEGER
);
CREATE TABLE feature_usage_days (
  feature TEXT NOT NULL,
  day INTEGER NOT NULL,
  uses INTEGER NOT NULL CHECK (uses >= 0),
  last_used INTEGER NOT NULL,
  PRIMARY KEY (feature, day)
);
CREATE TABLE outgoing_hosts_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
);
CREATE TABLE outgoing_hosts (
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port >= 1 AND port <= 65535),
  conversation_id TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL CHECK (count >= 1),
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (host, port, conversation_id)
);
CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project_id TEXT NOT NULL,
  root_path TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('claude', 'codex', 'antigravity')),
  model TEXT,
  -- Never 'full-access': a schedule runs with no one watching.
  access TEXT NOT NULL CHECK (access IN ('read-only', 'workspace-write')),
  prompt TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  catch_up INTEGER NOT NULL DEFAULT 0 CHECK (catch_up IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  next_run_at INTEGER,
  last_run_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  paused_reason TEXT CHECK (paused_reason IS NULL OR paused_reason IN ('failures'))
, trigger_kind TEXT NOT NULL DEFAULT 'time' CHECK (trigger_kind IN ('time', 'cron', 'event')), event_config_json TEXT, timeout_ms INTEGER NOT NULL DEFAULT 1200000 CHECK (timeout_ms >= 1000), custom_agent_id TEXT);
CREATE TABLE schedule_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1))
, max_concurrent INTEGER NOT NULL DEFAULT 2 CHECK (max_concurrent >= 1 AND max_concurrent <= 10));
CREATE TABLE "person_action_audit" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'place-read',
    'place-switch-back',
    'place-undo',
    'place-restore',
    'place-discard',
    'worktree-remove',
    'branch-delete',
    'preview-grant',
    'preview-end',
    'android-agents-can-see',
    'thread-branch',
    'hosts-proxy-on',
    'hosts-proxy-off',
    'hosts-proxy-clear',
    'android-install-apk',
    'android-open-link',
    'android-pair-link',
    'android-avd-start',
    'android-apk-install',
    'android-app-launch',
    'android-logcat-tail'
  )),
  thread_id TEXT,
  place_id TEXT,
  target TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'refused', 'error')),
  code TEXT
);
CREATE TABLE mcp_thread_handoff_trail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  destination_thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK(step IN ('create', 'send')),
  author_thread_id TEXT NOT NULL,
  author_native_session_id TEXT,
  provider TEXT NOT NULL,
  model TEXT,
  state TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE "repo_hook_trust" (
  root_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('setup', 'archive', 'sensitive-copy')),
  content_hash TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  PRIMARY KEY (root_path, kind)
);
CREATE TABLE pane_bus_messages (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  from_pane_id TEXT NOT NULL,
  to_pane_id TEXT NOT NULL,
  from_actor TEXT NOT NULL,
  from_provider TEXT,
  topic TEXT NOT NULL,
  correlation_id TEXT,
  reply_to_id TEXT,
  payload_json TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  hops INTEGER NOT NULL DEFAULT 0 CHECK (hops >= 0),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  acked_at INTEGER
);
CREATE TABLE pane_agent_owners (
  pane_id TEXT PRIMARY KEY,
  owner_actor_key TEXT NOT NULL,
  owner_pane_id TEXT,
  workspace_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE remote_ssh_hosts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL,
  auth_type TEXT NOT NULL CHECK (auth_type IN ('key', 'password', 'agent')),
  key_path TEXT NULL,
  encrypted_secret BLOB NULL,
  pinned_fingerprint TEXT NULL,
  default_remote_dir TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE "schedule_runs" (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL,
  at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (
    outcome IN (
      'started',
      'queued',
      'running',
      'waiting_approval',
      'needs_review',
      'approved',
      'merged',
      'discarded',
      'failed',
      'timed_out',
      'missed',
      'skipped-busy',
      'skipped-limit'
    )
  ),
  thread_id TEXT,
  detail TEXT,
  worktree_path TEXT,
  branch_name TEXT,
  base_sha TEXT,
  finished_at INTEGER,
  summary_md TEXT,
  files_changed INTEGER NOT NULL DEFAULT 0,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  pr_url TEXT,
  error_code TEXT,
  event_key TEXT,
  token_usage_json TEXT,
  review_status TEXT CHECK (review_status IS NULL OR review_status IN ('pending', 'approved', 'merged', 'discarded'))
);
CREATE TABLE "pane_agent_sessions" (
  pane_id TEXT PRIMARY KEY REFERENCES panes(id) ON DELETE CASCADE,
  agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'antigravity')),
  session_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  permission_mode TEXT CHECK (permission_mode IS NULL OR permission_mode IN ('default', 'acceptEdits', 'plan', 'bypassPermissions'))
);
CREATE TABLE "delegation_session_bindings" (
  task_id TEXT PRIMARY KEY REFERENCES delegations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('claude', 'codex', 'antigravity')),
  native_session_id TEXT NOT NULL,
  canonical_root TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation > 0),
  resumable INTEGER NOT NULL DEFAULT 1 CHECK(resumable IN (0, 1)),
  observed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(provider, native_session_id, canonical_root)
);
CREATE TABLE provider_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  email TEXT,
  plan_label TEXT,
  config_dir TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE channels (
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
, access_mode TEXT NOT NULL DEFAULT 'read-only');
CREATE TABLE channel_members (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  thread_id TEXT,
  last_seen_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, agent_id TEXT, agent_slug TEXT, access_mode TEXT,
  UNIQUE (channel_id, label)
);
CREATE TABLE channel_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  author_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE channel_command_receipts (
  operation_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE channel_tasks (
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
CREATE TABLE channel_summaries (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  upto_seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (channel_id, member_id)
);
CREATE TABLE channel_helpers (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  thread_id TEXT NOT NULL,
  PRIMARY KEY (channel_id, purpose, provider, model)
);
CREATE TABLE mcp_operations (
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
CREATE TABLE mcp_operation_events (
  operation_id TEXT NOT NULL REFERENCES mcp_operations(operation_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  recorded_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY(operation_id, sequence)
);
CREATE TABLE mcp_handoff_intents (
  destination_thread_id TEXT PRIMARY KEY REFERENCES mcp_thread_handoffs(destination_thread_id) ON DELETE CASCADE,
  input_sha256 TEXT NOT NULL
);
CREATE TABLE mcp_execution_lineage (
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
CREATE TABLE mcp_budget_usage (
  root_execution_id TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  input_bytes INTEGER NOT NULL,
  expansions INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE thread_execution_v3 (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq > 0),
  event_id TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL CHECK(size >= 0),
  slot INTEGER NOT NULL CHECK(slot >= 0),
  digest TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY(thread_id,seq)
) WITHOUT ROWID;
CREATE TABLE thread_execution_snapshots (
  thread_id TEXT NOT NULL REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY(thread_id,seq)
) WITHOUT ROWID;
CREATE TABLE thread_execution_heads (
  thread_id TEXT PRIMARY KEY REFERENCES conversation_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  size INTEGER NOT NULL,
  digest TEXT NOT NULL,
  seed BLOB,
  dirty INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE thread_execution_deleted_envelopes (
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
CREATE INDEX idx_panes_workspace_id ON panes(workspace_id);
CREATE UNIQUE INDEX idx_panes_workspace_position ON panes(workspace_id, row_index, column_index);
CREATE INDEX idx_tasks_workspace_column ON tasks(workspace_id, column_name, position);
CREATE INDEX idx_task_executions_task_id ON task_executions(task_id, started_at DESC);
CREATE INDEX idx_github_checkpoints_workspace ON github_checkpoints(workspace_id, created_at DESC);
CREATE INDEX idx_background_jobs_workspace ON background_jobs(workspace_id, started_at DESC);
CREATE INDEX idx_session_forks_workspace ON session_forks(workspace_id, created_at DESC);
CREATE INDEX idx_task_dependencies_task ON task_dependencies(task_id);
CREATE INDEX idx_task_dependencies_depends_on ON task_dependencies(depends_on_task_id);
CREATE INDEX idx_mcp_servers_workspace ON mcp_servers(workspace_id);
CREATE UNIQUE INDEX idx_mcp_servers_name ON mcp_servers(COALESCE(workspace_id, ''), name);
CREATE INDEX idx_integration_members_group ON integration_group_members(group_id);
CREATE INDEX idx_integration_members_workspace ON integration_group_members(workspace_id);
CREATE UNIQUE INDEX idx_integration_sessions_member_provider
  ON integration_group_sessions(member_id, provider);
CREATE INDEX idx_integration_handoffs_group ON integration_handoffs(group_id, created_at DESC);
CREATE INDEX idx_semantic_embeddings_workspace_id ON semantic_embeddings(workspace_id);
CREATE INDEX idx_semantic_documents_workspace
  ON semantic_documents(workspace_id);
CREATE INDEX delegation_events_task ON delegation_events(task_id, cursor);
CREATE INDEX documentation_jobs_project ON documentation_jobs(project);
CREATE UNIQUE INDEX coordination_single_owner
  ON coordination_participants(task_id, role) WHERE role IN ('requester', 'executor');
CREATE INDEX conversation_events_turn ON conversation_events(thread_id, turn_id, seq);
CREATE INDEX conversation_event_envelopes_operation
  ON conversation_event_envelopes(thread_id, operation_id, seq);
CREATE INDEX conversation_operations_thread_state
  ON conversation_operations(thread_id, state, updated_at DESC);
CREATE INDEX conversation_checkpoints_thread
  ON conversation_checkpoints(thread_id, created_at DESC);
CREATE INDEX delegation_destination_execution ON delegations(json_extract(payload, '$.destinationExecutionId'));
CREATE INDEX delegation_destination_thread ON delegations(json_extract(payload, '$.destinationThreadId'));
CREATE INDEX delegation_destination_pane ON delegations(json_extract(payload, '$.paneId'));
CREATE INDEX delegation_origin_execution ON delegations(origin_execution);
CREATE INDEX delegation_task_workspace_updated
  ON delegation_task_index(workspace_id, updated_at DESC, task_id);
CREATE INDEX delegation_task_origin_workspace_updated
  ON delegation_task_index(origin_workspace_id, updated_at DESC, task_id);
CREATE INDEX delegation_task_project_state
  ON delegation_task_index(project, state, updated_at DESC);
CREATE INDEX delegation_task_branch
  ON delegation_task_index(project, branch);
CREATE INDEX delegation_operation_state
  ON delegation_operation_journal(state, started_at DESC);
CREATE INDEX idx_conversation_threads_workspace ON conversation_threads(workspace_id);
CREATE INDEX idx_conversation_threads_project ON conversation_threads(thread_project_id);
CREATE UNIQUE INDEX agent_team_coordinator ON agent_team_members(team_id)
  WHERE role='coordinator' AND archived=0;
CREATE UNIQUE INDEX agent_team_message_key ON agent_team_messages(team_id,COALESCE(sender_id,''),request_key);
CREATE INDEX agent_team_inbox ON agent_team_messages(recipient_id,sequence);
CREATE INDEX conversation_events_rev ON conversation_events(thread_id, rev);
CREATE INDEX idx_thread_audit_at ON thread_audit(at);
CREATE INDEX idx_thread_audit_thread ON thread_audit(thread_id, at);
CREATE INDEX idx_oxequery_saved_connection ON oxequery_saved_queries(connection_id, name);
CREATE INDEX idx_oxequery_history_connection ON oxequery_query_history(connection_id, ran_at DESC);
CREATE INDEX idx_oxequery_audit_ts ON oxequery_audit(ts DESC);
CREATE INDEX idx_oxequery_audit_connection ON oxequery_audit(connection_id, ts DESC);
CREATE INDEX idx_turn_usage_at ON turn_usage(at);
CREATE INDEX idx_turn_usage_project ON turn_usage(project_root, at);
CREATE INDEX idx_turn_usage_thread ON turn_usage(thread_id, at);
CREATE INDEX idx_work_runs_supervisor ON work_runs(supervisor_thread_id, created_at);
CREATE INDEX idx_work_tasks_thread ON work_tasks(thread_id);
CREATE INDEX idx_work_tasks_status ON work_tasks(status);
CREATE INDEX idx_work_events_run ON work_events(run_id, id);
CREATE UNIQUE INDEX idx_permission_rules_unique
  ON permission_rules(COALESCE(project_root, ''), kind, pattern, decision);
CREATE INDEX idx_agent_action_audit_ts ON agent_action_audit(ts DESC);
CREATE UNIQUE INDEX idx_thread_sections_name ON thread_sections(workspace_id, name COLLATE NOCASE);
CREATE INDEX idx_thread_sections_code_workspace ON thread_sections(code_workspace_id);
CREATE INDEX idx_thread_sections_thread_project ON thread_sections(thread_project_id);
CREATE INDEX idx_thread_section_assignments_section ON thread_section_assignments(workspace_id, section_id);
CREATE INDEX idx_remote_devices_active ON remote_devices(revoked, paired_at);
CREATE INDEX idx_remote_audit_ts ON remote_audit(ts DESC);
CREATE INDEX agent_seen_oldest ON agent_seen(seen_at);
CREATE INDEX idx_thread_place_writes_at ON thread_place_writes(thread_id, at DESC);
CREATE INDEX idx_agent_http_audit_ts ON agent_http_audit(ts DESC);
CREATE INDEX idx_agent_http_audit_workspace ON agent_http_audit(workspace_id, ts DESC);
CREATE INDEX idx_always_allow_rules_project ON always_allow_rules(project);
CREATE INDEX idx_container_starts_at ON container_starts(at DESC);
CREATE INDEX idx_feature_usage_days_day ON feature_usage_days(day);
CREATE INDEX idx_outgoing_hosts_last_seen ON outgoing_hosts(last_seen DESC);
CREATE INDEX idx_schedules_due ON schedules(enabled, next_run_at);
CREATE INDEX conversation_events_type ON conversation_events(thread_id, json_extract(data_json, '$.type'), seq);
CREATE INDEX conversation_turns_sequence ON conversation_turns(thread_id, json_extract(data_json, '$.sequence'));
CREATE INDEX conversation_turns_operation ON conversation_turns(thread_id, json_extract(data_json, '$.operationId'));
CREATE INDEX conversation_threads_status ON conversation_threads(json_extract(data_json, '$.status'));
CREATE INDEX idx_person_action_audit_ts ON person_action_audit(ts DESC);
CREATE INDEX idx_mcp_thread_handoff_trail_destination ON mcp_thread_handoff_trail(destination_thread_id, id);
CREATE INDEX idx_pane_bus_inbox ON pane_bus_messages(to_pane_id, acked_at, expires_at, created_at);
CREATE INDEX idx_pane_bus_correlation ON pane_bus_messages(correlation_id, created_at);
CREATE INDEX idx_remote_ssh_hosts_host_port
  ON remote_ssh_hosts(host, port, username);
CREATE INDEX idx_schedule_runs_schedule ON schedule_runs(schedule_id, at DESC);
CREATE UNIQUE INDEX idx_schedule_runs_event_dedup ON schedule_runs(schedule_id, event_key) WHERE event_key IS NOT NULL;
CREATE INDEX idx_schedule_runs_review ON schedule_runs(review_status, at DESC);
CREATE INDEX delegation_session_root
  ON delegation_session_bindings(canonical_root, updated_at DESC);
CREATE INDEX idx_provider_accounts_provider ON provider_accounts(provider);
CREATE INDEX idx_channels_workspace ON channels(workspace_id, archived_at);
CREATE INDEX idx_channel_events_channel ON channel_events(channel_id, seq);
CREATE INDEX idx_channel_tasks_channel ON channel_tasks(channel_id, state);
CREATE INDEX idx_channel_tasks_parent ON channel_tasks(parent_task_id);
CREATE INDEX idx_mcp_operations_ts ON mcp_operations(ts DESC);
CREATE INDEX idx_mcp_operations_scope ON mcp_operations(principal_hash, ts DESC);
CREATE INDEX idx_mcp_operations_actor ON mcp_operations(actor, ts DESC);
CREATE INDEX idx_mcp_operations_active ON mcp_operations(terminal) WHERE terminal = 0;
CREATE INDEX idx_mcp_lineage_root ON mcp_execution_lineage(root_execution_id, active);
CREATE INDEX idx_mcp_lineage_parent ON mcp_execution_lineage(parent_node_id);
CREATE INDEX idx_mcp_lineage_execution ON mcp_execution_lineage(execution_id);
CREATE INDEX thread_execution_slot ON thread_execution_v3(thread_id,slot,seq DESC);
CREATE INDEX conversation_turns_revision ON conversation_turns(thread_id, rev);
CREATE INDEX idx_conversation_operations_thread_kind_created ON conversation_operations(thread_id, kind, created_at DESC);
CREATE TRIGGER semantic_documents_ai AFTER INSERT ON semantic_documents BEGIN
  INSERT INTO semantic_documents_fts(rowid, workspace_id, file_path, content)
  VALUES (new.id, new.workspace_id, new.file_path, new.content);
END;
CREATE TRIGGER semantic_documents_ad AFTER DELETE ON semantic_documents BEGIN
  INSERT INTO semantic_documents_fts(semantic_documents_fts, rowid, workspace_id, file_path, content)
  VALUES ('delete', old.id, old.workspace_id, old.file_path, old.content);
END;
CREATE TRIGGER semantic_documents_au AFTER UPDATE ON semantic_documents BEGIN
  INSERT INTO semantic_documents_fts(semantic_documents_fts, rowid, workspace_id, file_path, content)
  VALUES ('delete', old.id, old.workspace_id, old.file_path, old.content);
  INSERT INTO semantic_documents_fts(rowid, workspace_id, file_path, content)
  VALUES (new.id, new.workspace_id, new.file_path, new.content);
END;
CREATE TRIGGER delegation_index_after_insert
AFTER INSERT ON delegations BEGIN
  INSERT INTO delegation_task_index(
    task_id, workspace_id, origin_workspace_id, project, state, branch,
    objective, surface, created_at, updated_at
  ) VALUES (
    NEW.id, NEW.workspace_id, json_extract(NEW.payload, '$.originWorkspaceId'),
    COALESCE(json_extract(NEW.payload, '$.project'), ''),
    COALESCE(json_extract(NEW.payload, '$.state'), 'interrupted'),
    COALESCE(json_extract(NEW.payload, '$.branch'), ''),
    COALESCE(json_extract(NEW.payload, '$.objective'), ''),
    COALESCE(json_extract(NEW.payload, '$.surface'), 'terminal'),
    COALESCE(json_extract(NEW.payload, '$.createdAt'), 0),
    COALESCE(json_extract(NEW.payload, '$.updatedAt'), 0)
  ) ON CONFLICT(task_id) DO UPDATE SET
    workspace_id = excluded.workspace_id,
    origin_workspace_id = excluded.origin_workspace_id,
    project = excluded.project,
    state = excluded.state,
    branch = excluded.branch,
    objective = excluded.objective,
    surface = excluded.surface,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at;
END;
CREATE TRIGGER delegation_index_after_update
AFTER UPDATE OF payload, workspace_id ON delegations BEGIN
  INSERT INTO delegation_task_index(
    task_id, workspace_id, origin_workspace_id, project, state, branch,
    objective, surface, created_at, updated_at
  ) VALUES (
    NEW.id, NEW.workspace_id, json_extract(NEW.payload, '$.originWorkspaceId'),
    COALESCE(json_extract(NEW.payload, '$.project'), ''),
    COALESCE(json_extract(NEW.payload, '$.state'), 'interrupted'),
    COALESCE(json_extract(NEW.payload, '$.branch'), ''),
    COALESCE(json_extract(NEW.payload, '$.objective'), ''),
    COALESCE(json_extract(NEW.payload, '$.surface'), 'terminal'),
    COALESCE(json_extract(NEW.payload, '$.createdAt'), 0),
    COALESCE(json_extract(NEW.payload, '$.updatedAt'), 0)
  ) ON CONFLICT(task_id) DO UPDATE SET
    workspace_id = excluded.workspace_id,
    origin_workspace_id = excluded.origin_workspace_id,
    project = excluded.project,
    state = excluded.state,
    branch = excluded.branch,
    objective = excluded.objective,
    surface = excluded.surface,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at;
END;
CREATE TRIGGER delegation_index_after_delete
AFTER DELETE ON delegations BEGIN
  DELETE FROM delegation_task_index WHERE task_id = OLD.id;
END;
CREATE TRIGGER oxequery_audit_no_update BEFORE UPDATE ON oxequery_audit
BEGIN SELECT RAISE(ABORT, 'oxequery_audit is append-only'); END;
CREATE TRIGGER agent_action_audit_no_update BEFORE UPDATE ON agent_action_audit
BEGIN SELECT RAISE(ABORT, 'agent_action_audit is append-only'); END;
CREATE TRIGGER remote_audit_no_update BEFORE UPDATE ON remote_audit
BEGIN SELECT RAISE(ABORT, 'remote_audit is append-only'); END;
CREATE TRIGGER agent_http_audit_no_update BEFORE UPDATE ON agent_http_audit
BEGIN SELECT RAISE(ABORT, 'agent_http_audit is append-only'); END;
CREATE TRIGGER person_action_audit_no_update BEFORE UPDATE ON person_action_audit
BEGIN SELECT RAISE(ABORT, 'person_action_audit is append-only'); END;
CREATE TRIGGER mcp_thread_handoff_trail_append_only
BEFORE UPDATE ON mcp_thread_handoff_trail
BEGIN
  SELECT RAISE(ABORT, 'mcp_thread_handoff_trail is append-only');
END;
CREATE TRIGGER execution_projection_insert AFTER INSERT ON conversation_events BEGIN
  UPDATE thread_execution_heads SET dirty=1 WHERE thread_id=NEW.thread_id AND dirty=0;
END;
CREATE TRIGGER execution_projection_update AFTER UPDATE OF data_json,turn_id,seq,thread_id ON conversation_events BEGIN
  UPDATE thread_execution_heads SET dirty=1 WHERE thread_id IN (OLD.thread_id,NEW.thread_id) AND dirty=0;
END;
CREATE TRIGGER execution_projection_delete BEFORE DELETE ON conversation_events
WHEN EXISTS (SELECT 1 FROM thread_execution_heads WHERE thread_id=OLD.thread_id) BEGIN
  UPDATE thread_execution_heads SET dirty=1 WHERE thread_id=OLD.thread_id AND dirty=0;
  INSERT OR IGNORE INTO thread_execution_deleted_envelopes
    SELECT thread_id,seq,event_id,operation_id,turn_id,generation,schema_version,created_at,updated_at
    FROM conversation_event_envelopes WHERE thread_id=OLD.thread_id AND seq=OLD.seq;
END;
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-claude', 'claude', 'claude', '[]', 1);
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-copilot', 'copilot shell', 'powershell.exe', '["-NoLogo"]', 1);
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-codex', 'codex', 'codex', '[]', 1);
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-antigravity', 'antigravity', 'agy', '[]', 1);
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-cursor', 'cursor', 'cursor-agent', '[]', 1);
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-powershell', 'PowerShell', 'powershell.exe', '["-NoLogo"]', 1);
INSERT INTO shell_profiles (id, name, executable, args_json, is_builtin) VALUES ('builtin-grok', 'grok', 'grok', '[]', 1);
INSERT INTO agent_profiles (agent_profile_id, name, provider, command, command_template, model, role, is_builtin, created_at, system_prompt, parent_provider) VALUES ('builtin-agent-claude', 'Claude', 'claude', 'claude', '{{task}}', NULL, NULL, 1, strftime('%s', 'now') * 1000, NULL, NULL);
INSERT INTO agent_profiles (agent_profile_id, name, provider, command, command_template, model, role, is_builtin, created_at, system_prompt, parent_provider) VALUES ('builtin-agent-copilot', 'Copilot', 'copilot', 'copilot', '{{task}}', NULL, NULL, 1, strftime('%s', 'now') * 1000, NULL, NULL);
INSERT INTO agent_profiles (agent_profile_id, name, provider, command, command_template, model, role, is_builtin, created_at, system_prompt, parent_provider) VALUES ('builtin-agent-codex', 'Codex', 'codex', 'codex', '{{task}}', NULL, NULL, 1, strftime('%s', 'now') * 1000, NULL, NULL);
INSERT INTO agent_profiles (agent_profile_id, name, provider, command, command_template, model, role, is_builtin, created_at, system_prompt, parent_provider) VALUES ('builtin-agent-antigravity', 'Antigravity', 'antigravity', 'agy', '{{task}}', NULL, NULL, 1, strftime('%s', 'now') * 1000, NULL, NULL);
INSERT INTO agent_profiles (agent_profile_id, name, provider, command, command_template, model, role, is_builtin, created_at, system_prompt, parent_provider) VALUES ('builtin-agent-cursor', 'Cursor', 'cursor', 'cursor-agent', '{{task}}', NULL, NULL, 1, strftime('%s', 'now') * 1000, NULL, NULL);
INSERT INTO agent_profiles (agent_profile_id, name, provider, command, command_template, model, role, is_builtin, created_at, system_prompt, parent_provider) VALUES ('builtin-agent-grok', 'Grok CLI', 'grok', 'grok', '{{task}}', NULL, NULL, 1, strftime('%s', 'now') * 1000, NULL, NULL);
INSERT INTO sqlite_sequence (name, seq) VALUES ('person_action_audit', 0);
PRAGMA user_version = 123;
