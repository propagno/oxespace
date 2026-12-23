//! Cross-platform shell environment merger, expander, and sanitizer (`oxed-runtime`).
//!
//! Features:
//! - Windows case-insensitive key merging (`PATH` / `Path`) vs POSIX case-sensitive merging
//! - `PATH` deduplication preserving the first occurrence verbatim
//! - `${VAR}`, `$VAR`, and `%VAR%` recursive expansion with cycle detection
//! - Sensitive environment variable stripping for untrusted child processes

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

const MAX_EXPANSION_DEPTH: usize = 32;

const DEFAULT_SENSITIVE_PATTERNS: &[&str] = &[
    "SECRET",
    "TOKEN",
    "PASSWORD",
    "PASSWD",
    "API_KEY",
    "APIKEY",
    "PRIVATE_KEY",
    "ACCESS_KEY",
    "AUTH",
    "CREDENTIAL",
    "DATABASE_URL",
    "DSN",
    "COOKIE",
    "SESSION_KEY",
    "BEARER",
    "SIGNING_KEY",
    "ENCRYPTION_KEY",
    "SSH_KEY",
];

/// Target operating system semantics for environment key lookup and `PATH` handling.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EnvPlatform {
    Windows,
    Posix,
}

impl EnvPlatform {
    /// Returns the platform matching the current compilation target.
    pub const fn current() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else {
            Self::Posix
        }
    }

    /// Returns the `PATH` list separator (`;` on Windows, `:` on POSIX).
    pub const fn path_separator(self) -> char {
        match self {
            Self::Windows => ';',
            Self::Posix => ':',
        }
    }

    /// Returns `true` if environment variable names are matched case-insensitively.
    pub const fn is_case_insensitive(self) -> bool {
        matches!(self, Self::Windows)
    }
}

/// Configuration for [`resolve_shell_env`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvMergeOptions {
    pub platform: EnvPlatform,
    pub deduplicate_path: bool,
    pub expand_vars: bool,
    pub strip_sensitive: bool,
    pub extra_sensitive_patterns: Vec<String>,
    pub allowlist_sensitive: Vec<String>,
}

impl Default for EnvMergeOptions {
    fn default() -> Self {
        Self {
            platform: EnvPlatform::current(),
            deduplicate_path: true,
            expand_vars: true,
            strip_sensitive: false,
            extra_sensitive_patterns: Vec::new(),
            allowlist_sensitive: Vec::new(),
        }
    }
}

/// Result of resolving and sanitizing a shell environment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedEnv {
    pub vars: BTreeMap<String, String>,
    pub stripped_keys: Vec<String>,
    pub expansion_cycles: Vec<String>,
    pub path_duplicates_removed: usize,
}

impl ResolvedEnv {
    /// Looks up `key` using the case-sensitivity rules of `platform`.
    pub fn get(&self, key: &str, platform: EnvPlatform) -> Option<&str> {
        if !platform.is_case_insensitive() {
            return self.vars.get(key).map(String::as_str);
        }
        if let Some(exact) = self.vars.get(key) {
            return Some(exact.as_str());
        }
        self.vars
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }
}

/// Result of expanding variable references within a single string.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExpandResult {
    pub value: String,
    pub cycles: Vec<String>,
}

/// Deduplicates entries in a `PATH`-formatted string while preserving the first occurrence
/// of each path verbatim.
///
/// On Windows, entries are compared case-insensitively with `/` and `\` normalized and
/// trailing separators stripped (except drive/UNC roots). On POSIX, entries are compared
/// case-sensitively with trailing `/` stripped (except `/`).
pub fn deduplicate_path(path_value: &str, platform: EnvPlatform) -> String {
    deduplicate_path_with_count(path_value, platform).0
}

fn deduplicate_path_with_count(path_value: &str, platform: EnvPlatform) -> (String, usize) {
    let sep = platform.path_separator();
    let mut seen = HashSet::new();
    let mut kept = Vec::new();
    let mut duplicates_removed = 0usize;

    for raw_entry in path_value.split(sep) {
        if raw_entry.is_empty() {
            continue;
        }
        let normalized = normalize_path_entry(raw_entry, platform);
        if seen.insert(normalized) {
            kept.push(raw_entry);
        } else {
            duplicates_removed += 1;
        }
    }

    (kept.join(&sep.to_string()), duplicates_removed)
}

fn normalize_path_entry(entry: &str, platform: EnvPlatform) -> String {
    match platform {
        EnvPlatform::Windows => {
            let mut normalized = entry.replace('/', "\\").to_ascii_lowercase();
            while normalized.len() > 1 && normalized.ends_with('\\') {
                // Keep drive root like "c:\"
                if normalized.len() == 3 && normalized.as_bytes()[1] == b':' {
                    break;
                }
                normalized.pop();
            }
            normalized
        }
        EnvPlatform::Posix => {
            let mut normalized = entry.to_string();
            while normalized.len() > 1 && normalized.ends_with('/') {
                normalized.pop();
            }
            normalized
        }
    }
}

/// Expands `${VAR}`, `$VAR`, and `%VAR%` references in `input` using `env` and `platform`
/// lookup semantics, safely breaking and reporting any reference cycles.
///
/// Unresolved variable references and cycle-breaking references are preserved verbatim.
pub fn expand_env_vars(
    input: &str,
    env: &BTreeMap<String, String>,
    platform: EnvPlatform,
) -> ExpandResult {
    let lookup = build_lookup(env, platform);
    let mut visiting = Vec::new();
    let mut cycles = BTreeSet::new();
    let value = expand_inner(input, &lookup, platform, &mut visiting, &mut cycles, 0);
    ExpandResult {
        value,
        cycles: cycles.into_iter().collect(),
    }
}

/// Merges `base` and `overrides` into a deterministic [`ResolvedEnv`], optionally
/// expanding variable references, deduplicating `PATH`, and stripping sensitive variables.
pub fn resolve_shell_env(
    base: &BTreeMap<String, String>,
    overrides: &BTreeMap<String, String>,
    options: &EnvMergeOptions,
) -> ResolvedEnv {
    let platform = options.platform;
    let mut merged: BTreeMap<String, String> = BTreeMap::new();
    let mut canonical_to_actual: HashMap<String, String> = HashMap::new();

    // 1. Insert base entries respecting platform case-sensitivity.
    for (k, v) in base {
        let canon = canonical_key(k, platform);
        if let Some(existing_key) = canonical_to_actual.get(&canon) {
            merged.insert(existing_key.clone(), v.clone());
        } else {
            canonical_to_actual.insert(canon, k.clone());
            merged.insert(k.clone(), v.clone());
        }
    }

    // 2. Apply overrides; preserve existing key casing on Windows (matching Win32 semantics).
    //    When `expand_vars` is enabled and an override self-references its own key
    //    (e.g. `PATH="/opt/bin:${PATH}"`), expand that self-reference against the base value.
    for (k, v) in overrides {
        let canon = canonical_key(k, platform);
        let existing_key = canonical_to_actual.get(&canon).cloned();
        let next_val = if options.expand_vars {
            if let Some(ref base_key) = existing_key {
                if let Some(base_val) = merged.get(base_key) {
                    if !references_key(base_val, k, platform) {
                        substitute_single_var(v, k, base_val, platform)
                    } else {
                        v.clone()
                    }
                } else {
                    v.clone()
                }
            } else {
                v.clone()
            }
        } else {
            v.clone()
        };

        if let Some(actual_key) = existing_key {
            merged.insert(actual_key, next_val);
        } else {
            canonical_to_actual.insert(canon, k.clone());
            merged.insert(k.clone(), next_val);
        }
    }

    // 3. Recursively expand variable references with cycle detection.
    let mut expansion_cycles_set = BTreeSet::new();
    if options.expand_vars {
        let snapshot = merged.clone();
        let lookup = build_lookup(&snapshot, platform);
        for (k, v) in &mut merged {
            let mut visiting = vec![canonical_key(k, platform)];
            *v = expand_inner(v, &lookup, platform, &mut visiting, &mut expansion_cycles_set, 0);
        }
    }

    // 4. Deduplicate PATH preserving first occurrence.
    let mut path_duplicates_removed = 0usize;
    if options.deduplicate_path {
        let path_key = if platform.is_case_insensitive() {
            merged
                .keys()
                .find(|k| k.eq_ignore_ascii_case("PATH"))
                .cloned()
        } else if merged.contains_key("PATH") {
            Some("PATH".to_string())
        } else {
            None
        };

        if let Some(pk) = path_key {
            if let Some(current_path) = merged.get(&pk).cloned() {
                let (deduped, removed) = deduplicate_path_with_count(&current_path, platform);
                path_duplicates_removed = removed;
                merged.insert(pk, deduped);
            }
        }
    }

    // 5. Strip sensitive variables if requested (for untrusted child processes).
    let mut stripped_keys = Vec::new();
    if options.strip_sensitive {
        let keys_to_strip: Vec<String> = merged
            .keys()
            .filter(|k| is_sensitive_key(k, options))
            .cloned()
            .collect();
        for key in keys_to_strip {
            merged.remove(&key);
            stripped_keys.push(key);
        }
    }

    ResolvedEnv {
        vars: merged,
        stripped_keys,
        expansion_cycles: expansion_cycles_set.into_iter().collect(),
        path_duplicates_removed,
    }
}

fn canonical_key(key: &str, platform: EnvPlatform) -> String {
    if platform.is_case_insensitive() {
        key.to_ascii_uppercase()
    } else {
        key.to_string()
    }
}

fn build_lookup(env: &BTreeMap<String, String>, platform: EnvPlatform) -> HashMap<String, &str> {
    let mut map = HashMap::with_capacity(env.len());
    for (k, v) in env {
        map.insert(canonical_key(k, platform), v.as_str());
    }
    map
}

fn is_var_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_var_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_valid_var_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty() && is_var_start(bytes[0]) && bytes[1..].iter().all(|&b| is_var_continue(b))
}

fn keys_match(a: &str, b: &str, platform: EnvPlatform) -> bool {
    if platform.is_case_insensitive() {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

fn references_key(input: &str, target_key: &str, platform: EnvPlatform) -> bool {
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if let Some((name, end)) = parse_var_token(input, i) {
            if keys_match(name, target_key, platform) {
                return true;
            }
            i = end;
        } else {
            i += 1;
        }
    }
    false
}

fn substitute_single_var(
    input: &str,
    target_key: &str,
    replacement: &str,
    platform: EnvPlatform,
) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let mut literal_start = 0;

    while i < bytes.len() {
        if let Some((name, end)) = parse_var_token(input, i) {
            if keys_match(name, target_key, platform) {
                out.push_str(&input[literal_start..i]);
                out.push_str(replacement);
                i = end;
                literal_start = i;
                continue;
            }
            i = end;
        } else {
            i += 1;
        }
    }

    out.push_str(&input[literal_start..]);
    out
}

/// If `input[i..]` starts with `${VAR}`, `$VAR`, or `%VAR%`, returns `Some((var_name, end_index))`.
fn parse_var_token(input: &str, i: usize) -> Option<(&str, usize)> {
    let bytes = input.as_bytes();
    match bytes.get(i)? {
        b'$' => {
            if bytes.get(i + 1) == Some(&b'{') {
                let rel_close = input[i + 2..].find('}')?;
                let close = i + 2 + rel_close;
                let name = &input[i + 2..close];
                if is_valid_var_name(name) {
                    Some((name, close + 1))
                } else {
                    None
                }
            } else if i + 1 < bytes.len() && is_var_start(bytes[i + 1]) {
                let mut end = i + 2;
                while end < bytes.len() && is_var_continue(bytes[end]) {
                    end += 1;
                }
                Some((&input[i + 1..end], end))
            } else {
                None
            }
        }
        b'%' => {
            let rel_close = input[i + 1..].find('%')?;
            let close = i + 1 + rel_close;
            let name = &input[i + 1..close];
            if is_valid_var_name(name) {
                Some((name, close + 1))
            } else {
                None
            }
        }
        _ => None,
    }
}

fn expand_inner(
    input: &str,
    lookup: &HashMap<String, &str>,
    platform: EnvPlatform,
    visiting: &mut Vec<String>,
    cycles: &mut BTreeSet<String>,
    depth: usize,
) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let mut literal_start = 0;

    while i < bytes.len() {
        if let Some((name, end)) = parse_var_token(input, i) {
            out.push_str(&input[literal_start..i]);
            let raw_token = &input[i..end];
            let canon = canonical_key(name, platform);

            if visiting.contains(&canon) || depth >= MAX_EXPANSION_DEPTH {
                cycles.insert(name.to_string());
                out.push_str(raw_token);
            } else if let Some(&val) = lookup.get(&canon) {
                visiting.push(canon);
                let expanded = expand_inner(val, lookup, platform, visiting, cycles, depth + 1);
                visiting.pop();
                out.push_str(&expanded);
            } else {
                out.push_str(raw_token);
            }

            i = end;
            literal_start = i;
        } else {
            i += 1;
        }
    }

    out.push_str(&input[literal_start..]);
    out
}

fn is_sensitive_key(key: &str, options: &EnvMergeOptions) -> bool {
    if options
        .allowlist_sensitive
        .iter()
        .any(|allowed| keys_match(key, allowed, options.platform))
    {
        return false;
    }

    let upper = key.to_ascii_uppercase();
    if DEFAULT_SENSITIVE_PATTERNS
        .iter()
        .any(|pat| upper.contains(pat))
    {
        return true;
    }

    options.extra_sensitive_patterns.iter().any(|pat| {
        let p = pat.trim();
        !p.is_empty() && upper.contains(&p.to_ascii_uppercase())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect()
    }

    #[test]
    fn windows_merge_is_case_insensitive_and_deduplicates_path_key() {
        let base = env_map(&[
            ("Path", r"C:\Windows\System32;C:\Tools"),
            ("UserProfile", r"C:\Users\dev"),
        ]);
        let overrides = env_map(&[
            ("PATH", r"C:\Bin;%PATH%;c:\tools\"),
            ("USERPROFILE", r"C:\Users\custom"),
        ]);

        let opts = EnvMergeOptions {
            platform: EnvPlatform::Windows,
            deduplicate_path: true,
            expand_vars: true,
            strip_sensitive: false,
            ..EnvMergeOptions::default()
        };

        let resolved = resolve_shell_env(&base, &overrides, &opts);
        // Existing casing from base ("Path", "UserProfile") is preserved without duplicate keys.
        assert_eq!(resolved.vars.len(), 2);
        assert_eq!(
            resolved.get("PATH", EnvPlatform::Windows),
            Some(r"C:\Bin;C:\Windows\System32;C:\Tools")
        );
        assert_eq!(
            resolved.get("userprofile", EnvPlatform::Windows),
            Some(r"C:\Users\custom")
        );
        assert_eq!(resolved.path_duplicates_removed, 1);
        assert!(resolved.expansion_cycles.is_empty());
    }

    #[test]
    fn posix_merge_is_case_sensitive() {
        let base = env_map(&[("PATH", "/usr/bin:/bin"), ("Path", "/custom/keep")]);
        let overrides = env_map(&[("PATH", "/opt/bin:$PATH:/usr/bin/")]);

        let opts = EnvMergeOptions {
            platform: EnvPlatform::Posix,
            deduplicate_path: true,
            expand_vars: true,
            strip_sensitive: false,
            ..EnvMergeOptions::default()
        };

        let resolved = resolve_shell_env(&base, &overrides, &opts);
        assert_eq!(resolved.vars.len(), 2);
        assert_eq!(
            resolved.get("PATH", EnvPlatform::Posix),
            Some("/opt/bin:/usr/bin:/bin")
        );
        assert_eq!(
            resolved.get("Path", EnvPlatform::Posix),
            Some("/custom/keep")
        );
        assert_eq!(resolved.path_duplicates_removed, 1);
    }

    #[test]
    fn deduplicate_path_preserves_first_occurrence_order() {
        let win = deduplicate_path(
            r"C:\Tools;C:\Windows\System32;c:\tools\;C:\Git\cmd;C:/Git/cmd/;;",
            EnvPlatform::Windows,
        );
        assert_eq!(win, r"C:\Tools;C:\Windows\System32;C:\Git\cmd");

        let posix = deduplicate_path(
            "/usr/local/bin:/usr/bin:/usr/local/bin/:/USR/BIN:/bin::",
            EnvPlatform::Posix,
        );
        // On POSIX, /USR/BIN is distinct from /usr/bin, while /usr/local/bin/ duplicates /usr/local/bin.
        assert_eq!(posix, "/usr/local/bin:/usr/bin:/USR/BIN:/bin");
    }

    #[test]
    fn expand_env_vars_supports_all_syntaxes_and_nested_refs() {
        let env = env_map(&[
            ("ROOT", "/srv/app"),
            ("BIN", "${ROOT}/bin"),
            ("TOOLS", "$BIN/tools"),
            ("WIN_DIR", "%ROOT%/win"),
        ]);

        let res = expand_env_vars("${TOOLS}:%WIN_DIR%:$UNSET:plain%", &env, EnvPlatform::Posix);
        assert_eq!(res.value, "/srv/app/bin/tools:/srv/app/win:$UNSET:plain%");
        assert!(res.cycles.is_empty());

        // Windows case-insensitive lookup
        let win_res = expand_env_vars("%root%/${bin}", &env, EnvPlatform::Windows);
        assert_eq!(win_res.value, "/srv/app//srv/app/bin");
        assert!(win_res.cycles.is_empty());
    }

    #[test]
    fn expand_env_vars_detects_direct_and_mutual_cycles() {
        let env = env_map(&[
            ("A", "${B}/a"),
            ("B", "${A}/b"),
            ("SELF_LOOP", "$SELF_LOOP:tail"),
        ]);

        let mutual = expand_env_vars("${A}", &env, EnvPlatform::Posix);
        assert_eq!(mutual.value, "${A}/b/a");
        assert_eq!(mutual.cycles, vec!["A"]);

        let self_loop = expand_env_vars("$SELF_LOOP", &env, EnvPlatform::Posix);
        assert_eq!(self_loop.value, "$SELF_LOOP:tail");
        assert_eq!(self_loop.cycles, vec!["SELF_LOOP"]);

        // Also verified through resolve_shell_env across the whole map.
        let resolved = resolve_shell_env(
            &env,
            &BTreeMap::new(),
            &EnvMergeOptions {
                platform: EnvPlatform::Posix,
                expand_vars: true,
                deduplicate_path: false,
                strip_sensitive: false,
                ..EnvMergeOptions::default()
            },
        );
        assert_eq!(resolved.expansion_cycles, vec!["A", "B", "SELF_LOOP"]);
    }

    #[test]
    fn sensitive_var_stripping_respects_extra_patterns_and_allowlist() {
        let base = env_map(&[
            ("PATH", "/usr/bin"),
            ("NODE_ENV", "production"),
            ("GITHUB_TOKEN", "ghp_secret"),
            ("AWS_SECRET_ACCESS_KEY", "aws_secret"),
            ("DATABASE_URL", "postgres://user:pass@host/db"),
            ("CORP_INTERNAL_KEY", "custom_secret"),
            ("PUBLIC_AUTH_MODE", "oauth2"),
        ]);

        let opts = EnvMergeOptions {
            platform: EnvPlatform::Posix,
            deduplicate_path: false,
            expand_vars: false,
            strip_sensitive: true,
            extra_sensitive_patterns: vec!["CORP_INTERNAL".to_string()],
            allowlist_sensitive: vec!["PUBLIC_AUTH_MODE".to_string()],
        };

        let resolved = resolve_shell_env(&base, &BTreeMap::new(), &opts);
        assert!(resolved.vars.contains_key("PATH"));
        assert!(resolved.vars.contains_key("NODE_ENV"));
        assert!(resolved.vars.contains_key("PUBLIC_AUTH_MODE"));

        assert!(!resolved.vars.contains_key("GITHUB_TOKEN"));
        assert!(!resolved.vars.contains_key("AWS_SECRET_ACCESS_KEY"));
        assert!(!resolved.vars.contains_key("DATABASE_URL"));
        assert!(!resolved.vars.contains_key("CORP_INTERNAL_KEY"));

        assert_eq!(
            resolved.stripped_keys,
            vec![
                "AWS_SECRET_ACCESS_KEY",
                "CORP_INTERNAL_KEY",
                "DATABASE_URL",
                "GITHUB_TOKEN",
            ]
        );
    }

    #[test]
    fn expand_env_vars_handles_unicode_safely() {
        let env = env_map(&[("GREETING", "Olá")]);
        let res = expand_env_vars("${GREETING}, café 🚀!", &env, EnvPlatform::Posix);
        assert_eq!(res.value, "Olá, café 🚀!");
        assert!(res.cycles.is_empty());
    }
}
