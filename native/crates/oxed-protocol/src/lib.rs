//! Wire protocol types and local-only endpoint / auth validation.
//! Behavioral parity target for `electron/main/services/terminal/pty-daemon-protocol.ts`.

pub mod codec;
pub mod handshake;
pub mod mux;
pub mod rle_lz;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use subtle::ConstantTimeEq;

pub const PTY_DAEMON_PROTOCOL_VERSION: u32 = 1;
pub const PTY_DAEMON_MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
pub const PTY_DAEMON_DEFAULT_IDLE_SHUTDOWN_MS: u64 = 5 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonSessionInfo {
    // A resposta direta de attach segue a ordem das chaves de serde_json::Value.
    pub alive: bool,
    pub cols: u16,
    pub cwd: String,
    pub pid: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process: Option<String>,
    pub rows: u16,
    pub session_id: String,
    pub started_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonAttachResult {
    // Manter a mesma ordem lexicográfica da resposta anterior.
    pub prologue: String,
    pub ring_tail: String,
    pub session: PtyDaemonSessionInfo,
    pub snapshot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonReadScreenResult {
    pub screen: String,
    pub osc_title: String,
    pub osc_progress: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PtyDaemonSnapshotResult {
    pub ansi: String,
    pub plain: String,
    pub cols: u16,
    pub rows: u16,
    pub cursor_x: u16,
    pub cursor_y: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OsProcessSampleResult {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    pub cpu_percent: f32,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchResult {
    pub branch: Option<String>,
    pub top_level: Option<String>,
    #[serde(default)]
    pub detached_head: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileHashEntry {
    pub path: String,
    pub exists: bool,
    pub bytes: u64,
    pub sha256: Option<String>,
    pub line_count: usize,
    #[serde(default)]
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitShowBlobResult {
    pub content: String,
    pub missing: bool,
    pub binary: bool,
    pub size: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusEntry {
    pub path: String,
    pub index_status: String,
    pub worktree_status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResult {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitStatusEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeSessionFile {
    pub agent: String,
    pub path: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSearchHit {
    pub agent: String,
    pub session_id: String,
    pub path: String,
    pub cwd: Option<String>,
    pub snippet: String,
    pub matches: usize,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchSubmatchEntry {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatchEntry {
    pub line_number: usize,
    pub line: String,
    pub submatches: Vec<SearchSubmatchEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchFileResultEntry {
    pub path: String,
    pub matches: Vec<SearchMatchEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchWorkspaceResult {
    pub files: Vec<SearchFileResultEntry>,
    pub total_matches: usize,
    pub total_files: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchFilesListResult {
    pub files: Vec<String>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedShellResult {
    pub commands: Vec<String>,
    pub writes: Vec<String>,
    pub unanalysable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShellRiskResult {
    pub risk: String,
    pub reversible: bool,
    pub guarded: bool,
    pub unanalysable: bool,
    pub commands: Vec<String>,
    pub writes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RedactSecretsResult {
    pub text: String,
    pub redacted: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlStatementInfo {
    pub kind: String,
    pub read_only: bool,
    pub tables: Vec<String>,
    pub sql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlAnalysisResult {
    pub valid: bool,
    pub read_only: bool,
    pub statements: Vec<SqlStatementInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CronEvalResult {
    pub valid: bool,
    pub next_runs_ms: Vec<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainerSummary {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub created: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainersResult {
    pub available: bool,
    pub containers: Vec<DockerContainerSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSseBatchResult {
    pub event_count: usize,
    pub event_types: Vec<String>,
    pub text_delta: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteScrubResult {
    pub text: String,
    pub redacted: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLineEntry {
    pub kind: String,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunkEntry {
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
    pub lines: Vec<DiffLineEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextDiffResult {
    pub additions: usize,
    pub deletions: usize,
    pub hunks: Vec<DiffHunkEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffSummaryEntry {
    pub path: String,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeDiffSummaryResult {
    pub branch: Option<String>,
    pub files: Vec<GitDiffSummaryEntry>,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsageBucket {
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UsageAggregateResult {
    pub sessions_scanned: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub models: Vec<ModelUsageBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PolicyEvalResult {
    pub decision: String,
    pub risk: String,
    pub reason: String,
    pub guarded: bool,
    pub unanalysable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PgQueryResult {
    pub ok: bool,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub row_count: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProcessGroupUsage {
    pub group_id: String,
    pub kind: String,
    pub label: String,
    pub root_pid: u32,
    pub process_count: usize,
    pub pids: Vec<u32>,
    pub memory_bytes: u64,
    pub cpu_percent: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceUsageResult {
    pub daemon_pid: u32,
    pub daemon_memory_bytes: u64,
    pub total_memory_bytes: u64,
    pub total_cpu_percent: f32,
    pub total_processes: usize,
    pub groups: Vec<ProcessGroupUsage>,
    #[serde(default)]
    pub samples: Vec<ResourceSample>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timings: Option<ResourceTimings>,
}

/// Disjoint monotonic intervals before serialization. Never includes process identities.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceTimings {
    pub queue_us: u64,
    pub prepare_us: u64,
    pub collect_us: u64,
    pub enrich_us: u64,
}

/// Optional diagnostic hint. No executable names, paths or arguments on the wire.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AgentProcessRole {
    Provider,
    Shell,
    ConsoleHost,
    PackageManager,
    Node,
    Compiler,
    Browser,
    McpOxeSpace,
    McpPlaywright,
    McpAzureDevOps,
    McpRelay,
    Unknown,
}

/// Internal daemon-to-main telemetry. Never forward the OS inventory to a renderer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSample {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<AgentProcessRole>,
    pub pid: u32,
    pub ppid: u32,
    pub started: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_resident_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private_commit_bytes: Option<u64>,
    /// Linux diagnostics only. Absent on older daemons and when disabled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pss_requested: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pss_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swap_pss_bytes: Option<u64>,
    /// Unix milliseconds of this process's rollup, independent of the RSS sample.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pss_sampled_at: Option<u64>,
    pub memory_bytes: u64,
    pub cpu_percent: f32,
    pub read_bytes: u64,
    pub written_bytes: u64,
    pub app_instance: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitEntry {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub email: String,
    pub timestamp_ms: i64,
    pub subject: String,
    pub parents: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogResult {
    pub commits: Vec<GitCommitEntry>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRefEntry {
    pub name: String,
    pub full_name: String,
    pub kind: String,
    pub target_hash: String,
    pub is_head: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRefsResult {
    pub head: Option<String>,
    pub refs: Vec<GitRefEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlFormatResult {
    pub ok: bool,
    pub formatted: String,
    pub statement_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRowsResult {
    pub ok: bool,
    pub format: String,
    pub row_count: usize,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentScreenStateResult {
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpAuditTarget {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    pub is_private_or_metadata: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpAuditResult {
    pub has_network_activity: bool,
    pub risk: String,
    pub tools: Vec<String>,
    pub targets: Vec<HttpAuditTarget>,
    pub has_exfiltration_flag: bool,
    pub has_pipe_to_shell: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub primary_key: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlTableInfo {
    pub table_name: String,
    pub columns: Vec<DdlColumnInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DdlSchemaResult {
    pub ok: bool,
    pub tables: Vec<DdlTableInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SafeLimitResult {
    pub ok: bool,
    pub sql: String,
    pub modified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileMeta {
    pub path: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTreeSnapshotResult {
    pub files: Vec<WorkspaceFileMeta>,
    pub truncated: bool,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTreeDiffResult {
    pub added: Vec<String>,
    pub modified: Vec<String>,
    pub deleted: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetailResult {
    pub found: bool,
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub email: String,
    pub timestamp_ms: i64,
    pub subject: String,
    pub body: String,
    pub parents: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretFinding {
    pub path: String,
    pub line_number: usize,
    pub rule: String,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretScanResult {
    pub findings: Vec<SecretFinding>,
    pub files_scanned: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolEntry {
    pub name: String,
    pub kind: String,
    pub path: String,
    pub line_number: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSymbolsResult {
    pub symbols: Vec<WorkspaceSymbolEntry>,
    pub files_scanned: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyStatsResult {
    pub count: usize,
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub p50: f64,
    pub p90: f64,
    pub p95: f64,
    pub p99: f64,
    pub stddev: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeBaseResult {
    pub found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTreeEntry {
    pub name: String,
    pub kind: String,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTreeListResult {
    pub entries: Vec<GitTreeEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainNodeSummary {
    pub depth: usize,
    pub node_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relation: Option<String>,
    pub total_cost: f64,
    pub plan_rows: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_rows: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_time_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainPlanResult {
    pub ok: bool,
    pub total_cost: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_time_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub planning_time_ms: Option<f64>,
    pub seq_scans: Vec<String>,
    pub warnings: Vec<String>,
    pub nodes: Vec<ExplainNodeSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvEntrySummary {
    pub key: String,
    pub line_number: usize,
    pub has_value: bool,
    pub is_secret: bool,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvParseResult {
    pub entries: Vec<EnvEntrySummary>,
    pub duplicate_keys: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownHeading {
    pub level: u8,
    pub slug: String,
    pub text: String,
    pub line_number: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownCodeBlock {
    pub language: String,
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownOutlineResult {
    pub headings: Vec<MarkdownHeading>,
    pub code_blocks: Vec<MarkdownCodeBlock>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathGuardResult {
    pub allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normalized_relative: Option<String>,
    pub is_sensitive: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpFrameEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    pub is_response: bool,
    pub is_notification: bool,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpParseFramesResult {
    pub frames: Vec<McpFrameEntry>,
    pub remaining_offset: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolValidationResult {
    pub valid: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchPreviewResult {
    pub ok: bool,
    pub patched: String,
    pub hunks_applied: usize,
    pub additions: usize,
    pub deletions: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchApplyResult {
    pub ok: bool,
    pub dry_run: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_sha256: Option<String>,
    pub hunks_applied: usize,
    pub additions: usize,
    pub deletions: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTaskSpec {
    pub id: String,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub mutation_scope: Vec<String>,
    #[serde(default)]
    pub estimated_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowWave {
    pub index: usize,
    pub task_ids: Vec<String>,
    pub estimated_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPlanResult {
    pub ok: bool,
    pub waves: Vec<WorkflowWave>,
    pub critical_path: Vec<String>,
    pub sequential_ms: u64,
    pub parallel_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzyMatchEntry {
    pub index: usize,
    pub text: String,
    pub score: i32,
    pub positions: Vec<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzyRankResult {
    pub matches: Vec<FuzzyMatchEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bm25DocumentInput {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bm25HitEntry {
    pub id: String,
    pub score: f64,
    pub matched_terms: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bm25SearchResult {
    pub hits: Vec<Bm25HitEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
pub enum PtyDaemonRequest {
    #[serde(rename = "hello", rename_all = "camelCase")]
    Hello {
        id: u64,
        token: String,
        protocol_version: u32,
    },
    #[serde(rename = "listSessions")]
    ListSessions { id: u64 },
    #[serde(rename = "spawnSession", rename_all = "camelCase")]
    SpawnSession {
        id: u64,
        session_id: String,
        file: String,
        args: Vec<String>,
        cwd: String,
        cols: u16,
        rows: u16,
        #[serde(default)]
        env: Option<HashMap<String, String>>,
    },
    #[serde(rename = "attachSession", rename_all = "camelCase")]
    AttachSession { id: u64, session_id: String },
    #[serde(rename = "detachSession", rename_all = "camelCase")]
    DetachSession { id: u64, session_id: String },
    #[serde(rename = "write", rename_all = "camelCase")]
    Write {
        id: u64,
        session_id: String,
        data: String,
    },
    #[serde(rename = "resize", rename_all = "camelCase")]
    Resize {
        id: u64,
        session_id: String,
        cols: u16,
        rows: u16,
    },
    #[serde(rename = "killSession", rename_all = "camelCase")]
    KillSession {
        id: u64,
        session_id: String,
        #[serde(default)]
        #[allow(dead_code)]
        signal: Option<String>,
    },
    #[serde(rename = "readScreen", rename_all = "camelCase")]
    ReadScreen { id: u64, session_id: String },
    #[serde(rename = "readSnapshot", rename_all = "camelCase")]
    ReadSnapshot { id: u64, session_id: String },
    #[serde(rename = "sampleOsProcesses")]
    SampleOsProcesses { id: u64 },
    #[serde(rename = "killProcessTree")]
    KillProcessTree { id: u64, pid: u32 },
    #[serde(rename = "gitBranch")]
    GitBranch {
        id: u64,
        cwd: String,
        #[serde(default)]
        home: Option<String>,
    },
    #[serde(rename = "hashFiles")]
    HashFiles {
        id: u64,
        root: String,
        paths: Vec<String>,
    },
    #[serde(rename = "gitShowBlob")]
    GitShowBlob {
        id: u64,
        root: String,
        rev: String,
        path: String,
    },
    #[serde(rename = "gitStatus")]
    GitStatus { id: u64, root: String },
    #[serde(rename = "discoverNativeSessions", rename_all = "camelCase")]
    DiscoverNativeSessions {
        id: u64,
        #[serde(default)]
        claude_root: Option<String>,
        #[serde(default)]
        codex_root: Option<String>,
    },
    #[serde(rename = "searchTranscripts", rename_all = "camelCase")]
    SearchTranscripts {
        id: u64,
        query: String,
        #[serde(default)]
        claude_root: Option<String>,
        #[serde(default)]
        codex_root: Option<String>,
        #[serde(default)]
        limit: Option<usize>,
    },
    #[serde(rename = "listFiles", rename_all = "camelCase")]
    ListFiles {
        id: u64,
        root: String,
        #[serde(default)]
        max_files: Option<usize>,
    },
    #[serde(rename = "searchFiles", rename_all = "camelCase")]
    SearchFiles {
        id: u64,
        root: String,
        query: String,
        #[serde(default)]
        case_sensitive: bool,
        #[serde(default)]
        is_regex: bool,
        #[serde(default)]
        include_ignored: bool,
        #[serde(default)]
        globs: Vec<String>,
    },
    #[serde(rename = "parseShell")]
    ParseShell { id: u64, line: String },
    #[serde(rename = "classifyShellRisk")]
    ClassifyShellRisk { id: u64, line: String },
    #[serde(rename = "redactSecrets")]
    RedactSecrets { id: u64, text: String },
    #[serde(rename = "analyzeSql")]
    AnalyzeSql {
        id: u64,
        sql: String,
        #[serde(default)]
        dialect: Option<String>,
    },
    #[serde(rename = "evaluateCron", rename_all = "camelCase")]
    EvaluateCron {
        id: u64,
        expression: String,
        from_ms: u64,
        #[serde(default)]
        count: Option<usize>,
    },
    #[serde(rename = "listDockerContainers", rename_all = "camelCase")]
    ListDockerContainers {
        id: u64,
        #[serde(default)]
        all: bool,
        #[serde(default)]
        socket_path: Option<String>,
    },
    #[serde(rename = "parseSseBatch")]
    ParseSseBatch { id: u64, chunk: String },
    #[serde(rename = "scrubRemoteText")]
    ScrubRemoteText {
        id: u64,
        text: String,
        #[serde(default)]
        roots: Vec<String>,
    },
    #[serde(rename = "diffText", rename_all = "camelCase")]
    DiffText {
        id: u64,
        old_text: String,
        new_text: String,
        #[serde(default)]
        context_lines: Option<usize>,
    },
    #[serde(rename = "worktreeDiffSummary")]
    WorktreeDiffSummary { id: u64, root: String },
    #[serde(rename = "aggregateUsage", rename_all = "camelCase")]
    AggregateUsage {
        id: u64,
        #[serde(default)]
        claude_root: Option<String>,
        #[serde(default)]
        codex_root: Option<String>,
        #[serde(default)]
        since_ms: Option<u64>,
    },
    #[serde(rename = "evaluateShellPolicy", rename_all = "camelCase")]
    EvaluateShellPolicy {
        id: u64,
        line: String,
        #[serde(default)]
        allow_rules: Vec<String>,
        #[serde(default)]
        deny_rules: Vec<String>,
    },
    #[serde(rename = "pgQuery", rename_all = "camelCase")]
    PgQuery {
        id: u64,
        connection_url: String,
        sql: String,
        #[serde(default)]
        max_rows: Option<usize>,
        #[serde(default)]
        timeout_ms: Option<u64>,
    },
    #[serde(rename = "gitLog", rename_all = "camelCase")]
    GitLog {
        id: u64,
        root: String,
        #[serde(default)]
        rev: Option<String>,
        #[serde(default)]
        limit: Option<usize>,
    },
    #[serde(rename = "gitRefs")]
    GitRefs { id: u64, root: String },
    #[serde(rename = "formatSql")]
    FormatSql {
        id: u64,
        sql: String,
        #[serde(default)]
        dialect: Option<String>,
    },
    #[serde(rename = "exportRows")]
    ExportRows {
        id: u64,
        columns: Vec<String>,
        rows: Vec<Vec<serde_json::Value>>,
        format: String,
    },
    #[serde(rename = "classifyAgentScreen", rename_all = "camelCase")]
    ClassifyAgentScreen {
        id: u64,
        lines: Vec<String>,
        #[serde(default)]
        agent_hint: Option<String>,
    },
    #[serde(rename = "auditHttpCommand")]
    AuditHttpCommand { id: u64, line: String },
    #[serde(rename = "extractDdlSchema")]
    ExtractDdlSchema {
        id: u64,
        sql: String,
        #[serde(default)]
        dialect: Option<String>,
    },
    #[serde(rename = "injectSafeLimit", rename_all = "camelCase")]
    InjectSafeLimit {
        id: u64,
        sql: String,
        max_rows: usize,
        #[serde(default)]
        dialect: Option<String>,
    },
    #[serde(rename = "snapshotWorkspaceTree", rename_all = "camelCase")]
    SnapshotWorkspaceTree {
        id: u64,
        root: String,
        #[serde(default)]
        max_files: Option<usize>,
    },
    #[serde(rename = "showGitCommit")]
    ShowGitCommit { id: u64, root: String, rev: String },
    #[serde(rename = "scanWorkspaceSecrets", rename_all = "camelCase")]
    ScanWorkspaceSecrets {
        id: u64,
        root: String,
        #[serde(default)]
        max_findings: Option<usize>,
    },
    #[serde(rename = "indexWorkspaceSymbols")]
    IndexWorkspaceSymbols {
        id: u64,
        root: String,
        #[serde(default)]
        query: Option<String>,
        #[serde(default)]
        limit: Option<usize>,
    },
    #[serde(rename = "computeLatencyStats")]
    ComputeLatencyStats { id: u64, samples: Vec<f64> },
    #[serde(rename = "gitMergeBase", rename_all = "camelCase")]
    GitMergeBase {
        id: u64,
        root: String,
        rev_a: String,
        rev_b: String,
    },
    #[serde(rename = "listGitTree", rename_all = "camelCase")]
    ListGitTree {
        id: u64,
        root: String,
        rev: String,
        #[serde(default)]
        sub_path: Option<String>,
    },
    #[serde(rename = "analyzeExplainPlan", rename_all = "camelCase")]
    AnalyzeExplainPlan { id: u64, plan_json: String },
    #[serde(rename = "parseEnvFile")]
    ParseEnvFile { id: u64, content: String },
    #[serde(rename = "parseMarkdownOutline")]
    ParseMarkdownOutline { id: u64, content: String },
    #[serde(rename = "validateWorkspacePath", rename_all = "camelCase")]
    ValidateWorkspacePath {
        id: u64,
        workspace_root: String,
        candidate: String,
    },
    #[serde(rename = "parseMcpFrames")]
    ParseMcpFrames { id: u64, buffer: String },
    #[serde(rename = "validateMcpToolCall", rename_all = "camelCase")]
    ValidateMcpToolCall {
        id: u64,
        tool_name: String,
        schema: serde_json::Value,
        arguments: serde_json::Value,
    },
    #[serde(rename = "previewUnifiedPatch")]
    PreviewUnifiedPatch {
        id: u64,
        original: String,
        patch: String,
    },
    #[serde(rename = "applyUnifiedPatch", rename_all = "camelCase")]
    ApplyUnifiedPatch {
        id: u64,
        workspace_root: String,
        relative_path: String,
        patch: String,
        #[serde(default)]
        expected_sha256: Option<String>,
        #[serde(default)]
        dry_run: bool,
    },
    #[serde(rename = "planWorkflowWaves")]
    PlanWorkflowWaves {
        id: u64,
        tasks: Vec<WorkflowTaskSpec>,
    },
    #[serde(rename = "fuzzyRank")]
    FuzzyRank {
        id: u64,
        query: String,
        candidates: Vec<String>,
        #[serde(default)]
        limit: Option<usize>,
    },
    #[serde(rename = "bm25Search")]
    Bm25Search {
        id: u64,
        query: String,
        documents: Vec<Bm25DocumentInput>,
        #[serde(default)]
        limit: Option<usize>,
    },
    #[serde(rename = "trackProcess", rename_all = "camelCase")]
    TrackProcess {
        id: u64,
        group_id: String,
        kind: String,
        label: String,
        pid: u32,
    },
    #[serde(rename = "killGroup", rename_all = "camelCase")]
    KillGroup { id: u64, group_id: String },
    #[serde(rename = "getResourceUsage")]
    GetResourceUsage {
        id: u64,
        #[serde(default, rename = "rootPids", skip_serializing_if = "Option::is_none")]
        root_pids: Option<Vec<u32>>,
    },
    #[serde(rename = "shutdown")]
    Shutdown { id: u64 },
}

impl PtyDaemonRequest {
    pub fn id(&self) -> u64 {
        match self {
            Self::Hello { id, .. }
            | Self::ListSessions { id }
            | Self::SpawnSession { id, .. }
            | Self::AttachSession { id, .. }
            | Self::DetachSession { id, .. }
            | Self::Write { id, .. }
            | Self::Resize { id, .. }
            | Self::KillSession { id, .. }
            | Self::ReadScreen { id, .. }
            | Self::ReadSnapshot { id, .. }
            | Self::SampleOsProcesses { id }
            | Self::KillProcessTree { id, .. }
            | Self::GitBranch { id, .. }
            | Self::HashFiles { id, .. }
            | Self::GitShowBlob { id, .. }
            | Self::GitStatus { id, .. }
            | Self::DiscoverNativeSessions { id, .. }
            | Self::SearchTranscripts { id, .. }
            | Self::ListFiles { id, .. }
            | Self::SearchFiles { id, .. }
            | Self::ParseShell { id, .. }
            | Self::ClassifyShellRisk { id, .. }
            | Self::RedactSecrets { id, .. }
            | Self::AnalyzeSql { id, .. }
            | Self::EvaluateCron { id, .. }
            | Self::ListDockerContainers { id, .. }
            | Self::ParseSseBatch { id, .. }
            | Self::ScrubRemoteText { id, .. }
            | Self::DiffText { id, .. }
            | Self::WorktreeDiffSummary { id, .. }
            | Self::AggregateUsage { id, .. }
            | Self::EvaluateShellPolicy { id, .. }
            | Self::PgQuery { id, .. }
            | Self::GitLog { id, .. }
            | Self::GitRefs { id, .. }
            | Self::FormatSql { id, .. }
            | Self::ExportRows { id, .. }
            | Self::ClassifyAgentScreen { id, .. }
            | Self::AuditHttpCommand { id, .. }
            | Self::ExtractDdlSchema { id, .. }
            | Self::InjectSafeLimit { id, .. }
            | Self::SnapshotWorkspaceTree { id, .. }
            | Self::ShowGitCommit { id, .. }
            | Self::ScanWorkspaceSecrets { id, .. }
            | Self::IndexWorkspaceSymbols { id, .. }
            | Self::ComputeLatencyStats { id, .. }
            | Self::GitMergeBase { id, .. }
            | Self::ListGitTree { id, .. }
            | Self::AnalyzeExplainPlan { id, .. }
            | Self::ParseEnvFile { id, .. }
            | Self::ParseMarkdownOutline { id, .. }
            | Self::ValidateWorkspacePath { id, .. }
            | Self::ParseMcpFrames { id, .. }
            | Self::ValidateMcpToolCall { id, .. }
            | Self::PreviewUnifiedPatch { id, .. }
            | Self::ApplyUnifiedPatch { id, .. }
            | Self::PlanWorkflowWaves { id, .. }
            | Self::FuzzyRank { id, .. }
            | Self::Bm25Search { id, .. }
            | Self::TrackProcess { id, .. }
            | Self::KillGroup { id, .. }
            | Self::GetResourceUsage { id, .. }
            | Self::Shutdown { id } => *id,
        }
    }

    pub fn is_hello(&self) -> bool {
        matches!(self, Self::Hello { .. })
    }
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum PtyDaemonResponse<T = serde_json::Value> {
    Ok { id: u64, ok: bool, result: T },
    Err { id: u64, ok: bool, error: String },
}

impl PtyDaemonResponse {
    // Evita copiar o replay para um Value sob o mutex da sessão.
    pub fn attached(
        id: u64,
        result: PtyDaemonAttachResult,
    ) -> PtyDaemonResponse<PtyDaemonAttachResult> {
        PtyDaemonResponse::Ok {
            id,
            ok: true,
            result,
        }
    }

    pub fn ok<T: Serialize>(id: u64, result: T) -> Self {
        Self::Ok {
            id,
            ok: true,
            result: serde_json::to_value(result).unwrap_or(serde_json::Value::Null),
        }
    }

    pub fn err(id: u64, error: impl Into<String>) -> Self {
        Self::Err {
            id,
            ok: false,
            error: error.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event")]
pub enum PtyDaemonEvent<T: AsRef<str> = String> {
    #[serde(rename = "data", rename_all = "camelCase")]
    Data { session_id: T, data: T },
    #[serde(rename = "exit", rename_all = "camelCase")]
    Exit {
        session_id: T,
        exit_code: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        signal: Option<i32>,
    },
    #[serde(rename = "process", rename_all = "camelCase")]
    #[allow(dead_code)]
    Process { session_id: T, process: T },
}

/// Constant-time token comparison matching `tokensEqual` in TS.
pub fn tokens_equal(expected: &str, provided: &str) -> bool {
    let a = expected.as_bytes();
    let b = provided.as_bytes();
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    bool::from(a.ct_eq(b))
}

/// Deterministic 16-hex-char hash fragment matching `daemonUserHash(seed)`.
#[allow(dead_code)]
pub fn daemon_user_hash(seed: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(seed.as_bytes());
    let digest = hasher.finalize();
    hex::encode(digest)[..16].to_string()
}

/// Strict local-only endpoint validation matching `assertLocalDaemonEndpoint`.
/// Rejects URLs, TCP host:port, relative paths, `..`, and NUL bytes.
pub fn assert_local_daemon_endpoint(endpoint: &str, is_win32: bool) -> Result<(), String> {
    let trimmed = endpoint.trim();
    if trimmed.is_empty() {
        return Err("PTY daemon endpoint must not be empty".into());
    }
    if let Some(pos) = trimmed.find("://") {
        let scheme = &trimmed[..pos];
        if !scheme.is_empty()
            && scheme.as_bytes()[0].is_ascii_alphabetic()
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
        {
            return Err(format!(
                "PTY daemon refuses URL/network endpoint: {trimmed}"
            ));
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    for prefix in ["0.0.0.0", "127.0.0.1", "localhost", "::1", "[::1]", "::"] {
        if lower == prefix || lower.starts_with(&format!("{prefix}:")) {
            return Err(format!(
                "PTY daemon refuses TCP host:port endpoint: {trimmed}"
            ));
        }
    }
    if !trimmed.contains('\\') && !trimmed.contains('/') {
        if let Some((host, port)) = trimmed.rsplit_once(':') {
            if !host.is_empty() && !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!(
                    "PTY daemon refuses TCP host:port endpoint: {trimmed}"
                ));
            }
        }
    }

    if is_win32 {
        let Some(rest) = trimmed.strip_prefix(r"\\.\pipe\") else {
            return Err(format!(
                r"PTY daemon requires a Windows Named Pipe (\\.\pipe\...): {trimmed}"
            ));
        };
        if rest.is_empty()
            || !rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return Err(format!(
                r"PTY daemon requires a Windows Named Pipe (\\.\pipe\...): {trimmed}"
            ));
        }
        return Ok(());
    }

    if !trimmed.starts_with('/') || trimmed.contains("..") || trimmed.contains('\0') {
        return Err(format!(
            "PTY daemon requires an absolute local Unix Domain Socket path: {trimmed}"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_tcp_and_url_endpoints() {
        assert!(assert_local_daemon_endpoint("0.0.0.0:9229", true).is_err());
        assert!(assert_local_daemon_endpoint("127.0.0.1:9229", false).is_err());
        assert!(assert_local_daemon_endpoint("tcp://127.0.0.1:9229", false).is_err());
        assert!(assert_local_daemon_endpoint("http://localhost:8080", false).is_err());
        assert!(assert_local_daemon_endpoint("localhost", true).is_err());
        assert!(assert_local_daemon_endpoint("../escape.sock", false).is_err());
        assert!(assert_local_daemon_endpoint("/tmp/../escape.sock", false).is_err());
    }

    #[test]
    fn accepts_valid_local_endpoints() {
        assert!(assert_local_daemon_endpoint(r"\\.\pipe\oxespace-pty-abc123", true).is_ok());
        assert!(assert_local_daemon_endpoint("/tmp/oxespace-pty.sock", false).is_ok());
    }

    #[test]
    fn constant_time_token_comparison() {
        assert!(tokens_equal("abcdef0123456789", "abcdef0123456789"));
        assert!(!tokens_equal("abcdef0123456789", "abcdef0123456780"));
        assert!(!tokens_equal("", ""));
        assert!(!tokens_equal("abc", "abcd"));
    }
}
