//! Interactive hunk-level unified diff parser, selective hunk/line patch builder,
//! in-memory patch applier, and exact patch inverter.
//!
//! Pure Rust with zero external dependencies beyond `std`, matching `oxed-git`
//! conventions (plain derives + camelCase `to_json()` helpers).

use std::collections::BTreeSet;
use std::fmt::Write as _;

/// Classification of a single line inside a unified diff hunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HunkLineKind {
    Context,
    Addition,
    Deletion,
    NoNewline,
}

impl HunkLineKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Context => "context",
            Self::Addition => "addition",
            Self::Deletion => "deletion",
            Self::NoNewline => "no_newline",
        }
    }
}

/// A single line inside a `PatchHunk` with 1-based old/new line numbers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HunkLine {
    pub kind: HunkLineKind,
    pub content: String,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
}

/// A parsed unified diff hunk (`@@ -a,b +c,d @@`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchHunk {
    pub index: usize,
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub section_header: Option<String>,
    pub lines: Vec<HunkLine>,
}

impl PatchHunk {
    /// Renders the canonical unified diff hunk header (`@@ -a,b +c,d @@`).
    pub fn header(&self) -> String {
        match &self.section_header {
            Some(sec) if !sec.is_empty() => format!(
                "@@ -{},{} +{},{} @@ {}",
                self.old_start, self.old_count, self.new_start, self.new_count, sec
            ),
            _ => format!(
                "@@ -{},{} +{},{} @@",
                self.old_start, self.old_count, self.new_start, self.new_count
            ),
        }
    }

    /// Number of added lines in this hunk.
    pub fn additions(&self) -> usize {
        self.lines
            .iter()
            .filter(|l| l.kind == HunkLineKind::Addition)
            .count()
    }

    /// Number of deleted lines in this hunk.
    pub fn deletions(&self) -> usize {
        self.lines
            .iter()
            .filter(|l| l.kind == HunkLineKind::Deletion)
            .count()
    }
}

/// A single file entry inside a multi-file unified diff.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchFile {
    pub old_path: String,
    pub new_path: String,
    pub diff_header: Vec<String>,
    pub is_binary: bool,
    pub hunks: Vec<PatchHunk>,
}

impl PatchFile {
    /// Returns the normalized repository-relative path for this file (stripping `a/` or `b/`).
    pub fn display_path(&self) -> String {
        let candidate = if self.new_path != "/dev/null" && !self.new_path.is_empty() {
            &self.new_path
        } else {
            &self.old_path
        };
        strip_git_prefix(candidate)
    }

    /// Renders this file's unified diff back to standard patch text.
    pub fn render(&self) -> String {
        let mut out = String::new();
        for header_line in &self.diff_header {
            out.push_str(header_line);
            out.push('\n');
        }
        if self.is_binary {
            return out;
        }
        if !self.old_path.is_empty() || !self.new_path.is_empty() {
            let _ = writeln!(out, "--- {}", self.old_path);
            let _ = writeln!(out, "+++ {}", self.new_path);
        }
        for hunk in &self.hunks {
            out.push_str(&hunk.header());
            out.push('\n');
            for line in &hunk.lines {
                match line.kind {
                    HunkLineKind::Context => {
                        out.push(' ');
                        out.push_str(&line.content);
                        out.push('\n');
                    }
                    HunkLineKind::Addition => {
                        out.push('+');
                        out.push_str(&line.content);
                        out.push('\n');
                    }
                    HunkLineKind::Deletion => {
                        out.push('-');
                        out.push_str(&line.content);
                        out.push('\n');
                    }
                    HunkLineKind::NoNewline => {
                        out.push_str(&line.content);
                        out.push('\n');
                    }
                }
            }
        }
        out
    }

    /// Serializes this `PatchFile` into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(256);
        push_patch_file_json(&mut out, self);
        out
    }
}

/// Parsed representation of a multi-file unified diff patch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnifiedPatch {
    pub files: Vec<PatchFile>,
}

impl UnifiedPatch {
    /// Renders all files in this patch back into unified diff text.
    pub fn render(&self) -> String {
        let mut out = String::new();
        for file in &self.files {
            out.push_str(&file.render());
        }
        out
    }

    /// Serializes this `UnifiedPatch` into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(512);
        out.push_str("{\"files\":[");
        for (idx, file) in self.files.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            push_patch_file_json(&mut out, file);
        }
        out.push_str("]}");
        out
    }
}

/// Parses a single- or multi-file unified diff (standard `diff -u` or `git diff`)
/// into structured `PatchFile`, `PatchHunk`, and `HunkLine` records.
pub fn parse_unified_patch(patch: &str) -> Result<UnifiedPatch, String> {
    let normalized = patch.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut files = Vec::new();
    let mut i = 0usize;

    while i < lines.len() {
        let line = lines[i];
        if line.is_empty() {
            i += 1;
            continue;
        }

        let mut diff_header = Vec::new();
        let mut old_path = String::new();
        let mut new_path = String::new();
        let mut is_binary = false;

        if line.starts_with("diff --git ") {
            if let Some((a, b)) = parse_diff_git_paths(line) {
                old_path = a;
                new_path = b;
            }
            diff_header.push(line.to_string());
            i += 1;

            while i < lines.len() {
                let cur = lines[i];
                if cur.starts_with("diff --git ") || cur.starts_with("--- ") {
                    break;
                }
                if cur.starts_with("Binary files ") || cur == "GIT binary patch" {
                    is_binary = true;
                    diff_header.push(cur.to_string());
                    i += 1;
                    while i < lines.len() && !lines[i].starts_with("diff --git ") {
                        diff_header.push(lines[i].to_string());
                        i += 1;
                    }
                    break;
                }
                diff_header.push(cur.to_string());
                i += 1;
            }

            if is_binary {
                files.push(PatchFile {
                    old_path,
                    new_path,
                    diff_header,
                    is_binary: true,
                    hunks: Vec::new(),
                });
                continue;
            }
        }

        if i < lines.len() && lines[i].starts_with("--- ") {
            old_path = parse_file_header_path(lines[i], "--- ");
            i += 1;
            if i >= lines.len() || !lines[i].starts_with("+++ ") {
                return Err(format!(
                    "Malformed unified patch: expected `+++ ` after `--- {old_path}`"
                ));
            }
            new_path = parse_file_header_path(lines[i], "+++ ");
            i += 1;
        } else if !diff_header.is_empty() {
            // Mode-only or empty rename/creation diff without hunks.
            files.push(PatchFile {
                old_path,
                new_path,
                diff_header,
                is_binary: false,
                hunks: Vec::new(),
            });
            continue;
        } else {
            return Err(format!(
                "Unexpected line {} outside file header: `{}`",
                i + 1,
                line
            ));
        }

        let mut hunks = Vec::new();
        while i < lines.len() && lines[i].starts_with("@@ ") {
            let (old_start, old_count, new_start, new_count, section_header) =
                parse_hunk_header(lines[i])?;
            i += 1;

            let mut old_rem = old_count;
            let mut new_rem = new_count;
            let mut cur_old = old_start;
            let mut cur_new = new_start;
            let mut hunk_lines = Vec::new();

            while i < lines.len() {
                let cur = lines[i];
                if old_rem == 0 && new_rem == 0 {
                    if cur.starts_with('\\') {
                        hunk_lines.push(HunkLine {
                            kind: HunkLineKind::NoNewline,
                            content: cur.to_string(),
                            old_line: None,
                            new_line: None,
                        });
                        i += 1;
                        continue;
                    }
                    break;
                }

                if let Some(rest) = cur.strip_prefix(' ') {
                    if old_rem == 0 || new_rem == 0 {
                        return Err(format!("Unexpected context line at line {}", i + 1));
                    }
                    hunk_lines.push(HunkLine {
                        kind: HunkLineKind::Context,
                        content: rest.to_string(),
                        old_line: Some(cur_old),
                        new_line: Some(cur_new),
                    });
                    old_rem -= 1;
                    new_rem -= 1;
                    cur_old += 1;
                    cur_new += 1;
                    i += 1;
                } else if let Some(rest) = cur.strip_prefix('-') {
                    if old_rem == 0 {
                        return Err(format!("Unexpected deletion line at line {}", i + 1));
                    }
                    hunk_lines.push(HunkLine {
                        kind: HunkLineKind::Deletion,
                        content: rest.to_string(),
                        old_line: Some(cur_old),
                        new_line: None,
                    });
                    old_rem -= 1;
                    cur_old += 1;
                    i += 1;
                } else if let Some(rest) = cur.strip_prefix('+') {
                    if new_rem == 0 {
                        return Err(format!("Unexpected addition line at line {}", i + 1));
                    }
                    hunk_lines.push(HunkLine {
                        kind: HunkLineKind::Addition,
                        content: rest.to_string(),
                        old_line: None,
                        new_line: Some(cur_new),
                    });
                    new_rem -= 1;
                    cur_new += 1;
                    i += 1;
                } else if cur.starts_with('\\') {
                    hunk_lines.push(HunkLine {
                        kind: HunkLineKind::NoNewline,
                        content: cur.to_string(),
                        old_line: None,
                        new_line: None,
                    });
                    i += 1;
                } else if cur.is_empty() && old_rem > 0 && new_rem > 0 {
                    // Some editors strip trailing space on blank context lines.
                    hunk_lines.push(HunkLine {
                        kind: HunkLineKind::Context,
                        content: String::new(),
                        old_line: Some(cur_old),
                        new_line: Some(cur_new),
                    });
                    old_rem -= 1;
                    new_rem -= 1;
                    cur_old += 1;
                    cur_new += 1;
                    i += 1;
                } else {
                    return Err(format!(
                        "Malformed hunk line at line {}: `{}`",
                        i + 1,
                        cur
                    ));
                }
            }

            if old_rem != 0 || new_rem != 0 {
                return Err(format!(
                    "Truncated hunk in `{}`: remaining old={}, new={}",
                    new_path, old_rem, new_rem
                ));
            }

            let hunk_index = hunks.len();
            hunks.push(PatchHunk {
                index: hunk_index,
                old_start,
                old_count,
                new_start,
                new_count,
                section_header,
                lines: hunk_lines,
            });
        }

        files.push(PatchFile {
            old_path,
            new_path,
            diff_header,
            is_binary: false,
            hunks,
        });
    }

    Ok(UnifiedPatch { files })
}

/// Selects a subset of hunks (by 0-based index) for `file_path` and recalculates
/// `@@ -a,b +c,d @@` headers and line numbers so the resulting patch applies cleanly
/// to the original file.
pub fn select_hunks(
    patch: &UnifiedPatch,
    file_path: &str,
    selected_hunk_indices: &[usize],
) -> Result<UnifiedPatch, String> {
    let target = find_patch_file(patch, file_path)?;
    if selected_hunk_indices.is_empty() {
        return Ok(UnifiedPatch { files: Vec::new() });
    }

    let mut unique_indices = BTreeSet::new();
    for &idx in selected_hunk_indices {
        if idx >= target.hunks.len() {
            return Err(format!(
                "Hunk index {idx} out of bounds for `{}` (total hunks: {})",
                target.display_path(),
                target.hunks.len()
            ));
        }
        unique_indices.insert(idx);
    }

    let mut cumulative_delta: isize = 0;
    let mut selected = Vec::with_capacity(unique_indices.len());

    for (new_idx, orig_idx) in unique_indices.into_iter().enumerate() {
        let orig_hunk = &target.hunks[orig_idx];
        let rebuilt = rebuild_hunk(
            new_idx,
            orig_hunk.old_start,
            cumulative_delta,
            orig_hunk.section_header.clone(),
            orig_hunk.lines.clone(),
        );
        cumulative_delta += rebuilt.new_count as isize - rebuilt.old_count as isize;
        selected.push(rebuilt);
    }

    Ok(UnifiedPatch {
        files: vec![PatchFile {
            old_path: target.old_path.clone(),
            new_path: target.new_path.clone(),
            diff_header: target.diff_header.clone(),
            is_binary: target.is_binary,
            hunks: selected,
        }],
    })
}

/// Selects individual changed lines (`Addition` / `Deletion`, by 0-based index in `hunk.lines`)
/// within a single hunk of `file_path`.
///
/// - Context lines are preserved.
/// - Selected additions are kept; unselected additions are omitted.
/// - Selected deletions are kept; unselected deletions become context lines.
/// - Recalculates `@@ -a,b +c,d @@` counts and line numbers accurately.
pub fn select_hunk_lines(
    patch: &UnifiedPatch,
    file_path: &str,
    hunk_index: usize,
    selected_line_indices: &[usize],
) -> Result<UnifiedPatch, String> {
    let target = find_patch_file(patch, file_path)?;
    let hunk = target.hunks.get(hunk_index).ok_or_else(|| {
        format!(
            "Hunk index {hunk_index} out of bounds for `{}` (total hunks: {})",
            target.display_path(),
            target.hunks.len()
        )
    })?;

    let mut chosen = BTreeSet::new();
    for &idx in selected_line_indices {
        if idx >= hunk.lines.len() {
            return Err(format!(
                "Line index {idx} out of bounds for hunk {hunk_index} (total lines: {})",
                hunk.lines.len()
            ));
        }
        chosen.insert(idx);
    }

    let mut new_lines = Vec::with_capacity(hunk.lines.len());
    let mut kept_prev = false;
    let mut has_any_change = false;

    for (idx, line) in hunk.lines.iter().enumerate() {
        match line.kind {
            HunkLineKind::Context => {
                new_lines.push(line.clone());
                kept_prev = true;
            }
            HunkLineKind::Addition => {
                if chosen.contains(&idx) {
                    new_lines.push(line.clone());
                    kept_prev = true;
                    has_any_change = true;
                } else {
                    kept_prev = false;
                }
            }
            HunkLineKind::Deletion => {
                if chosen.contains(&idx) {
                    new_lines.push(line.clone());
                    has_any_change = true;
                } else {
                    new_lines.push(HunkLine {
                        kind: HunkLineKind::Context,
                        content: line.content.clone(),
                        old_line: line.old_line,
                        new_line: None,
                    });
                }
                kept_prev = true;
            }
            HunkLineKind::NoNewline => {
                if kept_prev {
                    new_lines.push(line.clone());
                }
            }
        }
    }

    if !has_any_change {
        return Ok(UnifiedPatch { files: Vec::new() });
    }

    let rebuilt = rebuild_hunk(
        0,
        hunk.old_start,
        0,
        hunk.section_header.clone(),
        new_lines,
    );

    Ok(UnifiedPatch {
        files: vec![PatchFile {
            old_path: target.old_path.clone(),
            new_path: target.new_path.clone(),
            diff_header: target.diff_header.clone(),
            is_binary: target.is_binary,
            hunks: vec![rebuilt],
        }],
    })
}

/// Generates the exact inverse (revert) patch for a multi-file `UnifiedPatch`.
///
/// Swaps old/new paths, extended git headers, hunk start/count pairs, and
/// converts additions to deletions (and vice versa) while preserving canonical
/// deletion-before-addition ordering within each change block.
pub fn invert_unified_patch(patch: &UnifiedPatch) -> UnifiedPatch {
    let files = patch
        .files
        .iter()
        .map(|file| {
            let (inv_old_path, inv_new_path) = swap_patch_paths(&file.old_path, &file.new_path);
            let inv_header = file
                .diff_header
                .iter()
                .map(|line| invert_diff_header_line(line))
                .collect();

            let inv_hunks = file
                .hunks
                .iter()
                .map(|hunk| {
                    let inv_lines = invert_hunk_lines(&hunk.lines);
                    PatchHunk {
                        index: hunk.index,
                        old_start: hunk.new_start,
                        old_count: hunk.new_count,
                        new_start: hunk.old_start,
                        new_count: hunk.old_count,
                        section_header: hunk.section_header.clone(),
                        lines: inv_lines,
                    }
                })
                .collect();

            PatchFile {
                old_path: inv_old_path,
                new_path: inv_new_path,
                diff_header: inv_header,
                is_binary: file.is_binary,
                hunks: inv_hunks,
            }
        })
        .collect();

    UnifiedPatch { files }
}

/// Applies a single `PatchFile` in-memory to `original` text, validating context
/// and deleted lines. Useful for previewing partial staging and verifying patch roundtrips.
pub fn apply_unified_patch_to_text(
    original: &str,
    file_patch: &PatchFile,
) -> Result<String, String> {
    if file_patch.is_binary {
        return Err("Cannot apply binary patch as text".to_string());
    }

    let orig_trailing_nl = original.ends_with('\n');
    let orig_lines: Vec<String> = if original.is_empty() {
        Vec::new()
    } else {
        original.lines().map(str::to_string).collect()
    };

    let mut out_lines: Vec<String> = Vec::with_capacity(orig_lines.len());
    let mut cursor = 0usize;
    let mut out_trailing_nl = if orig_lines.is_empty() {
        true
    } else {
        orig_trailing_nl
    };

    for hunk in &file_patch.hunks {
        let target = if hunk.old_start == 0 {
            0
        } else {
            hunk.old_start - 1
        };
        if target < cursor || target > orig_lines.len() {
            return Err(format!(
                "Hunk {} start line {} out of range (cursor={}, total_lines={})",
                hunk.index,
                hunk.old_start,
                cursor,
                orig_lines.len()
            ));
        }

        out_lines.extend_from_slice(&orig_lines[cursor..target]);
        cursor = target;

        let mut prev_kind: Option<HunkLineKind> = None;
        for (l_idx, line) in hunk.lines.iter().enumerate() {
            match line.kind {
                HunkLineKind::Context => {
                    let Some(actual) = orig_lines.get(cursor) else {
                        return Err(format!(
                            "Hunk {} context mismatch at line {}: unexpected EOF",
                            hunk.index,
                            cursor + 1
                        ));
                    };
                    if actual != &line.content {
                        return Err(format!(
                            "Hunk {} context mismatch at line {}: expected `{}`, found `{}`",
                            hunk.index,
                            cursor + 1,
                            line.content,
                            actual
                        ));
                    }
                    out_lines.push(actual.clone());
                    cursor += 1;
                    prev_kind = Some(HunkLineKind::Context);
                }
                HunkLineKind::Deletion => {
                    let Some(actual) = orig_lines.get(cursor) else {
                        return Err(format!(
                            "Hunk {} deletion mismatch at line {}: unexpected EOF",
                            hunk.index,
                            cursor + 1
                        ));
                    };
                    if actual != &line.content {
                        return Err(format!(
                            "Hunk {} deletion mismatch at line {}: expected `{}`, found `{}`",
                            hunk.index,
                            cursor + 1,
                            line.content,
                            actual
                        ));
                    }
                    cursor += 1;
                    prev_kind = Some(HunkLineKind::Deletion);
                }
                HunkLineKind::Addition => {
                    out_lines.push(line.content.clone());
                    let next_is_no_nl = hunk
                        .lines
                        .get(l_idx + 1)
                        .is_some_and(|n| n.kind == HunkLineKind::NoNewline);
                    if next_is_no_nl {
                        out_trailing_nl = false;
                    } else if cursor == orig_lines.len() {
                        out_trailing_nl = true;
                    }
                    prev_kind = Some(HunkLineKind::Addition);
                }
                HunkLineKind::NoNewline => {
                    if matches!(prev_kind, Some(HunkLineKind::Context | HunkLineKind::Addition)) {
                        out_trailing_nl = false;
                    }
                }
            }
        }
    }

    if cursor < orig_lines.len() {
        out_lines.extend_from_slice(&orig_lines[cursor..]);
    }

    if out_lines.is_empty() {
        return Ok(String::new());
    }

    let mut result = out_lines.join("\n");
    if out_trailing_nl {
        result.push('\n');
    }
    Ok(result)
}

fn find_patch_file<'a>(patch: &'a UnifiedPatch, file_path: &str) -> Result<&'a PatchFile, String> {
    let needle = normalize_lookup_path(file_path);
    patch
        .files
        .iter()
        .find(|f| {
            f.display_path() == needle
                || normalize_lookup_path(&f.new_path) == needle
                || normalize_lookup_path(&f.old_path) == needle
        })
        .ok_or_else(|| format!("File `{file_path}` not found in patch"))
}

fn normalize_lookup_path(path: &str) -> String {
    let slash = path.replace('\\', "/");
    strip_git_prefix(slash.trim_start_matches("./"))
}

fn strip_git_prefix(path: &str) -> String {
    path.strip_prefix("a/")
        .or_else(|| path.strip_prefix("b/"))
        .unwrap_or(path)
        .to_string()
}

fn parse_diff_git_paths(line: &str) -> Option<(String, String)> {
    let rest = line.strip_prefix("diff --git ")?;
    let mut parts = rest.splitn(2, ' ');
    let a = parts.next()?.trim().to_string();
    let b = parts.next()?.trim().to_string();
    if a.is_empty() || b.is_empty() {
        None
    } else {
        Some((a, b))
    }
}

fn parse_file_header_path(line: &str, prefix: &str) -> String {
    let rest = line.strip_prefix(prefix).unwrap_or(line);
    // Unified diffs may append a tab + timestamp after the path.
    rest.split('\t').next().unwrap_or(rest).trim().to_string()
}

fn parse_hunk_header(
    line: &str,
) -> Result<(usize, usize, usize, usize, Option<String>), String> {
    let after_open = line
        .strip_prefix("@@ ")
        .ok_or_else(|| format!("Invalid hunk header: `{line}`"))?;
    let close_idx = after_open
        .find(" @@")
        .ok_or_else(|| format!("Missing closing `@@` in hunk header: `{line}`"))?;
    let range_part = after_open[..close_idx].trim();
    let trailing = after_open[close_idx + 3..].trim();
    let section_header = if trailing.is_empty() {
        None
    } else {
        Some(trailing.to_string())
    };

    let mut parts = range_part.split_whitespace();
    let old_part = parts
        .next()
        .and_then(|s| s.strip_prefix('-'))
        .ok_or_else(|| format!("Missing old range in hunk header: `{line}`"))?;
    let new_part = parts
        .next()
        .and_then(|s| s.strip_prefix('+'))
        .ok_or_else(|| format!("Missing new range in hunk header: `{line}`"))?;

    let (old_start, old_count) = parse_range_pair(old_part, line)?;
    let (new_start, new_count) = parse_range_pair(new_part, line)?;

    Ok((old_start, old_count, new_start, new_count, section_header))
}

fn parse_range_pair(spec: &str, full_header: &str) -> Result<(usize, usize), String> {
    if let Some((start_s, count_s)) = spec.split_once(',') {
        let start = start_s
            .parse::<usize>()
            .map_err(|_| format!("Invalid range start in `{full_header}`"))?;
        let count = count_s
            .parse::<usize>()
            .map_err(|_| format!("Invalid range count in `{full_header}`"))?;
        Ok((start, count))
    } else {
        let start = spec
            .parse::<usize>()
            .map_err(|_| format!("Invalid range start in `{full_header}`"))?;
        Ok((start, 1))
    }
}

fn rebuild_hunk(
    index: usize,
    old_start: usize,
    cumulative_delta: isize,
    section_header: Option<String>,
    mut lines: Vec<HunkLine>,
) -> PatchHunk {
    let old_count = lines
        .iter()
        .filter(|l| matches!(l.kind, HunkLineKind::Context | HunkLineKind::Deletion))
        .count();
    let new_count = lines
        .iter()
        .filter(|l| matches!(l.kind, HunkLineKind::Context | HunkLineKind::Addition))
        .count();

    let new_start = if new_count == 0 {
        if old_start == 0 {
            0
        } else {
            (old_start as isize + cumulative_delta - 1).max(0) as usize
        }
    } else if old_start == 0 {
        1
    } else {
        (old_start as isize + cumulative_delta).max(1) as usize
    };

    let mut cur_old = old_start;
    let mut cur_new = new_start;
    for line in &mut lines {
        match line.kind {
            HunkLineKind::Context => {
                line.old_line = Some(cur_old);
                line.new_line = Some(cur_new);
                cur_old += 1;
                cur_new += 1;
            }
            HunkLineKind::Deletion => {
                line.old_line = Some(cur_old);
                line.new_line = None;
                cur_old += 1;
            }
            HunkLineKind::Addition => {
                line.old_line = None;
                line.new_line = Some(cur_new);
                cur_new += 1;
            }
            HunkLineKind::NoNewline => {
                line.old_line = None;
                line.new_line = None;
            }
        }
    }

    PatchHunk {
        index,
        old_start,
        old_count,
        new_start,
        new_count,
        section_header,
        lines,
    }
}

fn swap_patch_paths(old_path: &str, new_path: &str) -> (String, String) {
    let inv_old = if new_path == "/dev/null" {
        "/dev/null".to_string()
    } else if let Some(rest) = new_path.strip_prefix("b/") {
        format!("a/{rest}")
    } else {
        new_path.to_string()
    };

    let inv_new = if old_path == "/dev/null" {
        "/dev/null".to_string()
    } else if let Some(rest) = old_path.strip_prefix("a/") {
        format!("b/{rest}")
    } else {
        old_path.to_string()
    };

    (inv_old, inv_new)
}

fn invert_diff_header_line(line: &str) -> String {
    if let Some((a, b)) = parse_diff_git_paths(line) {
        let (inv_a, inv_b) = swap_patch_paths(&a, &b);
        return format!("diff --git {inv_a} {inv_b}");
    }
    if let Some(rest) = line.strip_prefix("new file mode ") {
        return format!("deleted file mode {rest}");
    }
    if let Some(rest) = line.strip_prefix("deleted file mode ") {
        return format!("new file mode {rest}");
    }
    if let Some(rest) = line.strip_prefix("old mode ") {
        return format!("new mode {rest}");
    }
    if let Some(rest) = line.strip_prefix("new mode ") {
        return format!("old mode {rest}");
    }
    if let Some(rest) = line.strip_prefix("rename from ") {
        return format!("rename to {rest}");
    }
    if let Some(rest) = line.strip_prefix("rename to ") {
        return format!("rename from {rest}");
    }
    if let Some(rest) = line.strip_prefix("index ") {
        let mut parts = rest.splitn(2, ' ');
        if let Some(range) = parts.next() {
            if let Some((lhs, rhs)) = range.split_once("..") {
                return match parts.next() {
                    Some(mode) => format!("index {rhs}..{lhs} {mode}"),
                    None => format!("index {rhs}..{lhs}"),
                };
            }
        }
    }
    line.to_string()
}

fn invert_hunk_lines(lines: &[HunkLine]) -> Vec<HunkLine> {
    let mut result = Vec::with_capacity(lines.len());
    let mut i = 0usize;

    while i < lines.len() {
        if lines[i].kind == HunkLineKind::Context {
            let l = &lines[i];
            result.push(HunkLine {
                kind: HunkLineKind::Context,
                content: l.content.clone(),
                old_line: l.new_line,
                new_line: l.old_line,
            });
            i += 1;
            if i < lines.len() && lines[i].kind == HunkLineKind::NoNewline {
                result.push(lines[i].clone());
                i += 1;
            }
            continue;
        }

        // Collect a contiguous change block and emit inverted deletions before inverted additions.
        let mut inv_deletions: Vec<HunkLine> = Vec::new();
        let mut inv_additions: Vec<HunkLine> = Vec::new();

        while i < lines.len() && lines[i].kind != HunkLineKind::Context {
            let l = &lines[i];
            match l.kind {
                HunkLineKind::Addition => {
                    inv_deletions.push(HunkLine {
                        kind: HunkLineKind::Deletion,
                        content: l.content.clone(),
                        old_line: l.new_line,
                        new_line: None,
                    });
                    i += 1;
                    if i < lines.len() && lines[i].kind == HunkLineKind::NoNewline {
                        inv_deletions.push(lines[i].clone());
                        i += 1;
                    }
                }
                HunkLineKind::Deletion => {
                    inv_additions.push(HunkLine {
                        kind: HunkLineKind::Addition,
                        content: l.content.clone(),
                        old_line: None,
                        new_line: l.old_line,
                    });
                    i += 1;
                    if i < lines.len() && lines[i].kind == HunkLineKind::NoNewline {
                        inv_additions.push(lines[i].clone());
                        i += 1;
                    }
                }
                HunkLineKind::NoNewline => {
                    inv_additions.push(l.clone());
                    i += 1;
                }
                HunkLineKind::Context => break,
            }
        }

        result.extend(inv_deletions);
        result.extend(inv_additions);
    }

    result
}

fn push_patch_file_json(out: &mut String, file: &PatchFile) {
    out.push('{');
    out.push_str("\"oldPath\":");
    push_json_str(out, &file.old_path);
    out.push_str(",\"newPath\":");
    push_json_str(out, &file.new_path);
    out.push_str(",\"displayPath\":");
    push_json_str(out, &file.display_path());
    let _ = write!(out, ",\"isBinary\":{}", file.is_binary);
    out.push_str(",\"hunks\":[");
    for (idx, hunk) in file.hunks.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push('{');
        let _ = write!(
            out,
            "\"index\":{},\"oldStart\":{},\"oldCount\":{},\"newStart\":{},\"newCount\":{},\"additions\":{},\"deletions\":{}",
            hunk.index,
            hunk.old_start,
            hunk.old_count,
            hunk.new_start,
            hunk.new_count,
            hunk.additions(),
            hunk.deletions()
        );
        out.push_str(",\"header\":");
        push_json_str(out, &hunk.header());
        out.push_str(",\"lines\":[");
        for (l_idx, line) in hunk.lines.iter().enumerate() {
            if l_idx > 0 {
                out.push(',');
            }
            out.push('{');
            out.push_str("\"kind\":");
            push_json_str(out, line.kind.as_str());
            out.push_str(",\"content\":");
            push_json_str(out, &line.content);
            out.push_str(",\"oldLine\":");
            match line.old_line {
                Some(n) => {
                    let _ = write!(out, "{n}");
                }
                None => out.push_str("null"),
            }
            out.push_str(",\"newLine\":");
            match line.new_line {
                Some(n) => {
                    let _ = write!(out, "{n}");
                }
                None => out.push_str("null"),
            }
            out.push('}');
        }
        out.push_str("]}");
    }
    out.push_str("]}");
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

    const MULTI_HUNK_ORIGINAL: &str = "\
line 1
line 2
line 3
line 4
line 5
line 6
line 7
line 8
line 9
line 10
line 11
line 12
";

    const MULTI_HUNK_PATCH: &str = "\
diff --git a/src/demo.txt b/src/demo.txt
index 1111111..2222222 100644
--- a/src/demo.txt
+++ b/src/demo.txt
@@ -1,4 +1,6 @@
 line 1
+inserted A
+inserted B
 line 2
 line 3
 line 4
@@ -9,4 +11,4 @@
 line 9
-line 10
+LINE TEN
 line 11
 line 12
";

    #[test]
    fn parses_multi_file_unified_patch_and_renders_identically() {
        let two_file_patch = format!(
            "{MULTI_HUNK_PATCH}diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,2 +1,3 @@\n # Title\n+Subtitle\n Body\n"
        );
        let parsed = parse_unified_patch(&two_file_patch).unwrap();
        assert_eq!(parsed.files.len(), 2);
        assert_eq!(parsed.files[0].display_path(), "src/demo.txt");
        assert_eq!(parsed.files[0].hunks.len(), 2);
        assert_eq!(parsed.files[0].hunks[0].additions(), 2);
        assert_eq!(parsed.files[0].hunks[0].deletions(), 0);
        assert_eq!(parsed.files[0].hunks[1].additions(), 1);
        assert_eq!(parsed.files[0].hunks[1].deletions(), 1);
        assert_eq!(parsed.files[1].display_path(), "README.md");
        assert_eq!(parsed.render(), two_file_patch);

        let json = parsed.to_json();
        assert!(json.contains("\"displayPath\":\"src/demo.txt\""));
        assert!(json.contains("\"oldStart\":9"));
    }

    #[test]
    fn selects_hunk_subset_and_recalculates_headers_accurately() {
        let parsed = parse_unified_patch(MULTI_HUNK_PATCH).unwrap();

        // Select ONLY the second hunk (index 1). Because hunk 0 (+2 lines) was omitted,
        // hunk 1's new_start must shift from 11 back to 9 (`@@ -9,4 +9,4 @@`).
        let only_second = select_hunks(&parsed, "src/demo.txt", &[1]).unwrap();
        assert_eq!(only_second.files.len(), 1);
        let hunk = &only_second.files[0].hunks[0];
        assert_eq!(hunk.index, 0);
        assert_eq!(hunk.old_start, 9);
        assert_eq!(hunk.old_count, 4);
        assert_eq!(hunk.new_start, 9);
        assert_eq!(hunk.new_count, 4);
        assert_eq!(hunk.header(), "@@ -9,4 +9,4 @@");

        // Verify the recalculated partial patch applies cleanly to the original text.
        let applied = apply_unified_patch_to_text(MULTI_HUNK_ORIGINAL, &only_second.files[0]).unwrap();
        assert!(applied.contains("LINE TEN\n"));
        assert!(!applied.contains("inserted A\n"));
        assert_eq!(applied.lines().count(), 12);

        // Selecting out-of-bounds hunk fails cleanly.
        assert!(select_hunks(&parsed, "src/demo.txt", &[5]).is_err());
    }

    #[test]
    fn selects_individual_hunk_lines_with_exact_header_recalculation() {
        let parsed = parse_unified_patch(MULTI_HUNK_PATCH).unwrap();

        // In hunk 0, lines are: [0: " line 1", 1: "+inserted A", 2: "+inserted B", 3..5: context].
        // Select only line 1 ("+inserted A").
        let partial_add = select_hunk_lines(&parsed, "src/demo.txt", 0, &[1]).unwrap();
        let hunk = &partial_add.files[0].hunks[0];
        assert_eq!(hunk.header(), "@@ -1,4 +1,5 @@");
        let applied = apply_unified_patch_to_text(MULTI_HUNK_ORIGINAL, &partial_add.files[0]).unwrap();
        assert!(applied.contains("inserted A\n"));
        assert!(!applied.contains("inserted B\n"));
        assert_eq!(applied.lines().count(), 13);

        // In hunk 1, lines are: [0: " line 9", 1: "-line 10", 2: "+LINE TEN", 3: " line 11", 4: " line 12"].
        // Select ONLY the addition (index 2), leaving "-line 10" unselected so it becomes context!
        let keep_old_and_add_new = select_hunk_lines(&parsed, "src/demo.txt", 1, &[2]).unwrap();
        let hunk1 = &keep_old_and_add_new.files[0].hunks[0];
        assert_eq!(hunk1.header(), "@@ -9,4 +9,5 @@");
        let applied1 =
            apply_unified_patch_to_text(MULTI_HUNK_ORIGINAL, &keep_old_and_add_new.files[0]).unwrap();
        assert!(applied1.contains("line 10\nLINE TEN\n"));
        assert_eq!(applied1.lines().count(), 13);
    }

    #[test]
    fn inverts_unified_patch_with_exact_apply_roundtrip() {
        let parsed = parse_unified_patch(MULTI_HUNK_PATCH).unwrap();
        let forward_text = apply_unified_patch_to_text(MULTI_HUNK_ORIGINAL, &parsed.files[0]).unwrap();
        assert!(forward_text.contains("inserted A\ninserted B\n"));
        assert!(forward_text.contains("LINE TEN\n"));

        let inverted = invert_unified_patch(&parsed);
        assert_eq!(inverted.files[0].hunks[0].header(), "@@ -1,6 +1,4 @@");
        assert_eq!(inverted.files[0].hunks[1].header(), "@@ -11,4 +9,4 @@");
        assert!(inverted.files[0].diff_header[1].contains("2222222..1111111"));

        // Applying the inverted patch to forward_text restores the exact original text.
        let reverted_text = apply_unified_patch_to_text(&forward_text, &inverted.files[0]).unwrap();
        assert_eq!(reverted_text, MULTI_HUNK_ORIGINAL);

        // Double inversion equals the original parsed patch.
        let double_inverted = invert_unified_patch(&inverted);
        assert_eq!(double_inverted, parsed);
    }

    #[test]
    fn inverts_new_file_patch_into_file_deletion_patch() {
        let create_patch = "\
diff --git a/src/new.rs b/src/new.rs
new file mode 100644
--- /dev/null
+++ b/src/new.rs
@@ -0,0 +1,2 @@
+pub fn hi() {}
+pub fn bye() {}
";
        let parsed = parse_unified_patch(create_patch).unwrap();
        let created = apply_unified_patch_to_text("", &parsed.files[0]).unwrap();
        assert_eq!(created, "pub fn hi() {}\npub fn bye() {}\n");

        let inverted = invert_unified_patch(&parsed);
        assert_eq!(inverted.files[0].old_path, "a/src/new.rs");
        assert_eq!(inverted.files[0].new_path, "/dev/null");
        assert_eq!(inverted.files[0].diff_header[1], "deleted file mode 100644");
        assert_eq!(inverted.files[0].hunks[0].header(), "@@ -1,2 +0,0 @@");

        let deleted = apply_unified_patch_to_text(&created, &inverted.files[0]).unwrap();
        assert_eq!(deleted, "");
    }
}
