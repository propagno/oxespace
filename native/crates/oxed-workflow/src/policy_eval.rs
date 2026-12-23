//! Pure-Rust approval and tool policy evaluator (`oxed-workflow`).
//!
//! Evaluates tool execution requests against a declarative [`ApprovalPolicy`]:
//! - Precedence: explicit denylists always win over allowlists and policy modes.
//! - Destructive operations (e.g. `rm -rf /`, `git reset --hard`, `git push --force`,
//!   `DROP TABLE`) always require explicit approval unless running in [`PolicyMode::FullAccess`]
//!   and not matched by any denylist.
//! - Auto-approved decisions return `silent: true`, matching OXESpace's v1.6.12
//!   auto-approval silencing contract.

use serde::{Deserialize, Serialize};

/// High-level approval policy mode for a conversation or agent session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum PolicyMode {
    /// Prompt the user for every tool call unless matched by an explicit allowlist.
    #[default]
    Ask,
    /// Silently auto-approve read-only and search operations; prompt for mutations/exec.
    AutoApproveReads,
    /// Silently auto-approve non-destructive operations; still prompt on destructive ones.
    AlwaysAllow,
    /// Silently auto-approve all operations not explicitly denied (including destructive ones).
    FullAccess,
    /// Deny every operation unconditionally.
    DenyAll,
}

impl PolicyMode {
    /// Parses a policy mode string (case-insensitive, accepts kebab-case or snake_case).
    pub fn parse(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase().replace('_', "-");
        match normalized.as_str() {
            "ask" | "on-request" | "untrusted" => Some(Self::Ask),
            "auto-approve-reads" | "auto-reads" => Some(Self::AutoApproveReads),
            "always-allow" | "auto" => Some(Self::AlwaysAllow),
            "full-access" | "yolo" | "bypass-permissions" => Some(Self::FullAccess),
            "deny-all" | "deny" => Some(Self::DenyAll),
            _ => None,
        }
    }

    /// Returns `true` if this mode can auto-approve at least some tool kinds silently.
    pub fn supports_silent_approval(self) -> bool {
        matches!(
            self,
            Self::AutoApproveReads | Self::AlwaysAllow | Self::FullAccess
        )
    }
}

/// Canonical classification of a tool operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolKind {
    Read,
    Search,
    Write,
    Exec,
    Network,
    Destructive,
}

/// Outcome of policy evaluation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DecisionKind {
    Allow,
    Ask,
    Deny,
}

/// Structured result returned by [`evaluate_approval_policy`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PolicyDecision {
    pub decision: DecisionKind,
    pub reason: String,
    /// `true` when the request was auto-approved by policy and should not surface
    /// an interactive approval prompt to the user.
    pub silent: bool,
}

/// Declarative approval policy with mode and explicit allow/deny lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ApprovalPolicy {
    pub mode: PolicyMode,
    #[serde(default)]
    pub allow_commands: Vec<String>,
    #[serde(default)]
    pub deny_commands: Vec<String>,
    #[serde(default)]
    pub allow_paths: Vec<String>,
    #[serde(default)]
    pub deny_paths: Vec<String>,
    #[serde(default)]
    pub allow_tools: Vec<String>,
    #[serde(default)]
    pub deny_tools: Vec<String>,
}

impl ApprovalPolicy {
    /// Creates a policy with the given [`PolicyMode`] and empty allow/deny lists.
    pub fn new(mode: PolicyMode) -> Self {
        Self {
            mode,
            ..Self::default()
        }
    }
}

/// Tool/command approval request to evaluate against an [`ApprovalPolicy`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalRequest {
    pub tool_name: String,
    #[serde(default)]
    pub kind: Option<ToolKind>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub paths: Vec<String>,
}

impl ApprovalRequest {
    /// Convenience constructor for a tool request with no command or paths.
    pub fn tool(tool_name: impl Into<String>) -> Self {
        Self {
            tool_name: tool_name.into(),
            kind: None,
            command: None,
            paths: Vec::new(),
        }
    }
}

/// Classifies a tool call into a canonical [`ToolKind`] based on its name and optional command.
pub fn classify_tool_kind(tool_name: &str, command: Option<&str>) -> ToolKind {
    if let Some(cmd) = command {
        if detect_destructive_pattern(cmd).is_some() {
            return ToolKind::Destructive;
        }
    }

    let name = tool_name.trim().to_ascii_lowercase();

    if name.contains("delete")
        || name.contains("remove")
        || name.contains("destroy")
        || name.contains("drop")
        || name.contains("wipe")
        || name.contains("purge")
    {
        return ToolKind::Destructive;
    }

    if name.contains("fetch")
        || name.contains("http")
        || name.contains("web")
        || name.contains("curl")
        || name.contains("browser")
        || name.contains("network")
        || name.contains("download")
        || name.contains("upload")
    {
        return ToolKind::Network;
    }

    if name.contains("search")
        || name.contains("grep")
        || name.contains("glob")
        || name.contains("find")
        || name.contains("lookup")
    {
        return ToolKind::Search;
    }

    if name == "read"
        || name.starts_with("read_")
        || name.ends_with("_read")
        || name.contains("view_file")
        || name.contains("list_dir")
        || name.contains("list_files")
        || name.contains("stat")
        || name.contains("inspect")
        || name.contains("cat")
    {
        return ToolKind::Read;
    }

    if name.contains("exec")
        || name.contains("shell")
        || name.contains("bash")
        || name.contains("command")
        || name.contains("terminal")
        || name.contains("spawn")
        || name.contains("run_")
        || name == "run"
    {
        return ToolKind::Exec;
    }

    if name.contains("write")
        || name.contains("edit")
        || name.contains("patch")
        || name.contains("create")
        || name.contains("replace")
        || name.contains("append")
        || name.contains("rename")
        || name.contains("move")
        || name.contains("mkdir")
    {
        return ToolKind::Write;
    }

    if command.is_some() {
        ToolKind::Exec
    } else {
        ToolKind::Write
    }
}

/// Detects well-known destructive shell/SQL command patterns.
/// Returns a short label describing the matched destructive pattern, if any.
pub fn detect_destructive_pattern(command: &str) -> Option<&'static str> {
    let normalized = collapse_whitespace(command).to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }

    // Filesystem recursive force deletion targeting root, home, current dir, or wildcard
    if is_destructive_rm(&normalized) {
        return Some("destructive recursive rm");
    }

    // Git history/remote destructive operations
    if contains_token_sequence(&normalized, &["git", "reset", "--hard"]) {
        return Some("git reset --hard");
    }
    if is_destructive_git_push(&normalized) {
        return Some("git push --force");
    }
    if contains_token_sequence(&normalized, &["git", "clean"])
        && (has_short_flag(&normalized, 'f') || normalized.contains("--force"))
    {
        return Some("git clean -f");
    }

    // Destructive SQL statements
    if normalized.contains("drop table") {
        return Some("DROP TABLE");
    }
    if normalized.contains("drop database") {
        return Some("DROP DATABASE");
    }
    if normalized.contains("drop schema") {
        return Some("DROP SCHEMA");
    }
    if normalized.contains("truncate table") {
        return Some("TRUNCATE TABLE");
    }

    // Disk / OS destructive commands
    if normalized.contains("mkfs.")
        || contains_token_sequence(&normalized, &["mkfs"])
        || normalized.contains("dd if=")
        || normalized.contains("format c:")
        || normalized.contains(":(){ :|:& };:")
    {
        return Some("destructive system command");
    }

    // Windows recursive quiet delete
    if (normalized.contains("rd /s") || normalized.contains("rmdir /s") || normalized.contains("del /s"))
        && normalized.contains("/q")
    {
        return Some("destructive windows delete");
    }
    if normalized.contains("remove-item")
        && normalized.contains("-recurse")
        && normalized.contains("-force")
    {
        return Some("Remove-Item -Recurse -Force");
    }

    None
}

/// Evaluates an [`ApprovalRequest`] against an [`ApprovalPolicy`].
///
/// Evaluation order:
/// 1. Explicit denylists (`deny_tools`, `deny_commands`, `deny_paths`) -> `Deny` (always wins).
/// 2. `PolicyMode::DenyAll` -> `Deny`.
/// 3. Destructive operations -> `Allow` (`silent: true`) ONLY in `PolicyMode::FullAccess`;
///    otherwise `Ask` (`silent: false`), even if matched by allowlists or `AlwaysAllow`.
/// 4. Explicit allowlists (`allow_tools`, `allow_commands`, `allow_paths`) -> `Allow` (`silent: true`).
/// 5. Mode defaults (`FullAccess` / `AlwaysAllow` -> `Allow` silent; `AutoApproveReads` ->
///    `Allow` silent for `Read`/`Search`, `Ask` otherwise; `Ask` -> `Ask`).
pub fn evaluate_approval_policy(
    policy: &ApprovalPolicy,
    request: &ApprovalRequest,
) -> PolicyDecision {
    // 1. Explicit denylists always win over allowlists and policy modes.
    if let Some(pattern) = find_matching_tool(&policy.deny_tools, &request.tool_name) {
        return PolicyDecision {
            decision: DecisionKind::Deny,
            reason: format!("tool '{}' matched denylist pattern '{}'", request.tool_name, pattern),
            silent: false,
        };
    }

    if let Some(cmd) = request.command.as_deref() {
        if let Some(pattern) = find_matching_command(&policy.deny_commands, cmd) {
            return PolicyDecision {
                decision: DecisionKind::Deny,
                reason: format!("command matched denylist pattern '{}'", pattern),
                silent: false,
            };
        }
    }

    for path in &request.paths {
        if let Some(pattern) = find_matching_path(&policy.deny_paths, path) {
            return PolicyDecision {
                decision: DecisionKind::Deny,
                reason: format!("path '{}' matched denylist pattern '{}'", path, pattern),
                silent: false,
            };
        }
    }

    // 2. Deny-all mode blocks everything.
    if policy.mode == PolicyMode::DenyAll {
        return PolicyDecision {
            decision: DecisionKind::Deny,
            reason: "policy mode is deny-all".to_string(),
            silent: false,
        };
    }

    // Classify effective tool kind and check for destructive command patterns.
    let destructive_label = request
        .command
        .as_deref()
        .and_then(detect_destructive_pattern);
    let effective_kind = if destructive_label.is_some() {
        ToolKind::Destructive
    } else {
        request
            .kind
            .unwrap_or_else(|| classify_tool_kind(&request.tool_name, request.command.as_deref()))
    };

    // 3. Destructive operations require explicit approval unless in full-access mode.
    if effective_kind == ToolKind::Destructive {
        if policy.mode == PolicyMode::FullAccess {
            return PolicyDecision {
                decision: DecisionKind::Allow,
                reason: match destructive_label {
                    Some(label) => format!(
                        "auto-approved destructive operation ({}) under full-access policy",
                        label
                    ),
                    None => "auto-approved destructive operation under full-access policy"
                        .to_string(),
                },
                silent: true,
            };
        }
        return PolicyDecision {
            decision: DecisionKind::Ask,
            reason: match destructive_label {
                Some(label) => format!(
                    "destructive operation ({}) requires explicit approval",
                    label
                ),
                None => "destructive operation requires explicit approval".to_string(),
            },
            silent: false,
        };
    }

    // 4. Explicit allowlists (denylists were already checked in step 1).
    if let Some(pattern) = find_matching_tool(&policy.allow_tools, &request.tool_name) {
        return PolicyDecision {
            decision: DecisionKind::Allow,
            reason: format!("tool '{}' matched allowlist pattern '{}'", request.tool_name, pattern),
            silent: true,
        };
    }

    if let Some(cmd) = request.command.as_deref() {
        if let Some(pattern) = find_matching_command(&policy.allow_commands, cmd) {
            return PolicyDecision {
                decision: DecisionKind::Allow,
                reason: format!("command matched allowlist pattern '{}'", pattern),
                silent: true,
            };
        }
    }

    if !request.paths.is_empty()
        && !policy.allow_paths.is_empty()
        && request
            .paths
            .iter()
            .all(|p| find_matching_path(&policy.allow_paths, p).is_some())
    {
        return PolicyDecision {
            decision: DecisionKind::Allow,
            reason: "all target paths matched allowlist".to_string(),
            silent: true,
        };
    }

    // 5. Mode-based default evaluation.
    match policy.mode {
        PolicyMode::FullAccess => PolicyDecision {
            decision: DecisionKind::Allow,
            reason: "auto-approved under full-access policy".to_string(),
            silent: true,
        },
        PolicyMode::AlwaysAllow => PolicyDecision {
            decision: DecisionKind::Allow,
            reason: "auto-approved under always-allow policy".to_string(),
            silent: true,
        },
        PolicyMode::AutoApproveReads => match effective_kind {
            ToolKind::Read | ToolKind::Search => PolicyDecision {
                decision: DecisionKind::Allow,
                reason: format!(
                    "auto-approved {:?} operation under auto-approve-reads policy",
                    effective_kind
                ),
                silent: true,
            },
            _ => PolicyDecision {
                decision: DecisionKind::Ask,
                reason: format!(
                    "{:?} operation requires explicit approval under auto-approve-reads policy",
                    effective_kind
                ),
                silent: false,
            },
        },
        PolicyMode::Ask => PolicyDecision {
            decision: DecisionKind::Ask,
            reason: "policy mode is ask".to_string(),
            silent: false,
        },
        PolicyMode::DenyAll => PolicyDecision {
            decision: DecisionKind::Deny,
            reason: "policy mode is deny-all".to_string(),
            silent: false,
        },
    }
}

fn find_matching_tool<'a>(patterns: &'a [String], tool_name: &str) -> Option<&'a str> {
    let candidate = tool_name.trim().to_ascii_lowercase();
    for raw in patterns {
        let pat = raw.trim().to_ascii_lowercase();
        if !pat.is_empty() && wildcard_match(&pat, &candidate) {
            return Some(raw.as_str());
        }
    }
    None
}

fn find_matching_command<'a>(patterns: &'a [String], command: &str) -> Option<&'a str> {
    let candidate = collapse_whitespace(command).to_ascii_lowercase();
    for raw in patterns {
        let pat = collapse_whitespace(raw).to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if pat.contains('*') || pat.contains('?') {
            if wildcard_match(&pat, &candidate) {
                return Some(raw.as_str());
            }
        } else if candidate == pat
            || candidate
                .strip_prefix(&pat)
                .map(|rest| rest.starts_with(' '))
                .unwrap_or(false)
        {
            return Some(raw.as_str());
        }
    }
    None
}

fn find_matching_path<'a>(patterns: &'a [String], path: &str) -> Option<&'a str> {
    let candidate = normalize_path(path);
    for raw in patterns {
        let pat = normalize_path(raw);
        if pat.is_empty() {
            continue;
        }
        if pat.contains('*') || pat.contains('?') {
            if wildcard_match(&pat, &candidate) {
                return Some(raw.as_str());
            }
        } else {
            let trimmed = pat.trim_end_matches('/');
            if candidate == trimmed
                || candidate
                    .strip_prefix(trimmed)
                    .map(|rest| rest.starts_with('/'))
                    .unwrap_or(false)
            {
                return Some(raw.as_str());
            }
        }
    }
    None
}

fn normalize_path(path: &str) -> String {
    path.trim().replace('\\', "/").to_ascii_lowercase()
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_destructive_rm(normalized: &str) -> bool {
    // Split chained shell segments on &&, ||, ;, |
    for segment in split_shell_segments(normalized) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let Some(rm_idx) = tokens.iter().position(|&t| t == "rm" || t.ends_with("/rm")) else {
            continue;
        };
        let rest = &tokens[rm_idx + 1..];
        let mut recursive = false;
        let mut force = false;
        let mut targets: Vec<&str> = Vec::new();
        for &tok in rest {
            if tok == "--recursive" {
                recursive = true;
            } else if tok == "--force" {
                force = true;
            } else if tok.starts_with('-') && !tok.starts_with("--") && tok.len() > 1 {
                if tok.contains('r') {
                    recursive = true;
                }
                if tok.contains('f') {
                    force = true;
                }
            } else if tok != "--" {
                targets.push(tok);
            }
        }
        if recursive && force {
            for target in targets {
                let clean = target.trim_matches(|c| c == '"' || c == '\'');
                if clean == "/"
                    || clean == "/*"
                    || clean == "~"
                    || clean == "~/"
                    || clean == "."
                    || clean == "./"
                    || clean == "*"
                    || clean == "c:\\"
                    || clean == "c:/"
                {
                    return true;
                }
            }
        }
    }
    false
}

fn is_destructive_git_push(normalized: &str) -> bool {
    for segment in split_shell_segments(normalized) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        let Some(git_idx) = tokens.iter().position(|&t| t == "git") else {
            continue;
        };
        let rest = &tokens[git_idx + 1..];
        if rest.first() != Some(&"push") {
            continue;
        }
        if rest[1..]
            .iter()
            .any(|&t| t == "--force" || t == "-f" || t.starts_with("--force="))
        {
            return true;
        }
    }
    false
}

fn contains_token_sequence(normalized: &str, sequence: &[&str]) -> bool {
    if sequence.is_empty() {
        return false;
    }
    for segment in split_shell_segments(normalized) {
        let tokens: Vec<&str> = segment.split_whitespace().collect();
        if tokens.windows(sequence.len()).any(|w| w == sequence) {
            return true;
        }
    }
    false
}

fn has_short_flag(normalized: &str, flag: char) -> bool {
    normalized.split_whitespace().any(|tok| {
        tok.starts_with('-') && !tok.starts_with("--") && tok.len() > 1 && tok.contains(flag)
    })
}

fn split_shell_segments(input: &str) -> Vec<&str> {
    let mut segments = Vec::new();
    let mut start = 0usize;
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b';' || b == b'|' || (b == b'&' && i + 1 < bytes.len() && bytes[i + 1] == b'&') {
            segments.push(&input[start..i]);
            if (b == b'&' || b == b'|') && i + 1 < bytes.len() && bytes[i + 1] == b {
                i += 2;
            } else {
                i += 1;
            }
            start = i;
        } else {
            i += 1;
        }
    }
    if start <= input.len() {
        segments.push(&input[start..]);
    }
    segments
}

/// Iterative glob matcher supporting `*` (zero or more chars) and `?` (single char).
fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }

    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_tool_kinds_accurately() {
        assert_eq!(classify_tool_kind("read_file", None), ToolKind::Read);
        assert_eq!(classify_tool_kind("grep_search", None), ToolKind::Search);
        assert_eq!(classify_tool_kind("edit_file", None), ToolKind::Write);
        assert_eq!(classify_tool_kind("run_command", Some("cargo test")), ToolKind::Exec);
        assert_eq!(classify_tool_kind("web_fetch", None), ToolKind::Network);
        assert_eq!(
            classify_tool_kind("run_command", Some("rm -rf /")),
            ToolKind::Destructive
        );
        assert_eq!(
            classify_tool_kind("run_command", Some("git reset --hard HEAD~1")),
            ToolKind::Destructive
        );
        assert_eq!(
            classify_tool_kind("run_command", Some("git push --force origin main")),
            ToolKind::Destructive
        );
        assert_eq!(
            classify_tool_kind("sql_exec", Some("DROP TABLE users;")),
            ToolKind::Destructive
        );
    }

    #[test]
    fn auto_approve_reads_silently_approves_reads_and_asks_for_writes() {
        let policy = ApprovalPolicy::new(PolicyMode::AutoApproveReads);

        let read_req = ApprovalRequest::tool("read_file");
        let read_dec = evaluate_approval_policy(&policy, &read_req);
        assert_eq!(read_dec.decision, DecisionKind::Allow);
        assert!(read_dec.silent);

        let search_req = ApprovalRequest::tool("grep_search");
        let search_dec = evaluate_approval_policy(&policy, &search_req);
        assert_eq!(search_dec.decision, DecisionKind::Allow);
        assert!(search_dec.silent);

        let write_req = ApprovalRequest::tool("edit_file");
        let write_dec = evaluate_approval_policy(&policy, &write_req);
        assert_eq!(write_dec.decision, DecisionKind::Ask);
        assert!(!write_dec.silent);
    }

    #[test]
    fn denylist_always_wins_over_allowlist_and_full_access() {
        let policy = ApprovalPolicy {
            mode: PolicyMode::FullAccess,
            allow_commands: vec!["git push".to_string()],
            deny_commands: vec!["git push --force".to_string()],
            allow_paths: vec!["src/**".to_string()],
            deny_paths: vec!["src/secrets/**".to_string()],
            allow_tools: vec!["run_command".to_string()],
            deny_tools: vec!["forbidden_tool".to_string()],
        };

        let cmd_req = ApprovalRequest {
            tool_name: "run_command".to_string(),
            kind: Some(ToolKind::Exec),
            command: Some("git push --force origin main".to_string()),
            paths: vec![],
        };
        let dec = evaluate_approval_policy(&policy, &cmd_req);
        assert_eq!(dec.decision, DecisionKind::Deny);
        assert!(!dec.silent);

        let path_req = ApprovalRequest {
            tool_name: "edit_file".to_string(),
            kind: Some(ToolKind::Write),
            command: None,
            paths: vec!["src/secrets/token.key".to_string()],
        };
        let path_dec = evaluate_approval_policy(&policy, &path_req);
        assert_eq!(path_dec.decision, DecisionKind::Deny);
        assert!(!path_dec.silent);

        let tool_req = ApprovalRequest::tool("forbidden_tool");
        let tool_dec = evaluate_approval_policy(&policy, &tool_req);
        assert_eq!(tool_dec.decision, DecisionKind::Deny);
    }

    #[test]
    fn destructive_commands_require_approval_unless_full_access() {
        let destructive_req = ApprovalRequest {
            tool_name: "run_command".to_string(),
            kind: Some(ToolKind::Exec),
            command: Some("rm -rf /".to_string()),
            paths: vec![],
        };

        // Even under always-allow + explicit allowlist, destructive must ask.
        let always_allow = ApprovalPolicy {
            mode: PolicyMode::AlwaysAllow,
            allow_commands: vec!["rm".to_string()],
            ..ApprovalPolicy::default()
        };
        let dec = evaluate_approval_policy(&always_allow, &destructive_req);
        assert_eq!(dec.decision, DecisionKind::Ask);
        assert!(!dec.silent);

        // Under full-access (and not in denylist), destructive is silently allowed.
        let full_access = ApprovalPolicy::new(PolicyMode::FullAccess);
        let full_dec = evaluate_approval_policy(&full_access, &destructive_req);
        assert_eq!(full_dec.decision, DecisionKind::Allow);
        assert!(full_dec.silent);

        // Under full-access WITH denylist, denylist still wins.
        let full_with_deny = ApprovalPolicy {
            mode: PolicyMode::FullAccess,
            deny_commands: vec!["rm -rf /".to_string()],
            ..ApprovalPolicy::default()
        };
        let deny_dec = evaluate_approval_policy(&full_with_deny, &destructive_req);
        assert_eq!(deny_dec.decision, DecisionKind::Deny);
    }

    #[test]
    fn deny_all_blocks_everything_and_ask_respects_allowlists() {
        let deny_all = ApprovalPolicy {
            mode: PolicyMode::DenyAll,
            allow_tools: vec!["read_file".to_string()],
            ..ApprovalPolicy::default()
        };
        let req = ApprovalRequest::tool("read_file");
        assert_eq!(evaluate_approval_policy(&deny_all, &req).decision, DecisionKind::Deny);

        let ask_with_allow = ApprovalPolicy {
            mode: PolicyMode::Ask,
            allow_commands: vec!["cargo test".to_string()],
            allow_paths: vec!["docs/**".to_string()],
            ..ApprovalPolicy::default()
        };
        let allowed_cmd = ApprovalRequest {
            tool_name: "run_command".to_string(),
            kind: Some(ToolKind::Exec),
            command: Some("cargo test --workspace".to_string()),
            paths: vec![],
        };
        let cmd_dec = evaluate_approval_policy(&ask_with_allow, &allowed_cmd);
        assert_eq!(cmd_dec.decision, DecisionKind::Allow);
        assert!(cmd_dec.silent);

        let allowed_path = ApprovalRequest {
            tool_name: "edit_file".to_string(),
            kind: Some(ToolKind::Write),
            command: None,
            paths: vec!["docs/guide.md".to_string()],
        };
        let path_dec = evaluate_approval_policy(&ask_with_allow, &allowed_path);
        assert_eq!(path_dec.decision, DecisionKind::Allow);
        assert!(path_dec.silent);

        let unallowed = ApprovalRequest::tool("edit_file");
        let ask_dec = evaluate_approval_policy(&ask_with_allow, &unallowed);
        assert_eq!(ask_dec.decision, DecisionKind::Ask);
        assert!(!ask_dec.silent);
    }

    #[test]
    fn policy_mode_parsing_handles_variants() {
        assert_eq!(PolicyMode::parse("ask"), Some(PolicyMode::Ask));
        assert_eq!(
            PolicyMode::parse("auto-approve-reads"),
            Some(PolicyMode::AutoApproveReads)
        );
        assert_eq!(
            PolicyMode::parse("auto_approve_reads"),
            Some(PolicyMode::AutoApproveReads)
        );
        assert_eq!(PolicyMode::parse("always-allow"), Some(PolicyMode::AlwaysAllow));
        assert_eq!(PolicyMode::parse("full-access"), Some(PolicyMode::FullAccess));
        assert_eq!(PolicyMode::parse("deny-all"), Some(PolicyMode::DenyAll));
        assert_eq!(PolicyMode::parse("unknown-mode"), None);
    }
}
