//! Unified diff hunk parser and offset-tolerant in-memory applier (`oxed-patch`).

use oxed_protocol::PatchPreviewResult;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PatchLine {
    Context(String),
    Remove(String),
    Add(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchHunk {
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub lines: Vec<PatchLine>,
}

/// Parses unified diff hunks (`@@ -old,cnt +new,cnt @@`) from a patch string.
pub fn parse_unified_hunks(patch: &str) -> Result<Vec<PatchHunk>, String> {
    let mut hunks = Vec::new();
    let mut current: Option<PatchHunk> = None;

    for raw in patch.lines() {
        let line = raw.trim_end_matches('\r');
        if line.starts_with("--- ") || line.starts_with("+++ ") || line.starts_with("diff --git") || line.starts_with("index ") {
            continue;
        }
        if line.starts_with("@@ ") {
            if let Some(h) = current.take() {
                hunks.push(h);
            }
            let (old_start, old_count, new_start, new_count) = parse_hunk_header(line)?;
            current = Some(PatchHunk {
                old_start,
                old_count,
                new_start,
                new_count,
                lines: Vec::new(),
            });
            continue;
        }
        if line == "\\ No newline at end of file" {
            continue;
        }
        if let Some(ref mut hunk) = current {
            if let Some(rest) = line.strip_prefix(' ') {
                hunk.lines.push(PatchLine::Context(rest.to_string()));
            } else if let Some(rest) = line.strip_prefix('-') {
                hunk.lines.push(PatchLine::Remove(rest.to_string()));
            } else if let Some(rest) = line.strip_prefix('+') {
                hunk.lines.push(PatchLine::Add(rest.to_string()));
            } else if line.is_empty() {
                hunk.lines.push(PatchLine::Context(String::new()));
            }
        }
    }
    if let Some(h) = current {
        hunks.push(h);
    }
    if hunks.is_empty() {
        return Err("no unified diff hunks found".to_string());
    }
    Ok(hunks)
}

fn parse_hunk_header(line: &str) -> Result<(usize, usize, usize, usize), String> {
    let inner = line
        .strip_prefix("@@ ")
        .and_then(|s| s.split(" @@").next())
        .ok_or_else(|| format!("invalid hunk header: {line}"))?;
    let mut parts = inner.split_whitespace();
    let old_part = parts
        .next()
        .and_then(|s| s.strip_prefix('-'))
        .ok_or_else(|| format!("missing old range in hunk header: {line}"))?;
    let new_part = parts
        .next()
        .and_then(|s| s.strip_prefix('+'))
        .ok_or_else(|| format!("missing new range in hunk header: {line}"))?;

    let (old_start, old_count) = parse_range(old_part)?;
    let (new_start, new_count) = parse_range(new_part)?;
    Ok((old_start, old_count, new_start, new_count))
}

fn parse_range(s: &str) -> Result<(usize, usize), String> {
    if let Some((a, b)) = s.split_once(',') {
        let start = a.parse::<usize>().map_err(|_| format!("invalid range start: {s}"))?;
        let count = b.parse::<usize>().map_err(|_| format!("invalid range count: {s}"))?;
        Ok((start, count))
    } else {
        let start = s.parse::<usize>().map_err(|_| format!("invalid range start: {s}"))?;
        Ok((start, 1))
    }
}

/// Applies a unified diff patch to `original` text in memory (with small line-offset tolerance).
pub fn apply_unified_patch_text(original: &str, patch: &str) -> PatchPreviewResult {
    let hunks = match parse_unified_hunks(patch) {
        Ok(h) => h,
        Err(err) => {
            return PatchPreviewResult {
                ok: false,
                patched: original.to_string(),
                hunks_applied: 0,
                additions: 0,
                deletions: 0,
                error: Some(err),
            };
        }
    };

    let trailing_newline = original.ends_with('\n');
    let line_ending = if original.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = original
        .lines()
        .map(|l| l.trim_end_matches('\r').to_string())
        .collect();

    let mut line_delta: isize = 0;
    let mut hunks_applied = 0usize;
    let mut additions = 0usize;
    let mut deletions = 0usize;

    for (idx, hunk) in hunks.iter().enumerate() {
        let expected_old: Vec<&str> = hunk
            .lines
            .iter()
            .filter_map(|l| match l {
                PatchLine::Context(s) | PatchLine::Remove(s) => Some(s.as_str()),
                PatchLine::Add(_) => None,
            })
            .collect();

        let replacement: Vec<String> = hunk
            .lines
            .iter()
            .filter_map(|l| match l {
                PatchLine::Context(s) | PatchLine::Add(s) => Some(s.clone()),
                PatchLine::Remove(_) => None,
            })
            .collect();

        let target_idx = ((hunk.old_start.saturating_sub(1)) as isize + line_delta).max(0) as usize;

        let Some(matched_at) = find_hunk_position(&lines, &expected_old, target_idx) else {
            return PatchPreviewResult {
                ok: false,
                patched: original.to_string(),
                hunks_applied,
                additions,
                deletions,
                error: Some(format!("hunk #{} failed to match near line {}", idx + 1, hunk.old_start)),
            };
        };

        let old_len = expected_old.len();
        let new_len = replacement.len();
        lines.splice(matched_at..matched_at + old_len, replacement);
        line_delta += new_len as isize - old_len as isize;
        hunks_applied += 1;

        for l in &hunk.lines {
            match l {
                PatchLine::Add(_) => additions += 1,
                PatchLine::Remove(_) => deletions += 1,
                PatchLine::Context(_) => {}
            }
        }
    }

    let mut patched = lines.join(line_ending);
    if trailing_newline && !patched.is_empty() {
        patched.push_str(line_ending);
    }

    PatchPreviewResult {
        ok: true,
        patched,
        hunks_applied,
        additions,
        deletions,
        error: None,
    }
}

fn find_hunk_position(lines: &[String], expected: &[&str], hint: usize) -> Option<usize> {
    if expected.is_empty() {
        return Some(hint.min(lines.len()));
    }
    if expected.len() > lines.len() {
        return None;
    }
    let max_start = lines.len() - expected.len();
    let clamped_hint = hint.min(max_start);

    // Search outward from hint within +/- 25 lines for resilience against minor shifts
    for offset in 0..=25usize {
        if let Some(pos) = clamped_hint.checked_add(offset) {
            if pos <= max_start && slice_matches(&lines[pos..pos + expected.len()], expected) {
                return Some(pos);
            }
        }
        if offset > 0 {
            if let Some(pos) = clamped_hint.checked_sub(offset) {
                if slice_matches(&lines[pos..pos + expected.len()], expected) {
                    return Some(pos);
                }
            }
        }
    }
    None
}

fn slice_matches(actual: &[String], expected: &[&str]) -> bool {
    actual.iter().zip(expected.iter()).all(|(a, b)| a == b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_unified_diff_and_reports_conflict_cleanly() {
        let orig = "fn main() {\n    println!(\"old\");\n}\n";
        let patch = "@@ -1,3 +1,4 @@\n fn main() {\n-    println!(\"old\");\n+    println!(\"new\");\n+    println!(\"done\");\n }\n";
        let res = apply_unified_patch_text(orig, patch);
        assert!(res.ok);
        assert_eq!(res.hunks_applied, 1);
        assert_eq!(res.additions, 2);
        assert_eq!(res.deletions, 1);
        assert!(res.patched.contains("println!(\"new\")"));

        let bad_patch = "@@ -1,2 +1,2 @@\n-nonexistent line\n+replacement\n";
        let conflict = apply_unified_patch_text(orig, bad_patch);
        assert!(!conflict.ok);
        assert!(conflict.error.unwrap().contains("failed to match"));
    }
}
