//! Automated PR hygiene, Conventional Commits parser, release-note grouping,
//! and readiness gate engine.
//!
//! Pure Rust with zero external dependencies beyond `std`, matching `oxed-git`
//! conventions (plain derives + camelCase `to_json()` helpers).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

/// Default maximum binary file size (512 KiB) before triggering an oversized binary finding.
pub const DEFAULT_MAX_BINARY_BYTES: u64 = 512 * 1024;

/// Default minimum test-to-production line addition ratio before warning.
pub const DEFAULT_MIN_TEST_RATIO: f64 = 0.15;

/// Default minimum production lines added before enforcing `min_test_ratio`.
pub const DEFAULT_MIN_PROD_LINES_FOR_RATIO: usize = 30;

/// Default total text diff lines (additions + deletions) before emitting a large-PR warning.
pub const DEFAULT_MAX_PR_LINES_WARNING: usize = 1_000;

/// A single key/value footer parsed from a Conventional Commit message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitFooter {
    pub token: String,
    pub value: String,
}

/// Structured representation of a Conventional Commit (`type(scope)!: subject`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConventionalCommit {
    pub commit_type: String,
    pub scope: Option<String>,
    pub breaking: bool,
    pub subject: String,
    pub body: Option<String>,
    pub footers: Vec<CommitFooter>,
    pub breaking_descriptions: Vec<String>,
}

/// Input commit record for PR readiness evaluation and release-note grouping.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrCommitInput {
    pub sha: String,
    pub message: String,
}

impl PrCommitInput {
    pub fn new(sha: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            sha: sha.into(),
            message: message.into(),
        }
    }
}

/// Input file-change record for PR readiness evaluation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrFileChange {
    pub path: String,
    pub additions: usize,
    pub deletions: usize,
    pub is_binary: bool,
    pub byte_size: u64,
    pub is_deleted: bool,
}

impl PrFileChange {
    /// Convenience constructor for a modified or added text file.
    pub fn text(path: impl Into<String>, additions: usize, deletions: usize) -> Self {
        Self {
            path: path.into(),
            additions,
            deletions,
            is_binary: false,
            byte_size: 0,
            is_deleted: false,
        }
    }

    /// Convenience constructor for a modified or added binary file with its size in bytes.
    pub fn binary(path: impl Into<String>, byte_size: u64) -> Self {
        Self {
            path: path.into(),
            additions: 0,
            deletions: 0,
            is_binary: true,
            byte_size,
            is_deleted: false,
        }
    }
}

/// Configurable thresholds and gate strictness for `evaluate_pr_readiness`.
#[derive(Debug, Clone, PartialEq)]
pub struct PrReadinessConfig {
    pub max_binary_bytes: u64,
    pub block_on_lockfile_drift: bool,
    pub block_on_oversized_binary: bool,
    pub require_conventional_commits: bool,
    pub min_test_ratio: f64,
    pub min_prod_lines_for_test_ratio: usize,
    pub max_pr_lines_warning: usize,
}

impl Default for PrReadinessConfig {
    fn default() -> Self {
        Self {
            max_binary_bytes: DEFAULT_MAX_BINARY_BYTES,
            block_on_lockfile_drift: true,
            block_on_oversized_binary: true,
            require_conventional_commits: false,
            min_test_ratio: DEFAULT_MIN_TEST_RATIO,
            min_prod_lines_for_test_ratio: DEFAULT_MIN_PROD_LINES_FOR_RATIO,
            max_pr_lines_warning: DEFAULT_MAX_PR_LINES_WARNING,
        }
    }
}

/// Overall gate decision for a pull request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrReadinessStatus {
    Ready,
    NeedsReview,
    Blocked,
}

impl PrReadinessStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::NeedsReview => "needs_review",
            Self::Blocked => "blocked",
        }
    }
}

/// Severity level of an individual readiness finding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FindingSeverity {
    Info,
    Warning,
    Blocker,
}

impl FindingSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warning => "warning",
            Self::Blocker => "blocker",
        }
    }
}

/// Machine-readable category code for a PR readiness finding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FindingCode {
    InvalidConventionalCommit,
    BreakingChange,
    LockfileDrift,
    OversizedBinary,
    MissingTestCoverage,
    LowTestRatio,
    LargePrDiff,
}

impl FindingCode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::InvalidConventionalCommit => "invalid_conventional_commit",
            Self::BreakingChange => "breaking_change",
            Self::LockfileDrift => "lockfile_drift",
            Self::OversizedBinary => "oversized_binary",
            Self::MissingTestCoverage => "missing_test_coverage",
            Self::LowTestRatio => "low_test_ratio",
            Self::LargePrDiff => "large_pr_diff",
        }
    }
}

/// Individual diagnostic finding produced by `evaluate_pr_readiness`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrFinding {
    pub severity: FindingSeverity,
    pub code: FindingCode,
    pub message: String,
    pub path: Option<String>,
    pub commit_sha: Option<String>,
}

/// A single changelog item in a release-notes section.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseNoteEntry {
    pub sha: String,
    pub commit_type: String,
    pub scope: Option<String>,
    pub subject: String,
    pub breaking: bool,
}

/// Grouped release-notes section (e.g. Features, Bug Fixes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseNoteSection {
    pub commit_type: String,
    pub title: String,
    pub entries: Vec<ReleaseNoteEntry>,
}

/// Aggregated release notes grouped by commit category with rendered Markdown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseNotes {
    pub breaking_changes: Vec<ReleaseNoteEntry>,
    pub sections: Vec<ReleaseNoteSection>,
    pub markdown: String,
}

/// Final PR readiness evaluation report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrReadinessReport {
    pub status: PrReadinessStatus,
    pub findings: Vec<PrFinding>,
    pub release_notes: ReleaseNotes,
}

impl PrReadinessReport {
    /// Serializes this readiness report into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(512);
        out.push('{');
        out.push_str("\"status\":");
        push_json_str(&mut out, self.status.as_str());

        out.push_str(",\"findings\":[");
        for (idx, f) in self.findings.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push('{');
            out.push_str("\"severity\":");
            push_json_str(&mut out, f.severity.as_str());
            out.push_str(",\"code\":");
            push_json_str(&mut out, f.code.as_str());
            out.push_str(",\"message\":");
            push_json_str(&mut out, &f.message);
            out.push_str(",\"path\":");
            push_json_opt_str(&mut out, f.path.as_deref());
            out.push_str(",\"commitSha\":");
            push_json_opt_str(&mut out, f.commit_sha.as_deref());
            out.push('}');
        }
        out.push(']');

        out.push_str(",\"releaseNotes\":");
        push_release_notes_json(&mut out, &self.release_notes);
        out.push('}');
        out
    }
}

impl ReleaseNotes {
    /// Serializes grouped release notes into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(256);
        push_release_notes_json(&mut out, self);
        out
    }
}

/// Parses a Conventional Commit 1.0.0 message (`type(scope)!: subject` + optional body & footers).
///
/// Recognizes both `!` in the header and `BREAKING CHANGE:` / `BREAKING-CHANGE:` footers.
pub fn parse_conventional_commit(message: &str) -> Option<ConventionalCommit> {
    let normalized = message.replace("\r\n", "\n");
    let mut lines = normalized.lines();
    let header = lines.next()?.trim_end();
    if header.is_empty() {
        return None;
    }

    let colon_idx = header.find(':')?;
    let prefix = &header[..colon_idx];
    let after_colon = &header[colon_idx + 1..];

    // Conventional Commits requires at least one space after `:` and a non-empty description.
    if !after_colon.starts_with(' ') {
        return None;
    }
    let subject = after_colon.trim();
    if subject.is_empty() {
        return None;
    }

    let (prefix_no_bang, mut breaking) = match prefix.strip_suffix('!') {
        Some(rest) => (rest, true),
        None => (prefix, false),
    };

    let (raw_type, scope) = if let Some(open_paren) = prefix_no_bang.find('(') {
        if !prefix_no_bang.ends_with(')') {
            return None;
        }
        let t = &prefix_no_bang[..open_paren];
        let s = &prefix_no_bang[open_paren + 1..prefix_no_bang.len() - 1];
        if s.is_empty() || s.contains('(') || s.contains(')') {
            return None;
        }
        (t, Some(s.trim().to_string()))
    } else {
        (prefix_no_bang, None)
    };

    if !is_valid_commit_type(raw_type) {
        return None;
    }
    if matches!(&scope, Some(s) if s.is_empty()) {
        return None;
    }

    let rest_lines: Vec<&str> = lines.collect();
    let (body, footers) = parse_body_and_footers(&rest_lines);

    let mut breaking_descriptions = Vec::new();
    for footer in &footers {
        if footer.token == "BREAKING CHANGE" || footer.token == "BREAKING-CHANGE" {
            breaking = true;
            if !footer.value.is_empty() {
                breaking_descriptions.push(footer.value.clone());
            }
        }
    }
    if breaking && breaking_descriptions.is_empty() {
        breaking_descriptions.push(subject.to_string());
    }

    Some(ConventionalCommit {
        commit_type: raw_type.to_ascii_lowercase(),
        scope,
        breaking,
        subject: subject.to_string(),
        body,
        footers,
        breaking_descriptions,
    })
}

/// Groups a list of commits into categorized release notes with breaking-change callouts
/// and rendered Markdown output.
pub fn group_release_notes(commits: &[PrCommitInput]) -> ReleaseNotes {
    let mut breaking_changes = Vec::new();
    let mut grouped: BTreeMap<&'static str, Vec<ReleaseNoteEntry>> = BTreeMap::new();

    for commit in commits {
        let short_sha = short_sha(&commit.sha);
        if let Some(parsed) = parse_conventional_commit(&commit.message) {
            let category = canonical_section_key(&parsed.commit_type);
            let entry = ReleaseNoteEntry {
                sha: short_sha.clone(),
                commit_type: parsed.commit_type.clone(),
                scope: parsed.scope.clone(),
                subject: parsed.subject.clone(),
                breaking: parsed.breaking,
            };
            grouped.entry(category).or_default().push(entry);

            if parsed.breaking {
                for desc in parsed.breaking_descriptions {
                    breaking_changes.push(ReleaseNoteEntry {
                        sha: short_sha.clone(),
                        commit_type: parsed.commit_type.clone(),
                        scope: parsed.scope.clone(),
                        subject: desc,
                        breaking: true,
                    });
                }
            }
        } else {
            let first_line = commit
                .message
                .lines()
                .next()
                .unwrap_or("")
                .trim()
                .to_string();
            if !first_line.is_empty() {
                grouped.entry("other").or_default().push(ReleaseNoteEntry {
                    sha: short_sha,
                    commit_type: "other".to_string(),
                    scope: None,
                    subject: first_line,
                    breaking: false,
                });
            }
        }
    }

    let ordered_keys = [
        ("feat", "Features"),
        ("fix", "Bug Fixes"),
        ("perf", "Performance"),
        ("refactor", "Refactors"),
        ("docs", "Documentation"),
        ("test", "Tests"),
        ("build", "Build & CI"),
        ("chore", "Maintenance"),
        ("revert", "Reverts"),
        ("other", "Other Changes"),
    ];

    let mut sections = Vec::new();
    for (key, title) in ordered_keys {
        if let Some(entries) = grouped.remove(key) {
            if !entries.is_empty() {
                sections.push(ReleaseNoteSection {
                    commit_type: key.to_string(),
                    title: title.to_string(),
                    entries,
                });
            }
        }
    }

    let markdown = render_release_notes_markdown(&breaking_changes, &sections);

    ReleaseNotes {
        breaking_changes,
        sections,
        markdown,
    }
}

/// Evaluates PR hygiene, Conventional Commit compliance, lockfile/manifest drift,
/// oversized binary additions, and test coverage, returning a structured readiness report.
pub fn evaluate_pr_readiness(
    commits: &[PrCommitInput],
    files: &[PrFileChange],
    config: &PrReadinessConfig,
) -> PrReadinessReport {
    let mut findings = Vec::new();

    // 1. Conventional Commit & Breaking Change checks
    for commit in commits {
        match parse_conventional_commit(&commit.message) {
            Some(parsed) => {
                if parsed.breaking {
                    let detail = parsed
                        .breaking_descriptions
                        .first()
                        .cloned()
                        .unwrap_or_else(|| parsed.subject.clone());
                    findings.push(PrFinding {
                        severity: FindingSeverity::Warning,
                        code: FindingCode::BreakingChange,
                        message: format!("Breaking change detected: {detail}"),
                        path: None,
                        commit_sha: Some(commit.sha.clone()),
                    });
                }
            }
            None => {
                let first_line = commit.message.lines().next().unwrap_or("").trim();
                findings.push(PrFinding {
                    severity: if config.require_conventional_commits {
                        FindingSeverity::Blocker
                    } else {
                        FindingSeverity::Warning
                    },
                    code: FindingCode::InvalidConventionalCommit,
                    message: format!(
                        "Commit message does not follow Conventional Commits: \"{first_line}\""
                    ),
                    path: None,
                    commit_sha: Some(commit.sha.clone()),
                });
            }
        }
    }

    // Build normalized path set of changed files for lockfile drift checks.
    let changed_paths: BTreeSet<String> = files
        .iter()
        .map(|f| normalize_path(&f.path))
        .collect();

    // 2. Lockfile / manifest drift detection
    for file in files {
        if file.is_deleted {
            continue;
        }
        let norm = normalize_path(&file.path);
        let file_name = basename(&norm);
        if let Some(expected_lockfiles) = manifest_lockfiles(file_name) {
            let has_matching_lockfile =
                has_lockfile_in_same_or_ancestor_dir(&norm, expected_lockfiles, &changed_paths);
            if !has_matching_lockfile {
                findings.push(PrFinding {
                    severity: if config.block_on_lockfile_drift {
                        FindingSeverity::Blocker
                    } else {
                        FindingSeverity::Warning
                    },
                    code: FindingCode::LockfileDrift,
                    message: format!(
                        "Manifest `{norm}` changed without updating a matching lockfile ({})",
                        expected_lockfiles.join(" / ")
                    ),
                    path: Some(norm),
                    commit_sha: None,
                });
            }
        }
    }

    // 3. Oversized binary addition detection
    for file in files {
        if file.is_binary && !file.is_deleted && file.byte_size > config.max_binary_bytes {
            let norm = normalize_path(&file.path);
            findings.push(PrFinding {
                severity: if config.block_on_oversized_binary {
                    FindingSeverity::Blocker
                } else {
                    FindingSeverity::Warning
                },
                code: FindingCode::OversizedBinary,
                message: format!(
                    "Binary file `{norm}` is {} bytes (exceeds limit of {} bytes)",
                    file.byte_size, config.max_binary_bytes
                ),
                path: Some(norm),
                commit_sha: None,
            });
        }
    }

    // 4. Test coverage & test-to-production ratio checks
    let mut prod_files = 0usize;
    let mut test_files = 0usize;
    let mut prod_additions = 0usize;
    let mut test_additions = 0usize;
    let mut total_text_changes = 0usize;

    for file in files {
        if file.is_binary {
            continue;
        }
        total_text_changes += file.additions + file.deletions;
        if file.is_deleted {
            continue;
        }
        let norm = normalize_path(&file.path);
        if is_test_file(&norm) {
            test_files += 1;
            test_additions += file.additions;
        } else if is_production_source_file(&norm) {
            prod_files += 1;
            prod_additions += file.additions;
        }
    }

    if prod_files > 0 && test_files == 0 {
        findings.push(PrFinding {
            severity: FindingSeverity::Warning,
            code: FindingCode::MissingTestCoverage,
            message: format!(
                "{prod_files} production file(s) changed (+{prod_additions} lines) with no test files updated"
            ),
            path: None,
            commit_sha: None,
        });
    } else if prod_files > 0 && prod_additions >= config.min_prod_lines_for_test_ratio {
        let ratio = test_additions as f64 / prod_additions as f64;
        if ratio < config.min_test_ratio {
            findings.push(PrFinding {
                severity: FindingSeverity::Warning,
                code: FindingCode::LowTestRatio,
                message: format!(
                    "Low test-to-production addition ratio: {:.0}% ({test_additions} test lines vs {prod_additions} prod lines; threshold {:.0}%)",
                    ratio * 100.0,
                    config.min_test_ratio * 100.0
                ),
                path: None,
                commit_sha: None,
            });
        }
    }

    // 5. Large PR diff warning
    if total_text_changes > config.max_pr_lines_warning {
        findings.push(PrFinding {
            severity: FindingSeverity::Warning,
            code: FindingCode::LargePrDiff,
            message: format!(
                "Large PR diff: {total_text_changes} text lines changed (threshold {})",
                config.max_pr_lines_warning
            ),
            path: None,
            commit_sha: None,
        });
    }

    let status = if findings
        .iter()
        .any(|f| f.severity == FindingSeverity::Blocker)
    {
        PrReadinessStatus::Blocked
    } else if findings
        .iter()
        .any(|f| f.severity == FindingSeverity::Warning)
    {
        PrReadinessStatus::NeedsReview
    } else {
        PrReadinessStatus::Ready
    };

    let release_notes = group_release_notes(commits);

    PrReadinessReport {
        status,
        findings,
        release_notes,
    }
}

fn is_valid_commit_type(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn parse_footer_line(line: &str) -> Option<(String, String)> {
    if let Some(rest) = line.strip_prefix("BREAKING CHANGE:") {
        return Some(("BREAKING CHANGE".to_string(), rest.trim().to_string()));
    }
    if let Some(rest) = line.strip_prefix("BREAKING-CHANGE:") {
        return Some(("BREAKING-CHANGE".to_string(), rest.trim().to_string()));
    }
    if let Some((token, val)) = line.split_once(": ") {
        if is_valid_footer_token(token) {
            return Some((token.to_string(), val.trim().to_string()));
        }
    }
    if let Some((token, val)) = line.split_once(" #") {
        if is_valid_footer_token(token) {
            return Some((token.to_string(), format!("#{}", val.trim())));
        }
    }
    None
}

fn is_valid_footer_token(token: &str) -> bool {
    !token.is_empty()
        && token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
        && token.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
}

fn parse_body_and_footers(lines: &[&str]) -> (Option<String>, Vec<CommitFooter>) {
    // Skip leading blank lines after the header.
    let start = lines
        .iter()
        .position(|l| !l.trim().is_empty())
        .unwrap_or(lines.len());
    if start >= lines.len() {
        return (None, Vec::new());
    }
    let slice = &lines[start..];

    // Identify where the footer block begins:
    // Footers appear after a blank line, or right at the start of `slice` if there is no body.
    let mut footer_start = None;
    for (idx, line) in slice.iter().enumerate() {
        let preceded_by_blank = idx == 0 || slice[idx - 1].trim().is_empty();
        if preceded_by_blank && parse_footer_line(line).is_some() {
            // Verify every subsequent non-empty paragraph starts with a footer or is a continuation.
            footer_start = Some(idx);
            break;
        }
    }

    let (body_slice, footer_slice) = match footer_start {
        Some(idx) => (&slice[..idx], &slice[idx..]),
        None => (slice, &slice[slice.len()..]),
    };

    let body_text = body_slice.join("\n").trim().to_string();
    let body = if body_text.is_empty() {
        None
    } else {
        Some(body_text)
    };

    let mut footers: Vec<CommitFooter> = Vec::new();
    for line in footer_slice {
        if let Some((token, value)) = parse_footer_line(line) {
            footers.push(CommitFooter { token, value });
        } else if let Some(last) = footers.last_mut() {
            let trimmed = line.trim_end();
            if !trimmed.is_empty() {
                if !last.value.is_empty() {
                    last.value.push('\n');
                }
                last.value.push_str(trimmed);
            }
        }
    }

    (body, footers)
}

fn canonical_section_key(commit_type: &str) -> &'static str {
    match commit_type {
        "feat" => "feat",
        "fix" => "fix",
        "perf" => "perf",
        "refactor" => "refactor",
        "docs" => "docs",
        "test" => "test",
        "build" | "ci" => "build",
        "chore" | "style" => "chore",
        "revert" => "revert",
        _ => "other",
    }
}

fn short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

fn render_release_notes_markdown(
    breaking_changes: &[ReleaseNoteEntry],
    sections: &[ReleaseNoteSection],
) -> String {
    let mut out = String::new();
    if !breaking_changes.is_empty() {
        out.push_str("### Breaking Changes\n");
        for entry in breaking_changes {
            format_release_entry_md(&mut out, entry);
        }
        if !sections.is_empty() {
            out.push('\n');
        }
    }
    for (idx, section) in sections.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let _ = writeln!(out, "### {}", section.title);
        for entry in &section.entries {
            format_release_entry_md(&mut out, entry);
        }
    }
    out.trim_end().to_string()
}

fn format_release_entry_md(out: &mut String, entry: &ReleaseNoteEntry) {
    out.push_str("- ");
    if let Some(scope) = &entry.scope {
        let _ = write!(out, "**{scope}**: ");
    }
    out.push_str(&entry.subject);
    if !entry.sha.is_empty() {
        let _ = write!(out, " (`{}`)", entry.sha);
    }
    out.push('\n');
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_string()
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn manifest_lockfiles(file_name: &str) -> Option<&'static [&'static str]> {
    match file_name {
        "package.json" => Some(&[
            "package-lock.json",
            "pnpm-lock.yaml",
            "yarn.lock",
            "bun.lockb",
            "bun.lock",
        ]),
        "Cargo.toml" => Some(&["Cargo.lock"]),
        "pyproject.toml" => Some(&["poetry.lock", "uv.lock", "pdm.lock", "requirements.lock"]),
        "go.mod" => Some(&["go.sum"]),
        "Gemfile" => Some(&["Gemfile.lock"]),
        _ => None,
    }
}

fn has_lockfile_in_same_or_ancestor_dir(
    manifest_path: &str,
    lockfiles: &[&str],
    changed_paths: &BTreeSet<String>,
) -> bool {
    let mut dir = match manifest_path.rsplit_once('/') {
        Some((parent, _)) => Some(parent),
        None => Some(""),
    };

    while let Some(current_dir) = dir {
        for lock in lockfiles {
            let candidate = if current_dir.is_empty() {
                (*lock).to_string()
            } else {
                format!("{current_dir}/{lock}")
            };
            if changed_paths.contains(&candidate) {
                return true;
            }
        }
        if current_dir.is_empty() {
            break;
        }
        dir = match current_dir.rsplit_once('/') {
            Some((parent, _)) => Some(parent),
            None => Some(""),
        };
    }

    false
}

fn is_test_file(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let name = basename(&lower);
    if lower.starts_with("tests/")
        || lower.starts_with("test/")
        || lower.contains("/tests/")
        || lower.contains("/test/")
        || lower.contains("/__tests__/")
    {
        return true;
    }
    name.starts_with("test_")
        || name.ends_with("_test.rs")
        || name.ends_with("_test.go")
        || name.ends_with("_test.py")
        || name.ends_with(".test.ts")
        || name.ends_with(".test.tsx")
        || name.ends_with(".test.js")
        || name.ends_with(".test.jsx")
        || name.ends_with(".spec.ts")
        || name.ends_with(".spec.tsx")
        || name.ends_with(".spec.js")
        || name.ends_with(".spec.jsx")
}

fn is_production_source_file(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if lower.starts_with(".github/") || lower.starts_with("docs/") {
        return false;
    }
    let ext = match lower.rsplit_once('.') {
        Some((_, ext)) => ext,
        None => return false,
    };
    matches!(
        ext,
        "rs" | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "py"
            | "go"
            | "java"
            | "kt"
            | "cs"
            | "cpp"
            | "cc"
            | "c"
            | "h"
            | "hpp"
            | "swift"
            | "rb"
            | "php"
            | "scala"
            | "ex"
            | "exs"
            | "zig"
            | "svelte"
            | "vue"
    )
}

fn push_release_notes_json(out: &mut String, notes: &ReleaseNotes) {
    out.push('{');
    out.push_str("\"breakingChanges\":[");
    for (idx, entry) in notes.breaking_changes.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        push_release_entry_json(out, entry);
    }
    out.push_str("],\"sections\":[");
    for (idx, section) in notes.sections.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push('{');
        out.push_str("\"commitType\":");
        push_json_str(out, &section.commit_type);
        out.push_str(",\"title\":");
        push_json_str(out, &section.title);
        out.push_str(",\"entries\":[");
        for (e_idx, entry) in section.entries.iter().enumerate() {
            if e_idx > 0 {
                out.push(',');
            }
            push_release_entry_json(out, entry);
        }
        out.push_str("]}");
    }
    out.push_str("],\"markdown\":");
    push_json_str(out, &notes.markdown);
    out.push('}');
}

fn push_release_entry_json(out: &mut String, entry: &ReleaseNoteEntry) {
    out.push('{');
    out.push_str("\"sha\":");
    push_json_str(out, &entry.sha);
    out.push_str(",\"commitType\":");
    push_json_str(out, &entry.commit_type);
    out.push_str(",\"scope\":");
    push_json_opt_str(out, entry.scope.as_deref());
    out.push_str(",\"subject\":");
    push_json_str(out, &entry.subject);
    let _ = write!(out, ",\"breaking\":{}", entry.breaking);
    out.push('}');
}

fn push_json_opt_str(out: &mut String, val: Option<&str>) {
    match val {
        Some(s) => push_json_str(out, s),
        None => out.push_str("null"),
    }
}

fn push_json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_conventional_commit_variants_and_breaking_footers() {
        let simple = parse_conventional_commit("feat(git): add hunk selector").unwrap();
        assert_eq!(simple.commit_type, "feat");
        assert_eq!(simple.scope.as_deref(), Some("git"));
        assert!(!simple.breaking);
        assert_eq!(simple.subject, "add hunk selector");
        assert!(simple.breaking_descriptions.is_empty());

        let bang = parse_conventional_commit("refactor(api)!: drop legacy v1 endpoints").unwrap();
        assert_eq!(bang.commit_type, "refactor");
        assert_eq!(bang.scope.as_deref(), Some("api"));
        assert!(bang.breaking);
        assert_eq!(
            bang.breaking_descriptions,
            vec!["drop legacy v1 endpoints".to_string()]
        );

        let footer_msg = "feat(auth): rotate session tokens\n\nSwitch token signing to Ed25519.\n\nBREAKING CHANGE: existing HS256 cookies are invalidated\nReviewed-by: Alice\nRefs #412";
        let with_footer = parse_conventional_commit(footer_msg).unwrap();
        assert!(with_footer.breaking);
        assert_eq!(
            with_footer.body.as_deref(),
            Some("Switch token signing to Ed25519.")
        );
        assert_eq!(with_footer.footers.len(), 3);
        assert_eq!(
            with_footer.breaking_descriptions,
            vec!["existing HS256 cookies are invalidated".to_string()]
        );
        assert_eq!(with_footer.footers[1].token, "Reviewed-by");
        assert_eq!(with_footer.footers[1].value, "Alice");
        assert_eq!(with_footer.footers[2].token, "Refs");
        assert_eq!(with_footer.footers[2].value, "#412");

        // Reject invalid headers
        assert!(parse_conventional_commit("update readme").is_none());
        assert!(parse_conventional_commit("feat:missing space").is_none());
        assert!(parse_conventional_commit("feat(): empty scope").is_none());
        assert!(parse_conventional_commit("123: numeric type").is_none());
    }

    #[test]
    fn detects_lockfile_drift_for_npm_and_cargo() {
        let commits = vec![PrCommitInput::new("a1b2c3d", "chore(deps): bump deps")];
        let files = vec![
            PrFileChange::text("package.json", 4, 2),
            PrFileChange::text("native/crates/oxed-git/Cargo.toml", 2, 0),
        ];

        let report = evaluate_pr_readiness(&commits, &files, &PrReadinessConfig::default());
        assert_eq!(report.status, PrReadinessStatus::Blocked);
        let drift_paths: Vec<&str> = report
            .findings
            .iter()
            .filter(|f| f.code == FindingCode::LockfileDrift)
            .filter_map(|f| f.path.as_deref())
            .collect();
        assert_eq!(
            drift_paths,
            vec!["package.json", "native/crates/oxed-git/Cargo.toml"]
        );

        // When workspace-root lockfiles are also updated, drift clears.
        let fixed_files = vec![
            PrFileChange::text("package.json", 4, 2),
            PrFileChange::text("package-lock.json", 40, 20),
            PrFileChange::text("native/crates/oxed-git/Cargo.toml", 2, 0),
            PrFileChange::text("Cargo.lock", 15, 5),
        ];
        let clean = evaluate_pr_readiness(&commits, &fixed_files, &PrReadinessConfig::default());
        assert_eq!(clean.status, PrReadinessStatus::Ready);
        assert!(clean.findings.is_empty());
    }

    #[test]
    fn detects_oversized_binary_and_missing_or_low_test_coverage() {
        let commits = vec![PrCommitInput::new("deadbee", "feat(ui): render new chart")];

        // Oversized binary blocks the PR; missing tests triggers warning.
        let files = vec![
            PrFileChange::text("src/chart.ts", 60, 5),
            PrFileChange::binary("assets/preview.png", 2 * 1024 * 1024),
        ];
        let report = evaluate_pr_readiness(&commits, &files, &PrReadinessConfig::default());
        assert_eq!(report.status, PrReadinessStatus::Blocked);
        assert!(report
            .findings
            .iter()
            .any(|f| f.code == FindingCode::OversizedBinary && f.severity == FindingSeverity::Blocker));
        assert!(report
            .findings
            .iter()
            .any(|f| f.code == FindingCode::MissingTestCoverage && f.severity == FindingSeverity::Warning));

        // Adding a tiny test file still triggers LowTestRatio warning (2 / 100 = 2% < 15%).
        let low_ratio_files = vec![
            PrFileChange::text("src/chart.ts", 100, 5),
            PrFileChange::text("src/chart.test.ts", 2, 0),
        ];
        let ratio_report =
            evaluate_pr_readiness(&commits, &low_ratio_files, &PrReadinessConfig::default());
        assert_eq!(ratio_report.status, PrReadinessStatus::NeedsReview);
        assert!(ratio_report
            .findings
            .iter()
            .any(|f| f.code == FindingCode::LowTestRatio));

        // Adequate tests -> Ready.
        let good_files = vec![
            PrFileChange::text("src/chart.ts", 100, 5),
            PrFileChange::text("src/chart.test.ts", 40, 0),
        ];
        let ready_report =
            evaluate_pr_readiness(&commits, &good_files, &PrReadinessConfig::default());
        assert_eq!(ready_report.status, PrReadinessStatus::Ready);
        assert!(ready_report.findings.is_empty());
    }

    #[test]
    fn groups_release_notes_and_serializes_camel_case_json() {
        let commits = vec![
            PrCommitInput::new("1111111aaaa", "feat(git): add interactive hunk selector"),
            PrCommitInput::new("2222222bbbb", "fix(diff): handle empty context lines"),
            PrCommitInput::new(
                "3333333cccc",
                "feat(api)!: change response envelope\n\nBREAKING CHANGE: status field is now snake_case",
            ),
            PrCommitInput::new("4444444dddd", "docs: document readiness gates"),
            PrCommitInput::new("5555555eeee", "misc non-conventional commit"),
        ];

        let notes = group_release_notes(&commits);
        assert_eq!(notes.breaking_changes.len(), 1);
        assert_eq!(
            notes.breaking_changes[0].subject,
            "status field is now snake_case"
        );
        assert_eq!(notes.sections[0].title, "Features");
        assert_eq!(notes.sections[0].entries.len(), 2);
        assert_eq!(notes.sections[1].title, "Bug Fixes");
        assert_eq!(notes.sections[1].entries.len(), 1);
        assert!(notes.markdown.contains("### Breaking Changes"));
        assert!(notes.markdown.contains("### Features"));
        assert!(notes.markdown.contains("**git**: add interactive hunk selector (`1111111`)"));

        let report = evaluate_pr_readiness(&commits, &[], &PrReadinessConfig::default());
        assert_eq!(report.status, PrReadinessStatus::NeedsReview);
        let json = report.to_json();
        assert!(json.contains("\"status\":\"needs_review\""));
        assert!(json.contains("\"releaseNotes\":{"));
        assert!(json.contains("\"breakingChanges\":["));
        assert!(json.contains("\"commitSha\":\"3333333cccc\""));
    }
}
