//! Capability-based workspace sandbox policy evaluator (`oxed-security`).
//! Enforces filesystem read/write/exec allowlists & denylists (with path traversal
//! and null-byte rejection, denylist-always-wins precedence), network egress host/port
//! allowlists with SSRF/private/cloud-metadata blocking, and environment-variable
//! isolation against credential leakage.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// Filesystem access mode evaluated against a [`SandboxProfile`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FsAccessKind {
    Read,
    Write,
    Exec,
}

/// Deterministic decision returned by sandbox evaluators.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxDecision {
    pub allowed: bool,
    pub reason: String,
    pub matched_rule: Option<String>,
}

impl SandboxDecision {
    /// Constructs an allow decision.
    pub fn allow(reason: impl Into<String>, matched_rule: Option<String>) -> Self {
        Self {
            allowed: true,
            reason: reason.into(),
            matched_rule,
        }
    }

    /// Constructs a deny decision.
    pub fn deny(reason: impl Into<String>, matched_rule: Option<String>) -> Self {
        Self {
            allowed: false,
            reason: reason.into(),
            matched_rule,
        }
    }
}

/// Capability-based workspace sandbox profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxProfile {
    /// Optional workspace root used to resolve relative filesystem paths.
    pub workspace_root: Option<String>,
    /// Allowed filesystem path prefixes or glob patterns for read access.
    pub fs_read_allow: Vec<String>,
    /// Allowed filesystem path prefixes or glob patterns for write access.
    pub fs_write_allow: Vec<String>,
    /// Allowed filesystem path prefixes or glob patterns for exec access.
    pub fs_exec_allow: Vec<String>,
    /// Denied filesystem path prefixes or glob patterns (always takes precedence over allowlists).
    pub fs_deny: Vec<String>,
    /// Allowed network egress hosts (exact host, `*.domain.tld`, or `*`).
    pub net_allow_hosts: Vec<String>,
    /// Denied network egress hosts (always takes precedence over allowlists).
    pub net_deny_hosts: Vec<String>,
    /// Allowed network egress TCP/UDP ports. Empty fails closed.
    pub net_allow_ports: Vec<u16>,
    /// Blocks loopback, RFC1918 private, link-local, cloud metadata, and ULA/link-local IPv6 targets.
    pub block_private_net: bool,
    /// Allowed environment variable names or wildcard patterns (e.g. `PATH`, `CARGO_*`).
    pub env_allow: Vec<String>,
    /// Explicitly denied environment variable names or wildcard patterns (always takes precedence).
    pub env_deny: Vec<String>,
    /// Blocks built-in credential/secret env patterns unless explicitly permitted by a non-blanket `env_allow` entry.
    pub block_credential_env: bool,
}

impl Default for SandboxProfile {
    fn default() -> Self {
        Self {
            workspace_root: None,
            fs_read_allow: Vec::new(),
            fs_write_allow: Vec::new(),
            fs_exec_allow: Vec::new(),
            fs_deny: Vec::new(),
            net_allow_hosts: Vec::new(),
            net_deny_hosts: Vec::new(),
            net_allow_ports: vec![443],
            block_private_net: true,
            env_allow: Vec::new(),
            env_deny: Vec::new(),
            block_credential_env: true,
        }
    }
}

impl SandboxProfile {
    /// Builds a strict workspace profile permitting read/write inside `root` while denying sensitive dotfiles.
    pub fn strict_workspace(root: impl Into<String>) -> Self {
        let root_str = root.into();
        let trimmed = root_str.trim_end_matches(['/', '\\']);
        Self {
            workspace_root: Some(trimmed.to_string()),
            fs_read_allow: vec![trimmed.to_string()],
            fs_write_allow: vec![trimmed.to_string()],
            fs_exec_allow: Vec::new(),
            fs_deny: vec![
                format!("{trimmed}/.git"),
                format!("{trimmed}/.env"),
                format!("{trimmed}/.env.*"),
                "*.pem".to_string(),
                "*.key".to_string(),
            ],
            net_allow_hosts: Vec::new(),
            net_deny_hosts: Vec::new(),
            net_allow_ports: vec![443],
            block_private_net: true,
            env_allow: vec![
                "PATH".to_string(),
                "HOME".to_string(),
                "USER".to_string(),
                "LANG".to_string(),
                "TERM".to_string(),
            ],
            env_deny: Vec::new(),
            block_credential_env: true,
        }
    }
}

const RESERVED_WIN_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

const BUILTIN_CREDENTIAL_ENV_PATTERNS: &[&str] = &[
    "*_SECRET",
    "*_SECRET_*",
    "SECRET",
    "SECRET_*",
    "*_TOKEN",
    "*_TOKEN_*",
    "TOKEN",
    "*_PASSWORD",
    "*_PASSWD",
    "*_PWD",
    "PASSWORD",
    "*_API_KEY",
    "*_APIKEY",
    "API_KEY",
    "APIKEY",
    "*_PRIVATE_KEY",
    "*_ACCESS_KEY",
    "*_CREDENTIAL",
    "*_CREDENTIALS",
    "*_AUTH",
    "AWS_*",
    "AZURE_*",
    "GCP_*",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "GITLAB_TOKEN",
    "NPM_TOKEN",
    "PYPI_TOKEN",
    "DOCKER_PASSWORD",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "STRIPE_*",
    "DATABASE_URL",
    "REDIS_URL",
    "SSH_PRIVATE_KEY",
];

const BLOCKED_METADATA_HOSTS: &[&str] = &[
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata.google.internal",
    "metadata.goog",
    "metadata",
    "instance-data",
];

/// Evaluates whether `raw_path` is permitted for `kind` under `profile`.
///
/// Enforces:
/// 1. Null-byte, control-character, UNC/device-path, and Windows reserved-name rejection.
/// 2. Lexical path normalization with traversal-escape rejection.
/// 3. Denylist-always-wins precedence (`profile.fs_deny`).
/// 4. Kind-specific allowlist (`fs_read_allow`, `fs_write_allow`, `fs_exec_allow`).
pub fn evaluate_fs_access(
    profile: &SandboxProfile,
    kind: FsAccessKind,
    raw_path: &str,
) -> SandboxDecision {
    if raw_path.is_empty() {
        return SandboxDecision::deny("empty_path", None);
    }
    if raw_path.contains('\0') {
        return SandboxDecision::deny("null_byte_in_path", None);
    }
    if raw_path.chars().any(|c| c.is_control()) {
        return SandboxDecision::deny("control_char_in_path", None);
    }
    if raw_path.starts_with("\\\\") || raw_path.starts_with("//") {
        return SandboxDecision::deny("unc_or_device_path_forbidden", None);
    }

    let normalized = match normalize_fs_path(raw_path, profile.workspace_root.as_deref()) {
        Ok(p) => p,
        Err(reason) => return SandboxDecision::deny(reason, None),
    };

    // Check Windows reserved device names on every path segment.
    for seg in normalized.split('/') {
        if seg.is_empty() || is_win_drive_prefix(seg) {
            continue;
        }
        let stem = seg.split('.').next().unwrap_or(seg).to_ascii_uppercase();
        if RESERVED_WIN_NAMES.contains(&stem.as_str()) {
            return SandboxDecision::deny("reserved_device_name", None);
        }
    }

    // Denylist ALWAYS wins over allowlists.
    for rule in &profile.fs_deny {
        if matches_fs_rule(&normalized, rule, profile.workspace_root.as_deref()) {
            return SandboxDecision::deny("denied_by_fs_denylist", Some(rule.clone()));
        }
    }

    // If workspace_root is set and raw_path contained `..` segments that escaped workspace_root,
    // explicitly flag as traversal escape.
    if has_parent_dir_segment(raw_path) {
        if let Some(root) = profile.workspace_root.as_deref() {
            if let Ok(norm_root) = normalize_fs_path(root, None) {
                if !path_starts_with_dir(&normalized, &norm_root) {
                    return SandboxDecision::deny("path_traversal_escape", None);
                }
            }
        }
    }

    let allow_list = match kind {
        FsAccessKind::Read => &profile.fs_read_allow,
        FsAccessKind::Write => &profile.fs_write_allow,
        FsAccessKind::Exec => &profile.fs_exec_allow,
    };

    if allow_list.is_empty() {
        return SandboxDecision::deny("fs_allowlist_empty", None);
    }

    for rule in allow_list {
        if matches_fs_rule(&normalized, rule, profile.workspace_root.as_deref()) {
            return SandboxDecision::allow("allowed_by_fs_allowlist", Some(rule.clone()));
        }
    }

    SandboxDecision::deny("path_not_in_fs_allowlist", None)
}

/// Evaluates whether network egress to `(host, port)` is permitted under `profile`.
///
/// Enforces:
/// 1. Host/port sanity checks (non-empty, non-zero port, no control/URL injection chars).
/// 2. SSRF & private/loopback/link-local/cloud-metadata blocking (when `block_private_net` is true).
/// 3. Host denylist-always-wins precedence (`profile.net_deny_hosts`).
/// 4. Port allowlist (`profile.net_allow_ports`).
/// 5. Host allowlist (`profile.net_allow_hosts`).
pub fn evaluate_net_access(
    profile: &SandboxProfile,
    host: &str,
    port: u16,
) -> SandboxDecision {
    if port == 0 {
        return SandboxDecision::deny("invalid_port_zero", None);
    }
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return SandboxDecision::deny("empty_host", None);
    }
    if trimmed.contains('\0')
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '/' | '?' | '#' | '@'))
    {
        return SandboxDecision::deny("malformed_host", None);
    }

    let canonical = canonicalize_host(trimmed);
    if canonical.is_empty() {
        return SandboxDecision::deny("empty_host", None);
    }

    // SSRF & private network blocking (default enabled).
    if profile.block_private_net {
        if let Some(ssrf_reason) = detect_ssrf_target(&canonical) {
            return SandboxDecision::deny(ssrf_reason, Some("block_private_net".to_string()));
        }
    }

    // Denylist ALWAYS wins over allowlist.
    for rule in &profile.net_deny_hosts {
        if matches_host_rule(&canonical, rule) {
            return SandboxDecision::deny("denied_by_net_denylist", Some(rule.clone()));
        }
    }

    // Port allowlist check.
    if profile.net_allow_ports.is_empty() {
        return SandboxDecision::deny("net_port_allowlist_empty", None);
    }
    if !profile.net_allow_ports.contains(&port) {
        return SandboxDecision::deny("port_not_in_allowlist", None);
    }

    // Host allowlist check.
    if profile.net_allow_hosts.is_empty() {
        return SandboxDecision::deny("net_host_allowlist_empty", None);
    }
    for rule in &profile.net_allow_hosts {
        if matches_host_rule(&canonical, rule) {
            return SandboxDecision::allow("allowed_by_net_allowlist", Some(rule.clone()));
        }
    }

    SandboxDecision::deny("host_not_in_net_allowlist", None)
}

/// Evaluates whether an environment variable `var_name` may be exposed under `profile`.
///
/// Precedence:
/// 1. Reject empty or malformed variable names (null bytes, `=`, whitespace, control chars).
/// 2. Explicit `profile.env_deny` ALWAYS wins.
/// 3. Non-blanket explicit `profile.env_allow` entry (anything other than `*`) permits the variable,
///    even if it matches the built-in credential denylist.
/// 4. Built-in credential/secret patterns (`*_SECRET`, `*_TOKEN`, `*_PASSWORD`, `*_API_KEY`, `AWS_*`,
///    `GITHUB_TOKEN`, etc.) are denied when `profile.block_credential_env` is true.
/// 5. Blanket `*` in `profile.env_allow` permits non-credential variables; otherwise fail-closed.
pub fn evaluate_env_access(profile: &SandboxProfile, var_name: &str) -> SandboxDecision {
    if var_name.is_empty() {
        return SandboxDecision::deny("empty_env_name", None);
    }
    if var_name.contains('\0')
        || var_name.contains('=')
        || var_name
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return SandboxDecision::deny("malformed_env_name", None);
    }

    let upper = var_name.to_ascii_uppercase();

    // Explicit denylist ALWAYS wins.
    for rule in &profile.env_deny {
        if wildcard_match_ci(&upper, &rule.to_ascii_uppercase()) {
            return SandboxDecision::deny("denied_by_env_denylist", Some(rule.clone()));
        }
    }

    // Check explicit non-blanket allowlist entries first so specific credentials can be opt-in permitted.
    let mut has_blanket_allow = false;
    for rule in &profile.env_allow {
        if rule.trim() == "*" {
            has_blanket_allow = true;
            continue;
        }
        if wildcard_match_ci(&upper, &rule.to_ascii_uppercase()) {
            return SandboxDecision::allow("allowed_by_env_allowlist", Some(rule.clone()));
        }
    }

    // Built-in credential leakage protection.
    if profile.block_credential_env {
        for &pattern in BUILTIN_CREDENTIAL_ENV_PATTERNS {
            if wildcard_match_ci(&upper, pattern) {
                return SandboxDecision::deny(
                    "credential_env_blocked",
                    Some(pattern.to_string()),
                );
            }
        }
    }

    if has_blanket_allow {
        return SandboxDecision::allow("allowed_by_env_allowlist", Some("*".to_string()));
    }

    if profile.env_allow.is_empty() {
        return SandboxDecision::deny("env_allowlist_empty", None);
    }

    SandboxDecision::deny("env_not_in_allowlist", None)
}

// ---------------------------------------------------------------------------
// Internal helpers: Filesystem normalization & matching
// ---------------------------------------------------------------------------

fn is_win_drive_prefix(seg: &str) -> bool {
    let bytes = seg.as_bytes();
    bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn is_absolute_path(path: &str) -> bool {
    let slash = path.replace('\\', "/");
    if slash.starts_with('/') {
        return true;
    }
    let bytes = slash.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn has_parent_dir_segment(raw: &str) -> bool {
    raw.replace('\\', "/").split('/').any(|s| s == "..")
}

fn normalize_fs_path(raw: &str, workspace_root: Option<&str>) -> Result<String, &'static str> {
    let combined = if is_absolute_path(raw) {
        raw.replace('\\', "/")
    } else if let Some(root) = workspace_root {
        let r = root.replace('\\', "/");
        format!("{}/{}", r.trim_end_matches('/'), raw.replace('\\', "/"))
    } else {
        raw.replace('\\', "/")
    };

    let mut segments = combined.split('/').peekable();
    let mut prefix = String::new();
    let mut is_abs = false;

    if combined.starts_with('/') {
        is_abs = true;
    } else if let Some(&first) = segments.peek() {
        if is_win_drive_prefix(first) {
            prefix = first.to_ascii_lowercase();
            is_abs = true;
            segments.next();
        }
    }

    let mut stack: Vec<&str> = Vec::new();
    for seg in segments {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if stack.pop().is_none() {
                return Err("path_traversal_escape");
            }
            continue;
        }
        stack.push(seg);
    }

    if !prefix.is_empty() {
        if stack.is_empty() {
            Ok(format!("{prefix}/"))
        } else {
            Ok(format!("{prefix}/{}", stack.join("/")))
        }
    } else if is_abs {
        if stack.is_empty() {
            Ok("/".to_string())
        } else {
            Ok(format!("/{}", stack.join("/")))
        }
    } else {
        Ok(stack.join("/"))
    }
}

fn path_starts_with_dir(path: &str, dir: &str) -> bool {
    let p = path.trim_end_matches('/');
    let d = dir.trim_end_matches('/');
    if d.is_empty() {
        return path.starts_with('/');
    }
    p == d || (p.len() > d.len() && p.starts_with(d) && p.as_bytes()[d.len()] == b'/')
}

fn matches_fs_rule(norm_path: &str, rule: &str, workspace_root: Option<&str>) -> bool {
    let rule_slash = rule.replace('\\', "/");
    if rule_slash.is_empty() {
        return false;
    }

    // Basename glob rule (e.g. "*.pem", ".env.*") when rule has no directory separator.
    if !rule_slash.contains('/') && rule_slash.contains('*') {
        let file_name = norm_path.rsplit('/').next().unwrap_or(norm_path);
        return wildcard_match_ci(file_name, &rule_slash);
    }

    let norm_rule = match normalize_fs_path(&rule_slash, workspace_root) {
        Ok(r) => r,
        Err(_) => return false,
    };

    if norm_rule.contains('*') || norm_rule.contains('?') {
        return path_glob_match(norm_path, &norm_rule);
    }

    path_starts_with_dir(norm_path, &norm_rule)
}

/// Glob matcher where `**` matches across `/` boundaries, `*` matches within a single segment,
/// and `?` matches one non-`/` character.
fn path_glob_match(text: &str, pattern: &str) -> bool {
    let t: Vec<char> = text.chars().collect();
    let p: Vec<char> = pattern.chars().collect();
    path_glob_dp(&t, &p)
}

fn path_glob_dp(t: &[char], p: &[char]) -> bool {
    let n = t.len();
    let m = p.len();
    let mut dp = vec![vec![false; m + 1]; n + 1];
    dp[0][0] = true;

    for j in 1..=m {
        if p[j - 1] == '*' {
            dp[0][j] = dp[0][j - 1];
        }
    }

    for i in 1..=n {
        for j in 1..=m {
            if p[j - 1] == '*' {
                let is_double = (j >= 2 && p[j - 2] == '*') || (j < m && p[j] == '*');
                if is_double || t[i - 1] != '/' {
                    dp[i][j] = dp[i][j - 1] || dp[i - 1][j];
                } else {
                    dp[i][j] = dp[i][j - 1];
                }
            } else if p[j - 1] == '?' {
                dp[i][j] = t[i - 1] != '/' && dp[i - 1][j - 1];
            } else {
                dp[i][j] = t[i - 1] == p[j - 1] && dp[i - 1][j - 1];
            }
        }
    }

    dp[n][m]
}

// ---------------------------------------------------------------------------
// Internal helpers: Network host canonicalization & SSRF detection
// ---------------------------------------------------------------------------

fn canonicalize_host(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    if s.starts_with('[') && s.ends_with(']') && s.len() >= 2 {
        s = s[1..s.len() - 1].to_string();
    }
    // Strip IPv6 zone identifier (e.g. `fe80::1%eth0` -> `fe80::1`).
    if let Some(idx) = s.find('%') {
        s.truncate(idx);
    }
    // Strip trailing FQDN dot on hostnames.
    while s.ends_with('.') {
        s.pop();
    }
    s
}

fn detect_ssrf_target(host: &str) -> Option<&'static str> {
    if BLOCKED_METADATA_HOSTS.contains(&host) || host.ends_with(".localhost") {
        return Some("ssrf_loopback_or_metadata_host");
    }

    // Standard IPv4 / IPv6 parsing.
    if let Ok(ip) = host.parse::<IpAddr>() {
        return classify_ssrf_ip(ip);
    }

    // Catch obfuscated IPv4 encodings: single decimal/hex integer (e.g. `2130706433`, `0x7f000001`)
    // or octal/hex dotted quads (e.g. `0177.0.0.1`).
    if let Some(v4) = parse_obfuscated_ipv4(host) {
        return classify_ssrf_ip(IpAddr::V4(v4));
    }

    None
}

fn classify_ssrf_ip(ip: IpAddr) -> Option<&'static str> {
    match ip {
        IpAddr::V4(v4) => classify_ssrf_ipv4(v4),
        IpAddr::V6(v6) => classify_ssrf_ipv6(v6),
    }
}

fn classify_ssrf_ipv4(v4: Ipv4Addr) -> Option<&'static str> {
    let o = v4.octets();
    if o[0] == 0 {
        return Some("ssrf_unspecified_ipv4");
    }
    if v4.is_loopback() {
        return Some("ssrf_loopback_ipv4");
    }
    if v4.is_link_local() {
        // Includes cloud metadata 169.254.169.254.
        if o == [169, 254, 169, 254] {
            return Some("ssrf_cloud_metadata_ipv4");
        }
        return Some("ssrf_link_local_ipv4");
    }
    if v4.is_private() {
        return Some("ssrf_private_rfc1918_ipv4");
    }
    // Carrier-grade NAT 100.64.0.0/10 (RFC 6598).
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return Some("ssrf_cgnat_ipv4");
    }
    if v4.is_broadcast() || v4.is_multicast() || o[0] >= 240 {
        return Some("ssrf_reserved_ipv4");
    }
    None
}

fn classify_ssrf_ipv6(v6: Ipv6Addr) -> Option<&'static str> {
    if v6.is_unspecified() {
        return Some("ssrf_unspecified_ipv6");
    }
    if v6.is_loopback() {
        return Some("ssrf_loopback_ipv6");
    }
    let segs = v6.segments();
    // IPv4-mapped IPv6 (`::ffff:a.b.c.d`).
    if segs[0..5] == [0, 0, 0, 0, 0] && segs[5] == 0xffff {
        let mapped = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return classify_ssrf_ipv4(mapped);
    }
    // Unique local address fc00::/7 (includes fd00::/8).
    if (segs[0] & 0xfe00) == 0xfc00 {
        return Some("ssrf_unique_local_ipv6");
    }
    // Link-local fe80::/10.
    if (segs[0] & 0xffc0) == 0xfe80 {
        return Some("ssrf_link_local_ipv6");
    }
    if v6.is_multicast() {
        return Some("ssrf_multicast_ipv6");
    }
    None
}

fn parse_obfuscated_ipv4(host: &str) -> Option<Ipv4Addr> {
    // Single integer IPv4 (decimal or 0x hex).
    if !host.contains('.') {
        let num = if let Some(hex) = host.strip_prefix("0x") {
            u32::from_str_radix(hex, 16).ok()?
        } else if host.chars().all(|c| c.is_ascii_digit()) {
            host.parse::<u32>().ok()?
        } else {
            return None;
        };
        return Some(Ipv4Addr::from(num));
    }

    // Dotted quad with octal or hex octets (e.g. `0177.0.0.1` or `0x7f.0.0.1`).
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut octets = [0u8; 4];
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            return None;
        }
        let val = if let Some(hex) = part.strip_prefix("0x") {
            u32::from_str_radix(hex, 16).ok()?
        } else if part.len() > 1 && part.starts_with('0') && part.chars().all(|c| ('0'..='7').contains(&c)) {
            u32::from_str_radix(part, 8).ok()?
        } else if part.chars().all(|c| c.is_ascii_digit()) {
            part.parse::<u32>().ok()?
        } else {
            return None;
        };
        if val > 255 {
            return None;
        }
        octets[idx] = val as u8;
    }
    Some(Ipv4Addr::from(octets))
}

fn matches_host_rule(canonical_host: &str, rule: &str) -> bool {
    let r = canonicalize_host(rule);
    if r.is_empty() {
        return false;
    }
    if r == "*" {
        return true;
    }
    if let Some(suffix) = r.strip_prefix("*.") {
        return canonical_host.len() > suffix.len()
            && canonical_host.ends_with(suffix)
            && canonical_host.as_bytes()[canonical_host.len() - suffix.len() - 1] == b'.';
    }
    canonical_host == r
}

// ---------------------------------------------------------------------------
// Internal helpers: Wildcard matcher (`*` and `?`)
// ---------------------------------------------------------------------------

fn wildcard_match_ci(text: &str, pattern: &str) -> bool {
    let t: Vec<char> = text.to_ascii_uppercase().chars().collect();
    let p: Vec<char> = pattern.to_ascii_uppercase().chars().collect();
    let n = t.len();
    let m = p.len();
    let mut dp = vec![vec![false; m + 1]; n + 1];
    dp[0][0] = true;

    for j in 1..=m {
        if p[j - 1] == '*' {
            dp[0][j] = dp[0][j - 1];
        }
    }

    for i in 1..=n {
        for j in 1..=m {
            if p[j - 1] == '*' {
                dp[i][j] = dp[i][j - 1] || dp[i - 1][j];
            } else if p[j - 1] == '?' || p[j - 1] == t[i - 1] {
                dp[i][j] = dp[i - 1][j - 1];
            }
        }
    }

    dp[n][m]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fs_allows_within_workspace_and_enforces_kind_separation() {
        let mut profile = SandboxProfile::strict_workspace("/workspace");
        profile.fs_exec_allow = vec!["/workspace/bin".to_string()];

        let read = evaluate_fs_access(&profile, FsAccessKind::Read, "/workspace/src/main.rs");
        assert!(read.allowed, "expected read allow: {read:?}");

        let write = evaluate_fs_access(&profile, FsAccessKind::Write, "src/lib.rs");
        assert!(write.allowed, "expected relative write allow: {write:?}");

        let exec_denied = evaluate_fs_access(&profile, FsAccessKind::Exec, "/workspace/src/main.rs");
        assert!(!exec_denied.allowed);
        assert_eq!(exec_denied.reason, "path_not_in_fs_allowlist");

        let exec_ok = evaluate_fs_access(&profile, FsAccessKind::Exec, "/workspace/bin/tool");
        assert!(exec_ok.allowed);
    }

    #[test]
    fn fs_denylist_always_wins_over_allowlist() {
        let mut profile = SandboxProfile::strict_workspace("/workspace");
        // Explicitly put `.env` and `.git` inside allowlist too; denylist must still win.
        profile.fs_read_allow.push("/workspace/.env".to_string());
        profile.fs_write_allow.push("/workspace/.git/config".to_string());

        let env_res = evaluate_fs_access(&profile, FsAccessKind::Read, "/workspace/.env");
        assert!(!env_res.allowed);
        assert_eq!(env_res.reason, "denied_by_fs_denylist");

        let git_res = evaluate_fs_access(&profile, FsAccessKind::Write, "/workspace/.git/config");
        assert!(!git_res.allowed);
        assert_eq!(git_res.reason, "denied_by_fs_denylist");

        let pem_res = evaluate_fs_access(&profile, FsAccessKind::Read, "/workspace/certs/prod.pem");
        assert!(!pem_res.allowed);
        assert_eq!(pem_res.reason, "denied_by_fs_denylist");

        // Ensure directory prefix matching does not false-positive on sibling prefix `.github`.
        let github_res = evaluate_fs_access(&profile, FsAccessKind::Read, "/workspace/.github/ci.yml");
        assert!(github_res.allowed);
    }

    #[test]
    fn fs_rejects_traversal_null_bytes_unc_and_reserved_names() {
        let profile = SandboxProfile::strict_workspace("/workspace");

        let trav = evaluate_fs_access(&profile, FsAccessKind::Read, "/workspace/src/../../etc/passwd");
        assert!(!trav.allowed);
        assert_eq!(trav.reason, "path_traversal_escape");

        let rel_trav = evaluate_fs_access(&profile, FsAccessKind::Read, "../../etc/shadow");
        assert!(!rel_trav.allowed);
        assert_eq!(rel_trav.reason, "path_traversal_escape");

        let null_byte = evaluate_fs_access(&profile, FsAccessKind::Read, "/workspace/ok.txt\0.png");
        assert!(!null_byte.allowed);
        assert_eq!(null_byte.reason, "null_byte_in_path");

        let unc = evaluate_fs_access(&profile, FsAccessKind::Read, "\\\\evil-server\\share\\file");
        assert!(!unc.allowed);
        assert_eq!(unc.reason, "unc_or_device_path_forbidden");

        let win_dev = evaluate_fs_access(&profile, FsAccessKind::Write, "/workspace/CON.txt");
        assert!(!win_dev.allowed);
        assert_eq!(win_dev.reason, "reserved_device_name");
    }

    #[test]
    fn net_blocks_ipv4_ipv6_ssrf_and_cloud_metadata_by_default() {
        let mut profile = SandboxProfile::default();
        profile.net_allow_hosts = vec!["*".to_string()];
        profile.net_allow_ports = vec![80, 443, 8080];

        let blocked_targets = [
            "127.0.0.1",
            "127.42.0.1",
            "localhost",
            "api.localhost",
            "0.0.0.0",
            "10.0.0.1",
            "172.16.0.5",
            "172.31.255.254",
            "192.168.1.100",
            "169.254.169.254",
            "169.254.1.2",
            "metadata.google.internal",
            "::1",
            "[::1]",
            "::",
            "fd00::1",
            "fc12::34",
            "fe80::1",
            "fe80::1%eth0",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:10.0.0.5",
            "2130706433",    // decimal 127.0.0.1
            "0x7f000001",    // hex 127.0.0.1
            "0177.0.0.1",    // octal 127.0.0.1
            "100.64.0.1",    // CGNAT
        ];

        for target in blocked_targets {
            let res = evaluate_net_access(&profile, target, 443);
            assert!(
                !res.allowed,
                "expected SSRF target `{target}` to be blocked, got {res:?}"
            );
            assert_eq!(res.matched_rule.as_deref(), Some("block_private_net"));
        }

        // Public host should succeed.
        let ok = evaluate_net_access(&profile, "api.github.com", 443);
        assert!(ok.allowed, "expected public host allowed: {ok:?}");
    }

    #[test]
    fn net_enforces_host_wildcard_denylist_precedence_and_ports() {
        let mut profile = SandboxProfile::default();
        profile.net_allow_hosts = vec!["*.example.com".to_string(), "crates.io".to_string()];
        profile.net_deny_hosts = vec!["internal.example.com".to_string()];
        profile.net_allow_ports = vec![443];

        assert!(evaluate_net_access(&profile, "api.example.com", 443).allowed);
        assert!(evaluate_net_access(&profile, "crates.io", 443).allowed);

        // Bare apex should not match `*.example.com`.
        assert!(!evaluate_net_access(&profile, "example.com", 443).allowed);

        // Denylist beats wildcard allowlist.
        let denied = evaluate_net_access(&profile, "internal.example.com", 443);
        assert!(!denied.allowed);
        assert_eq!(denied.reason, "denied_by_net_denylist");

        // Disallowed port rejected.
        let bad_port = evaluate_net_access(&profile, "api.example.com", 80);
        assert!(!bad_port.allowed);
        assert_eq!(bad_port.reason, "port_not_in_allowlist");

        // Unlisted host rejected.
        let unlisted = evaluate_net_access(&profile, "evil.org", 443);
        assert!(!unlisted.allowed);
        assert_eq!(unlisted.reason, "host_not_in_net_allowlist");
    }

    #[test]
    fn env_blocks_credentials_unless_explicitly_permitted_and_denylist_wins() {
        let mut profile = SandboxProfile::default();
        profile.env_allow = vec!["*".to_string(), "AWS_REGION".to_string()];
        profile.env_deny = vec!["CUSTOM_FORBIDDEN".to_string(), "AWS_REGION".to_string()];

        // Non-credential var allowed by `*`.
        assert!(evaluate_env_access(&profile, "PATH").allowed);
        assert!(evaluate_env_access(&profile, "RUST_LOG").allowed);

        // Built-in credential vars blocked even under blanket `*`.
        for cred in [
            "GITHUB_TOKEN",
            "AWS_SECRET_ACCESS_KEY",
            "STRIPE_API_KEY",
            "DB_PASSWORD",
            "APP_SECRET",
            "OPENAI_API_KEY",
            "DATABASE_URL",
        ] {
            let res = evaluate_env_access(&profile, cred);
            assert!(!res.allowed, "expected credential `{cred}` blocked");
            assert_eq!(res.reason, "credential_env_blocked");
        }

        // Explicit denylist wins over explicit allowlist.
        let denied = evaluate_env_access(&profile, "AWS_REGION");
        assert!(!denied.allowed);
        assert_eq!(denied.reason, "denied_by_env_denylist");

        // Explicitly permitting a specific credential overrides built-in credential block.
        profile.env_allow.push("GITHUB_TOKEN".to_string());
        let permitted = evaluate_env_access(&profile, "GITHUB_TOKEN");
        assert!(permitted.allowed);
        assert_eq!(permitted.matched_rule.as_deref(), Some("GITHUB_TOKEN"));
    }
}
