//! Unified compiler, linter, and test-runner diagnostic parser.
//!
//! Normalizes output from `tsc`, `rustc`/`cargo`, `eslint`, `vitest`, and `kotlinc`/`gradle`
//! into structured, deduplicated [`DiagnosticEntry`] records with per-file and per-code summaries.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

/// Source tool that emitted a diagnostic.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticTool {
    Tsc,
    Rustc,
    Cargo,
    Eslint,
    Vitest,
    Kotlinc,
    Gradle,
    Unknown,
}

/// Normalized diagnostic severity level.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticSeverity {
    Error,
    Warning,
    Info,
    Hint,
}

/// A single normalized compiler, linter, or test diagnostic.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticEntry {
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub severity: DiagnosticSeverity,
    pub code: Option<String>,
    pub message: String,
    pub tool: DiagnosticTool,
}

/// Aggregated report produced by [`parse_diagnostics`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticReport {
    pub diagnostics: Vec<DiagnosticEntry>,
    pub error_count: usize,
    pub warning_count: usize,
    pub info_count: usize,
    pub by_file: BTreeMap<String, usize>,
    pub by_code: BTreeMap<String, usize>,
}

/// Parses raw tool output into a deduplicated, normalized [`DiagnosticReport`].
///
/// When `tool_hint` is `Some`, parsing prioritizes that tool's format and tags entries
/// accordingly. When `None`, formats are auto-detected across all supported tools,
/// allowing mixed multi-tool logs to be parsed in a single pass.
pub fn parse_diagnostics(output: &str, tool_hint: Option<DiagnosticTool>) -> DiagnosticReport {
    let cleaned = strip_ansi(output);
    let lines: Vec<&str> = cleaned.lines().collect();

    let mut raw_entries: Vec<DiagnosticEntry> = Vec::new();

    match tool_hint {
        Some(DiagnosticTool::Tsc) => parse_tsc_lines(&lines, &mut raw_entries),
        Some(DiagnosticTool::Rustc) => {
            parse_rustc_lines(&lines, DiagnosticTool::Rustc, &mut raw_entries);
        }
        Some(DiagnosticTool::Cargo) => {
            parse_rustc_lines(&lines, DiagnosticTool::Cargo, &mut raw_entries);
        }
        Some(DiagnosticTool::Kotlinc) => {
            parse_kotlin_lines(&lines, DiagnosticTool::Kotlinc, &mut raw_entries);
        }
        Some(DiagnosticTool::Gradle) => {
            parse_kotlin_lines(&lines, DiagnosticTool::Gradle, &mut raw_entries);
        }
        Some(DiagnosticTool::Eslint) => {
            parse_eslint_lines(&lines, &mut raw_entries);
        }
        Some(DiagnosticTool::Vitest) => {
            parse_vitest_lines(&lines, &mut raw_entries);
        }
        Some(DiagnosticTool::Unknown) | None => {
            parse_auto_lines(&lines, &mut raw_entries);
        }
    }

    // Deduplicate identical diagnostics while preserving original order.
    let mut seen: HashSet<DiagnosticEntry> = HashSet::with_capacity(raw_entries.len());
    let mut diagnostics: Vec<DiagnosticEntry> = Vec::with_capacity(raw_entries.len());
    for entry in raw_entries {
        if seen.insert(entry.clone()) {
            diagnostics.push(entry);
        }
    }

    let mut error_count = 0usize;
    let mut warning_count = 0usize;
    let mut info_count = 0usize;
    let mut by_file: BTreeMap<String, usize> = BTreeMap::new();
    let mut by_code: BTreeMap<String, usize> = BTreeMap::new();

    for diag in &diagnostics {
        match diag.severity {
            DiagnosticSeverity::Error => error_count += 1,
            DiagnosticSeverity::Warning => warning_count += 1,
            DiagnosticSeverity::Info | DiagnosticSeverity::Hint => info_count += 1,
        }
        *by_file.entry(diag.file.clone()).or_insert(0) += 1;
        if let Some(ref code) = diag.code {
            *by_code.entry(code.clone()).or_insert(0) += 1;
        }
    }

    DiagnosticReport {
        diagnostics,
        error_count,
        warning_count,
        info_count,
        by_file,
        by_code,
    }
}

// ---------------------------------------------------------------------------
// Auto-detecting multi-tool parser
// ---------------------------------------------------------------------------

fn parse_auto_lines(lines: &[&str], out: &mut Vec<DiagnosticEntry>) {
    let mut rustc_pending: Option<(DiagnosticSeverity, Option<String>, String)> = None;
    let mut eslint_current_file: Option<String> = None;
    let mut vitest_pending_msg: Option<String> = None;

    for &line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            eslint_current_file = None;
            continue;
        }

        // 1. Kotlinc / Gradle (`e: file:///...`, `w: ...`)
        if let Some(entry) = try_parse_kotlin_line(trimmed, DiagnosticTool::Kotlinc) {
            out.push(entry);
            rustc_pending = None;
            eslint_current_file = None;
            continue;
        }

        // 2. TypeScript (`file(line,col): error TSxxxx: msg` or `file:line:col - error TSxxxx: msg`)
        if let Some(entry) = try_parse_tsc_line(trimmed) {
            out.push(entry);
            rustc_pending = None;
            eslint_current_file = None;
            continue;
        }

        // 3. Rustc / Cargo stateful header + `--> file:line:col`
        if let Some(header) = try_parse_rustc_header(trimmed) {
            rustc_pending = Some(header);
            eslint_current_file = None;
            continue;
        }
        if let Some((file, line_no, col)) = try_parse_rustc_arrow(trimmed) {
            if let Some((severity, code, message)) = rustc_pending.take() {
                out.push(DiagnosticEntry {
                    file,
                    line: line_no,
                    column: col,
                    severity,
                    code,
                    message,
                    tool: DiagnosticTool::Rustc,
                });
                eslint_current_file = None;
                continue;
            }
        }

        // 4. ESLint unix / compact formats
        if let Some(entry) = try_parse_eslint_unix_or_compact(trimmed) {
            out.push(entry);
            eslint_current_file = None;
            continue;
        }

        // 5. ESLint stylish indented diagnostic under a file header
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(ref current_file) = eslint_current_file {
                if let Some(entry) = try_parse_eslint_stylish_item(current_file, trimmed) {
                    out.push(entry);
                    continue;
                }
            }
        }

        // 6. Vitest error headers & location pointers (`❯ file:line:col`)
        if let Some(msg) = try_parse_vitest_error_header(trimmed) {
            vitest_pending_msg = Some(msg);
            eslint_current_file = None;
            continue;
        }
        if let Some(entry) = try_parse_vitest_location(trimmed, vitest_pending_msg.as_deref()) {
            out.push(entry);
            vitest_pending_msg = None;
            eslint_current_file = None;
            continue;
        }

        // 7. Generic `file:line:col` diagnostic line
        if let Some(entry) = try_parse_generic_colon_line(trimmed, DiagnosticTool::Eslint) {
            out.push(entry);
            eslint_current_file = None;
            continue;
        }

        // 8. Potential ESLint stylish file header
        if !line.starts_with(' ') && !line.starts_with('\t') && looks_like_source_file_header(trimmed)
        {
            eslint_current_file = Some(normalize_file_path(trimmed));
        }
    }
}

// ---------------------------------------------------------------------------
// TypeScript (`tsc`) parser
// ---------------------------------------------------------------------------

fn parse_tsc_lines(lines: &[&str], out: &mut Vec<DiagnosticEntry>) {
    for &line in lines {
        let trimmed = line.trim();
        if let Some(entry) = try_parse_tsc_line(trimmed) {
            out.push(entry);
        }
    }
}

fn try_parse_tsc_line(line: &str) -> Option<DiagnosticEntry> {
    // Format A: `src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.`
    if let Some(close_idx) = line.find("): ") {
        let before = &line[..close_idx];
        let after = &line[close_idx + 3..];
        if let Some(open_idx) = before.rfind('(') {
            let file_part = before[..open_idx].trim();
            let coords = &before[open_idx + 1..];
            if let Some((line_no, col)) = parse_comma_pair(coords) {
                if let Some((severity, code, message)) = parse_tsc_body(after) {
                    if !file_part.is_empty() {
                        return Some(DiagnosticEntry {
                            file: normalize_file_path(file_part),
                            line: line_no,
                            column: col,
                            severity,
                            code,
                            message,
                            tool: DiagnosticTool::Tsc,
                        });
                    }
                }
            }
        }
    }

    // Format B (`tsc --pretty`): `src/app.ts:12:5 - error TS2322: Type 'string' ...`
    if let Some(dash_idx) = line.find(" - ") {
        let left = line[..dash_idx].trim();
        let right = line[dash_idx + 3..].trim();
        if let Some((file, line_no, col)) = parse_file_line_col(left) {
            if let Some((severity, code, message)) = parse_tsc_body(right) {
                return Some(DiagnosticEntry {
                    file,
                    line: line_no,
                    column: col,
                    severity,
                    code,
                    message,
                    tool: DiagnosticTool::Tsc,
                });
            }
        }
    }

    None
}

fn parse_tsc_body(body: &str) -> Option<(DiagnosticSeverity, Option<String>, String)> {
    let (severity, rest) = if let Some(r) = strip_prefix_ascii_ci(body, "error ") {
        (DiagnosticSeverity::Error, r.trim_start())
    } else if let Some(r) = strip_prefix_ascii_ci(body, "warning ") {
        (DiagnosticSeverity::Warning, r.trim_start())
    } else if let Some(r) = strip_prefix_ascii_ci(body, "message ") {
        (DiagnosticSeverity::Info, r.trim_start())
    } else {
        return None;
    };

    let colon_idx = rest.find(':')?;
    let code_candidate = rest[..colon_idx].trim();
    let msg = rest[colon_idx + 1..].trim();
    if code_candidate.starts_with("TS")
        && code_candidate.len() >= 3
        && code_candidate[2..].chars().all(|c| c.is_ascii_digit())
    {
        return Some((severity, Some(code_candidate.to_string()), msg.to_string()));
    }

    None
}

// ---------------------------------------------------------------------------
// Rust (`rustc` / `cargo`) parser
// ---------------------------------------------------------------------------

fn parse_rustc_lines(lines: &[&str], tool: DiagnosticTool, out: &mut Vec<DiagnosticEntry>) {
    let mut pending: Option<(DiagnosticSeverity, Option<String>, String)> = None;

    for &line in lines {
        let trimmed = line.trim();
        if let Some(header) = try_parse_rustc_header(trimmed) {
            pending = Some(header);
            continue;
        }
        if let Some((file, line_no, col)) = try_parse_rustc_arrow(trimmed) {
            if let Some((severity, code, message)) = pending.take() {
                out.push(DiagnosticEntry {
                    file,
                    line: line_no,
                    column: col,
                    severity,
                    code,
                    message,
                    tool,
                });
            }
        }
    }
}

fn try_parse_rustc_header(line: &str) -> Option<(DiagnosticSeverity, Option<String>, String)> {
    let (severity, rest) = if let Some(r) = line.strip_prefix("error") {
        (DiagnosticSeverity::Error, r)
    } else if let Some(r) = line.strip_prefix("warning") {
        (DiagnosticSeverity::Warning, r)
    } else {
        return None;
    };

    if let Some(after_open) = rest.strip_prefix('[') {
        let close_idx = after_open.find("]: ")?;
        let code = after_open[..close_idx].trim();
        let message = after_open[close_idx + 3..].trim();
        if !code.is_empty() && !message.is_empty() {
            return Some((severity, Some(code.to_string()), message.to_string()));
        }
        return None;
    }

    if let Some(msg) = rest.strip_prefix(": ") {
        let message = msg.trim();
        if !message.is_empty() {
            return Some((severity, None, message.to_string()));
        }
    }

    None
}

fn try_parse_rustc_arrow(line: &str) -> Option<(String, usize, usize)> {
    let rest = line.strip_prefix("--> ")?.trim();
    parse_file_line_col(rest)
}

// ---------------------------------------------------------------------------
// Kotlin / Gradle (`kotlinc` / `gradle`) parser
// ---------------------------------------------------------------------------

fn parse_kotlin_lines(lines: &[&str], tool: DiagnosticTool, out: &mut Vec<DiagnosticEntry>) {
    for &line in lines {
        let trimmed = line.trim();
        if let Some(entry) = try_parse_kotlin_line(trimmed, tool) {
            out.push(entry);
        }
    }
}

fn try_parse_kotlin_line(line: &str, tool: DiagnosticTool) -> Option<DiagnosticEntry> {
    let (severity, rest) = if let Some(r) = line.strip_prefix("e: ") {
        (DiagnosticSeverity::Error, r.trim_start())
    } else if let Some(r) = line.strip_prefix("w: ") {
        (DiagnosticSeverity::Warning, r.trim_start())
    } else if let Some(r) = line.strip_prefix("i: ") {
        (DiagnosticSeverity::Info, r.trim_start())
    } else if let Some(r) = line.strip_prefix("v: ") {
        (DiagnosticSeverity::Info, r.trim_start())
    } else {
        return None;
    };

    // Format A (Kotlin 1.8+ / Gradle): `file:///path/to/File.kt:42:13 Unresolved reference: foo`
    // or `/path/to/File.kt:42:13: Unresolved reference: foo`
    if let Some((file_raw, line_no, col, msg)) = split_leading_file_line_col_and_msg(rest) {
        if !msg.is_empty() {
            return Some(DiagnosticEntry {
                file: normalize_file_path(file_raw),
                line: line_no,
                column: col,
                severity,
                code: None,
                message: msg.to_string(),
                tool,
            });
        }
    }

    // Format B (classic kotlinc): `/path/to/File.kt: (42, 13): Unresolved reference: foo`
    if let Some(paren_start) = rest.find(": (") {
        let file_raw = rest[..paren_start].trim();
        let after_paren = &rest[paren_start + 3..];
        if let Some(paren_end) = after_paren.find("): ") {
            let coords = &after_paren[..paren_end];
            let msg = after_paren[paren_end + 3..].trim();
            if let Some((line_no, col)) = parse_comma_pair(coords) {
                if !file_raw.is_empty() && !msg.is_empty() {
                    return Some(DiagnosticEntry {
                        file: normalize_file_path(file_raw),
                        line: line_no,
                        column: col,
                        severity,
                        code: None,
                        message: msg.to_string(),
                        tool,
                    });
                }
            }
        }
    }

    None
}

// ---------------------------------------------------------------------------
// ESLint & Vitest parsers
// ---------------------------------------------------------------------------

fn parse_eslint_lines(lines: &[&str], out: &mut Vec<DiagnosticEntry>) {
    let mut current_file: Option<String> = None;

    for &line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            current_file = None;
            continue;
        }

        if let Some(entry) = try_parse_eslint_unix_or_compact(trimmed) {
            out.push(entry);
            current_file = None;
            continue;
        }

        if (line.starts_with(' ') || line.starts_with('\t')) && current_file.is_some() {
            if let Some(ref file) = current_file {
                if let Some(entry) = try_parse_eslint_stylish_item(file, trimmed) {
                    out.push(entry);
                    continue;
                }
            }
        }

        if let Some(entry) = try_parse_generic_colon_line(trimmed, DiagnosticTool::Eslint) {
            out.push(entry);
            current_file = None;
            continue;
        }

        if !line.starts_with(' ')
            && !line.starts_with('\t')
            && looks_like_source_file_header(trimmed)
        {
            current_file = Some(normalize_file_path(trimmed));
        }
    }
}

fn try_parse_eslint_stylish_item(file: &str, trimmed: &str) -> Option<DiagnosticEntry> {
    // Example: `12:5  error  Unexpected any.  @typescript-eslint/no-explicit-any`
    let first_ws = trimmed.find(char::is_whitespace)?;
    let coords = &trimmed[..first_ws];
    let (line_no, col) = parse_colon_pair(coords)?;

    let rest = trimmed[first_ws..].trim_start();
    let sev_ws = rest.find(char::is_whitespace)?;
    let sev_word = &rest[..sev_ws];
    let severity = match sev_word.to_ascii_lowercase().as_str() {
        "error" => DiagnosticSeverity::Error,
        "warning" | "warn" => DiagnosticSeverity::Warning,
        _ => return None,
    };

    let body = rest[sev_ws..].trim();
    if body.is_empty() {
        return None;
    }

    // Split optional trailing rule id separated by 2+ spaces (e.g., `no-unused-vars`).
    let (message, code) = if let Some(split_idx) = body.rfind("  ") {
        let msg_part = body[..split_idx].trim();
        let rule_part = body[split_idx..].trim();
        if !msg_part.is_empty()
            && !rule_part.is_empty()
            && !rule_part.contains(' ')
            && looks_like_rule_code(rule_part)
        {
            (msg_part.to_string(), Some(rule_part.to_string()))
        } else {
            (body.to_string(), None)
        }
    } else {
        (body.to_string(), None)
    };

    Some(DiagnosticEntry {
        file: file.to_string(),
        line: line_no,
        column: col,
        severity,
        code,
        message,
        tool: DiagnosticTool::Eslint,
    })
}

fn try_parse_eslint_unix_or_compact(line: &str) -> Option<DiagnosticEntry> {
    // Unix format: `src/app.ts:12:5: Unexpected var. [Error/no-var]`
    if let Some((file_raw, line_no, col, rest)) = split_leading_file_line_col_and_msg(line) {
        if let Some(bracket_start) = rest.rfind(" [") {
            if rest.ends_with(']') {
                let msg = rest[..bracket_start].trim();
                let tag = &rest[bracket_start + 2..rest.len() - 1];
                let (sev_str, code_opt) = match tag.split_once('/') {
                    Some((s, c)) => (s.trim(), Some(c.trim().to_string())),
                    None => (tag.trim(), None),
                };
                let severity = match sev_str.to_ascii_lowercase().as_str() {
                    "error" => DiagnosticSeverity::Error,
                    "warning" | "warn" => DiagnosticSeverity::Warning,
                    _ => return None,
                };
                if !msg.is_empty() {
                    return Some(DiagnosticEntry {
                        file: normalize_file_path(file_raw),
                        line: line_no,
                        column: col,
                        severity,
                        code: code_opt.filter(|c| !c.is_empty()),
                        message: msg.to_string(),
                        tool: DiagnosticTool::Eslint,
                    });
                }
            }
        }
    }

    // Compact format: `src/app.ts: line 12, col 5, Error - Unexpected var. (no-var)`
    if let Some(marker) = line.find(": line ") {
        let file_raw = line[..marker].trim();
        let after = &line[marker + 7..];
        let (line_str, rest1) = after.split_once(", col ")?;
        let (col_str, rest2) = rest1.split_once(", ")?;
        let line_no: usize = line_str.trim().parse().ok()?;
        let col: usize = col_str.trim().parse().ok()?;
        let (sev_str, msg_part) = rest2.split_once(" - ")?;
        let severity = match sev_str.trim().to_ascii_lowercase().as_str() {
            "error" => DiagnosticSeverity::Error,
            "warning" | "warn" => DiagnosticSeverity::Warning,
            _ => return None,
        };
        let msg_trim = msg_part.trim();
        let (message, code) = if msg_trim.ends_with(')') {
            if let Some(open) = msg_trim.rfind(" (") {
                let m = msg_trim[..open].trim();
                let c = msg_trim[open + 2..msg_trim.len() - 1].trim();
                if !m.is_empty() && !c.is_empty() && !c.contains(' ') {
                    (m.to_string(), Some(c.to_string()))
                } else {
                    (msg_trim.to_string(), None)
                }
            } else {
                (msg_trim.to_string(), None)
            }
        } else {
            (msg_trim.to_string(), None)
        };

        return Some(DiagnosticEntry {
            file: normalize_file_path(file_raw),
            line: line_no,
            column: col,
            severity,
            code,
            message,
            tool: DiagnosticTool::Eslint,
        });
    }

    None
}

fn parse_vitest_lines(lines: &[&str], out: &mut Vec<DiagnosticEntry>) {
    let mut pending_msg: Option<String> = None;

    for &line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(msg) = try_parse_vitest_error_header(trimmed) {
            pending_msg = Some(msg);
            continue;
        }
        if let Some(entry) = try_parse_vitest_location(trimmed, pending_msg.as_deref()) {
            out.push(entry);
            pending_msg = None;
            continue;
        }
        if let Some(entry) = try_parse_generic_colon_line(trimmed, DiagnosticTool::Vitest) {
            out.push(entry);
            pending_msg = None;
        }
    }
}

fn try_parse_vitest_error_header(line: &str) -> Option<String> {
    for prefix in [
        "AssertionError:",
        "TypeError:",
        "ReferenceError:",
        "SyntaxError:",
        "RangeError:",
        "Error:",
    ] {
        if line.starts_with(prefix) {
            return Some(line.to_string());
        }
    }
    if let Some(rest) = line.strip_prefix("FAIL ") {
        let msg = rest.trim();
        if !msg.is_empty() {
            return Some(format!("FAIL {msg}"));
        }
    }
    None
}

fn try_parse_vitest_location(line: &str, pending_msg: Option<&str>) -> Option<DiagnosticEntry> {
    // Vitest pointer line: `❯ src/math.test.ts:14:21` or `> src/math.test.ts:14:21`
    let loc_part = line
        .strip_prefix('❯')
        .or_else(|| line.strip_prefix('>'))
        .map(str::trim);

    if let Some(candidate) = loc_part {
        let token = candidate.split_whitespace().next().unwrap_or(candidate);
        if let Some((file, line_no, col)) = parse_file_line_col(token) {
            return Some(DiagnosticEntry {
                file,
                line: line_no,
                column: col,
                severity: DiagnosticSeverity::Error,
                code: None,
                message: pending_msg.unwrap_or("Test failure").to_string(),
                tool: DiagnosticTool::Vitest,
            });
        }
    }

    // JS stack frame: `at fnName (src/math.test.ts:14:21)` when a Vitest error is pending
    if let Some(msg) = pending_msg {
        if let Some(after_at) = line.strip_prefix("at ") {
            let loc = if let (Some(open), Some(close)) = (after_at.rfind('('), after_at.rfind(')'))
            {
                if close > open {
                    &after_at[open + 1..close]
                } else {
                    after_at
                }
            } else {
                after_at
            };
            if let Some((file, line_no, col)) = parse_file_line_col(loc.trim()) {
                return Some(DiagnosticEntry {
                    file,
                    line: line_no,
                    column: col,
                    severity: DiagnosticSeverity::Error,
                    code: None,
                    message: msg.to_string(),
                    tool: DiagnosticTool::Vitest,
                });
            }
        }
    }

    None
}

fn try_parse_generic_colon_line(
    line: &str,
    default_tool: DiagnosticTool,
) -> Option<DiagnosticEntry> {
    let (file_raw, line_no, col, rest) = split_leading_file_line_col_and_msg(line)?;
    if rest.is_empty() {
        return None;
    }

    let rest_clean = rest.trim_start_matches('-').trim_start();
    let (severity, message) = if let Some(m) = strip_severity_prefix(rest_clean, "error") {
        (DiagnosticSeverity::Error, m)
    } else if let Some(m) = strip_severity_prefix(rest_clean, "warning")
        .or_else(|| strip_severity_prefix(rest_clean, "warn"))
    {
        (DiagnosticSeverity::Warning, m)
    } else if let Some(m) = strip_severity_prefix(rest_clean, "info") {
        (DiagnosticSeverity::Info, m)
    } else {
        (DiagnosticSeverity::Error, rest_clean)
    };

    if message.is_empty() {
        return None;
    }

    Some(DiagnosticEntry {
        file: normalize_file_path(file_raw),
        line: line_no,
        column: col,
        severity,
        code: None,
        message: message.to_string(),
        tool: default_tool,
    })
}

// ---------------------------------------------------------------------------
// Low-level parsing & normalization helpers
// ---------------------------------------------------------------------------

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
                continue;
            }
        }
        out.push(ch);
    }

    out
}

fn normalize_file_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_scheme = if let Some(after) = trimmed.strip_prefix("file://") {
        let bytes = after.as_bytes();
        // `file:///C:/path` -> `C:/path`; `file:///home/user` -> `/home/user`
        if bytes.len() >= 4
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && bytes[2] == b':'
            && (bytes[3] == b'/' || bytes[3] == b'\\')
        {
            &after[1..]
        } else {
            after
        }
    } else {
        trimmed
    };

    without_scheme.replace('\\', "/")
}

fn parse_comma_pair(s: &str) -> Option<(usize, usize)> {
    let (a, b) = s.split_once(',')?;
    let line = a.trim().parse::<usize>().ok()?;
    let col = b.trim().parse::<usize>().ok()?;
    Some((line, col))
}

fn parse_colon_pair(s: &str) -> Option<(usize, usize)> {
    let (a, b) = s.split_once(':')?;
    let line = a.trim().parse::<usize>().ok()?;
    let col = b.trim().parse::<usize>().ok()?;
    Some((line, col))
}

fn parse_file_line_col(token: &str) -> Option<(String, usize, usize)> {
    let last_colon = token.rfind(':')?;
    let col_str = &token[last_colon + 1..];
    let col = col_str.parse::<usize>().ok()?;
    let before_col = &token[..last_colon];

    let second_colon = before_col.rfind(':')?;
    let line_str = &before_col[second_colon + 1..];
    let line = line_str.parse::<usize>().ok()?;
    let file_part = &before_col[..second_colon];

    if file_part.is_empty() {
        return None;
    }

    Some((normalize_file_path(file_part), line, col))
}

/// Splits `<file>:<line>:<col>[: ]<message>` while preserving Windows drive letters (`C:/...`)
/// and `file:///` URI prefixes.
fn split_leading_file_line_col_and_msg(s: &str) -> Option<(&str, usize, usize, &str)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    // Skip `file://` scheme if present so its colon isn't mistaken for `:line`.
    if s.starts_with("file://") {
        i = 7;
    }

    while i < len {
        if bytes[i] == b':' {
            // Check if followed by `<digits>:<digits>` and then end-of-str, `:`, or whitespace.
            let line_start = i + 1;
            let mut j = line_start;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > line_start && j < len && bytes[j] == b':' {
                let col_start = j + 1;
                let mut k = col_start;
                while k < len && bytes[k].is_ascii_digit() {
                    k += 1;
                }
                if k > col_start {
                    let boundary_ok =
                        k == len || bytes[k] == b':' || bytes[k].is_ascii_whitespace();
                    if boundary_ok && i > 0 {
                        let file_part = s[..i].trim();
                        if !file_part.is_empty() && !file_part.contains("  ") {
                            if let (Ok(line_no), Ok(col)) = (
                                s[line_start..j].parse::<usize>(),
                                s[col_start..k].parse::<usize>(),
                            ) {
                                let after = &s[k..];
                                let msg = after.strip_prefix(':').unwrap_or(after).trim();
                                return Some((file_part, line_no, col, msg));
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }

    None
}

fn strip_prefix_ascii_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() < prefix.len() || !s.is_char_boundary(prefix.len()) {
        return None;
    }
    if s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn strip_severity_prefix<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    let rest = strip_prefix_ascii_ci(s, kw)?;
    if let Some(after_colon) = rest.strip_prefix(':') {
        return Some(after_colon.trim_start());
    }
    if rest.starts_with(char::is_whitespace) {
        return Some(rest.trim_start());
    }
    None
}

fn looks_like_rule_code(s: &str) -> bool {
    s.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/' | '@' | '.'))
        && (s.contains('-') || s.contains('/'))
}

fn looks_like_source_file_header(line: &str) -> bool {
    if line.contains("  ") || line.ends_with(':') {
        return false;
    }
    let lower = line.to_ascii_lowercase();
    const EXTS: &[&str] = &[
        ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".vue", ".svelte", ".rs",
        ".kt", ".kts", ".py",
    ];
    EXTS.iter().any(|ext| lower.ends_with(ext))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tsc_classic_and_pretty_diagnostics() {
        let output = "\
src/index.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
src/utils.ts:44:10 - warning TS6133: 'unused' is declared but its value is never read.
src/index.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
";

        let report = parse_diagnostics(output, Some(DiagnosticTool::Tsc));
        assert_eq!(report.diagnostics.len(), 2, "duplicate diagnostic should be deduplicated");
        assert_eq!(report.error_count, 1);
        assert_eq!(report.warning_count, 1);
        assert_eq!(report.by_file["src/index.ts"], 1);
        assert_eq!(report.by_code["TS2322"], 1);
        assert_eq!(report.by_code["TS6133"], 1);
        assert_eq!(report.diagnostics[0].line, 12);
        assert_eq!(report.diagnostics[0].column, 5);
        assert_eq!(report.diagnostics[0].tool, DiagnosticTool::Tsc);
    }

    #[test]
    fn parses_rustc_and_cargo_diagnostics_with_ansi() {
        let output = "\
\x1b[1;31merror[E0308]\x1b[0m: mismatched types
  --> crates/core/src/lib.rs:27:14
   |
27 |     let x: u32 = \"hi\";
   |                  ^^^^ expected `u32`, found `&str`

warning: unused variable: `tmp`
  --> crates/core/src/lib.rs:30:9
";

        let report = parse_diagnostics(output, Some(DiagnosticTool::Cargo));
        assert_eq!(report.diagnostics.len(), 2);
        assert_eq!(report.error_count, 1);
        assert_eq!(report.warning_count, 1);
        assert_eq!(report.by_file["crates/core/src/lib.rs"], 2);
        assert_eq!(report.by_code["E0308"], 1);
        assert_eq!(report.diagnostics[0].tool, DiagnosticTool::Cargo);
        assert_eq!(report.diagnostics[0].message, "mismatched types");
        assert_eq!(report.diagnostics[1].severity, DiagnosticSeverity::Warning);
        assert_eq!(report.diagnostics[1].code, None);
    }

    #[test]
    fn parses_eslint_stylish_and_unix_formats() {
        let output = "\
src/components/Button.tsx
  14:7   error    Unexpected any. Specify a different type  @typescript-eslint/no-explicit-any
  22:12  warning  'label' is defined but never used         no-unused-vars

src/legacy.js:5:3: Unexpected var, use let or const instead. [Error/no-var]
";

        let report = parse_diagnostics(output, Some(DiagnosticTool::Eslint));
        assert_eq!(report.diagnostics.len(), 3);
        assert_eq!(report.error_count, 2);
        assert_eq!(report.warning_count, 1);
        assert_eq!(report.by_file["src/components/Button.tsx"], 2);
        assert_eq!(report.by_file["src/legacy.js"], 1);
        assert_eq!(
            report.diagnostics[0].code.as_deref(),
            Some("@typescript-eslint/no-explicit-any")
        );
        assert_eq!(report.diagnostics[2].code.as_deref(), Some("no-var"));
    }

    #[test]
    fn parses_vitest_failure_locations() {
        let output = "\
FAIL  src/math.test.ts > adds numbers
AssertionError: expected 3 to deeply equal 4
 ❯ src/math.test.ts:18:19
";

        let report = parse_diagnostics(output, Some(DiagnosticTool::Vitest));
        assert_eq!(report.diagnostics.len(), 1);
        assert_eq!(report.error_count, 1);
        assert_eq!(report.diagnostics[0].file, "src/math.test.ts");
        assert_eq!(report.diagnostics[0].line, 18);
        assert_eq!(report.diagnostics[0].column, 19);
        assert_eq!(
            report.diagnostics[0].message,
            "AssertionError: expected 3 to deeply equal 4"
        );
        assert_eq!(report.diagnostics[0].tool, DiagnosticTool::Vitest);
    }

    #[test]
    fn parses_kotlinc_and_gradle_uri_and_classic_formats() {
        let output = "\
e: file:///C:/Users/dev/app/Main.kt:42:13 Unresolved reference: foo
w: file:///home/dev/app/Util.kt:10:5 Parameter 'x' is never used
e: app/Legacy.kt: (7, 2): Expecting a top level declaration
";

        let report = parse_diagnostics(output, Some(DiagnosticTool::Gradle));
        assert_eq!(report.diagnostics.len(), 3);
        assert_eq!(report.error_count, 2);
        assert_eq!(report.warning_count, 1);
        assert_eq!(report.diagnostics[0].file, "C:/Users/dev/app/Main.kt");
        assert_eq!(report.diagnostics[0].line, 42);
        assert_eq!(report.diagnostics[0].column, 13);
        assert_eq!(report.diagnostics[1].file, "/home/dev/app/Util.kt");
        assert_eq!(report.diagnostics[2].file, "app/Legacy.kt");
        assert_eq!(report.diagnostics[2].line, 7);
        assert_eq!(report.diagnostics[2].column, 2);
    }

    #[test]
    fn auto_detects_mixed_multi_tool_output() {
        let output = "\
src/web.ts(3,1): error TS1005: ';' expected.
error[E0425]: cannot find value `x` in this scope
 --> src/main.rs:9:5
e: file:///src/App.kt:11:2 Unresolved reference: bar
";

        let report = parse_diagnostics(output, None);
        assert_eq!(report.diagnostics.len(), 3);
        assert_eq!(report.error_count, 3);
        assert_eq!(report.diagnostics[0].tool, DiagnosticTool::Tsc);
        assert_eq!(report.diagnostics[1].tool, DiagnosticTool::Rustc);
        assert_eq!(report.diagnostics[2].tool, DiagnosticTool::Kotlinc);
    }
}
