//! Pure-Rust line-level 3-way merge engine (`oxed-patch`).
//!
//! Computes clean non-overlapping merges, auto-deduplicates identical edits made on both sides,
//! and resolves true overlapping conflicts using configurable [`ConflictStrategy`] policies while
//! preserving original line endings (`\n` or `\r\n`).

use std::collections::HashMap;
use std::ops::Range;

/// Maximum DP cell budget (`a_mid.len() * b_mid.len()`) before falling back to unique-line anchors.
const LCS_DP_CELL_LIMIT: usize = 4_000_000;

/// Policy used to emit output lines when `ours` and `theirs` have an overlapping, non-identical edit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ConflictStrategy {
    /// Emit standard `<<<<<<<` / `=======` / `>>>>>>>` conflict marker blocks.
    #[default]
    Markers,
    /// Resolve every conflict by keeping `ours`.
    Ours,
    /// Resolve every conflict by keeping `theirs`.
    Theirs,
    /// Resolve every conflict by emitting `ours` followed by `theirs`.
    Union,
}

/// Configuration for [`merge_three_way`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeOptions {
    /// Conflict resolution strategy.
    pub strategy: ConflictStrategy,
    /// Label printed after `<<<<<<< ` when `strategy == ConflictStrategy::Markers`.
    pub ours_label: String,
    /// Label printed after `||||||| ` when `diff3_style` is enabled.
    pub base_label: String,
    /// Label printed after `>>>>>>> ` when `strategy == ConflictStrategy::Markers`.
    pub theirs_label: String,
    /// Include the `||||||| base` section inside conflict markers (diff3 format).
    pub diff3_style: bool,
}

impl Default for MergeOptions {
    fn default() -> Self {
        Self {
            strategy: ConflictStrategy::Markers,
            ours_label: "ours".to_string(),
            base_label: "base".to_string(),
            theirs_label: "theirs".to_string(),
            diff3_style: false,
        }
    }
}

/// Structured span describing a single overlapping conflict discovered during a 3-way merge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeConflict {
    /// 0-based half-open line range in `base` (`start..end`).
    pub base_range: Range<usize>,
    /// Original lines from `base` covered by `base_range`.
    pub base_lines: Vec<String>,
    /// Conflicting lines from `ours`.
    pub ours_lines: Vec<String>,
    /// Conflicting lines from `theirs`.
    pub theirs_lines: Vec<String>,
}

/// Result of [`merge_three_way`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeResult {
    /// Merged text with preserved line endings.
    pub merged: String,
    /// True when one or more overlapping conflicts were detected (see `conflicts`).
    pub has_conflicts: bool,
    /// Structured conflict spans in ascending `base_range` order.
    pub conflicts: Vec<MergeConflict>,
    /// Number of non-overlapping hunks cleanly taken from `ours`.
    pub clean_ours_hunks: usize,
    /// Number of non-overlapping hunks cleanly taken from `theirs`.
    pub clean_theirs_hunks: usize,
    /// Number of overlapping regions where `ours` and `theirs` made identical edits and were auto-deduped.
    pub deduped_identical_hunks: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DiffHunk {
    base_start: usize,
    base_end: usize,
    side_start: usize,
    side_end: usize,
}

/// Performs a line-level 3-way merge of `ours` and `theirs` against common ancestor `base`.
pub fn merge_three_way(
    base: &str,
    ours: &str,
    theirs: &str,
    options: &MergeOptions,
) -> MergeResult {
    let line_ending = detect_line_ending(base, ours, theirs);
    let trailing_newline = detect_trailing_newline(base, ours, theirs);

    let base_lines = split_lines(base);
    let ours_lines = split_lines(ours);
    let theirs_lines = split_lines(theirs);

    let ours_hunks = diff_hunks(&base_lines, &ours_lines);
    let theirs_hunks = diff_hunks(&base_lines, &theirs_lines);

    let mut out_lines: Vec<String> = Vec::new();
    let mut conflicts: Vec<MergeConflict> = Vec::new();
    let mut clean_ours_hunks = 0usize;
    let mut clean_theirs_hunks = 0usize;
    let mut deduped_identical_hunks = 0usize;

    let mut oi = 0usize;
    let mut ti = 0usize;
    let mut base_pos = 0usize;

    while oi < ours_hunks.len() || ti < theirs_hunks.len() {
        if ti == theirs_hunks.len() {
            let o = &ours_hunks[oi];
            emit_base_slice(&base_lines, base_pos, o.base_start, &mut out_lines);
            emit_slice(&ours_lines, o.side_start, o.side_end, &mut out_lines);
            base_pos = o.base_end;
            clean_ours_hunks += 1;
            oi += 1;
            continue;
        }
        if oi == ours_hunks.len() {
            let t = &theirs_hunks[ti];
            emit_base_slice(&base_lines, base_pos, t.base_start, &mut out_lines);
            emit_slice(&theirs_lines, t.side_start, t.side_end, &mut out_lines);
            base_pos = t.base_end;
            clean_theirs_hunks += 1;
            ti += 1;
            continue;
        }

        let o = &ours_hunks[oi];
        let t = &theirs_hunks[ti];

        if !ranges_overlap(o.base_start, o.base_end, t.base_start, t.base_end) {
            if (o.base_start, o.base_end) <= (t.base_start, t.base_end) {
                emit_base_slice(&base_lines, base_pos, o.base_start, &mut out_lines);
                emit_slice(&ours_lines, o.side_start, o.side_end, &mut out_lines);
                base_pos = o.base_end;
                clean_ours_hunks += 1;
                oi += 1;
            } else {
                emit_base_slice(&base_lines, base_pos, t.base_start, &mut out_lines);
                emit_slice(&theirs_lines, t.side_start, t.side_end, &mut out_lines);
                base_pos = t.base_end;
                clean_theirs_hunks += 1;
                ti += 1;
            }
            continue;
        }

        // Overlapping hunks: expand transitively into a single conflict cluster.
        let cluster_start = o.base_start.min(t.base_start);
        let mut cluster_end = o.base_end.max(t.base_end);
        let o_cluster_start = oi;
        let t_cluster_start = ti;
        oi += 1;
        ti += 1;

        loop {
            let mut expanded = false;
            if oi < ours_hunks.len()
                && ranges_overlap(
                    ours_hunks[oi].base_start,
                    ours_hunks[oi].base_end,
                    cluster_start,
                    cluster_end,
                )
            {
                cluster_end = cluster_end.max(ours_hunks[oi].base_end);
                oi += 1;
                expanded = true;
            }
            if ti < theirs_hunks.len()
                && ranges_overlap(
                    theirs_hunks[ti].base_start,
                    theirs_hunks[ti].base_end,
                    cluster_start,
                    cluster_end,
                )
            {
                cluster_end = cluster_end.max(theirs_hunks[ti].base_end);
                ti += 1;
                expanded = true;
            }
            if !expanded {
                break;
            }
        }

        emit_base_slice(&base_lines, base_pos, cluster_start, &mut out_lines);

        let ours_chunk = reconstruct_side(
            &base_lines,
            &ours_lines,
            &ours_hunks[o_cluster_start..oi],
            cluster_start,
            cluster_end,
        );
        let theirs_chunk = reconstruct_side(
            &base_lines,
            &theirs_lines,
            &theirs_hunks[t_cluster_start..ti],
            cluster_start,
            cluster_end,
        );

        if ours_chunk == theirs_chunk {
            out_lines.extend(ours_chunk);
            deduped_identical_hunks += 1;
        } else {
            let base_chunk: Vec<String> = base_lines[cluster_start..cluster_end]
                .iter()
                .map(|s| (*s).to_string())
                .collect();

            match options.strategy {
                ConflictStrategy::Markers => {
                    out_lines.push(format!("<<<<<<< {}", options.ours_label));
                    out_lines.extend(ours_chunk.iter().cloned());
                    if options.diff3_style {
                        out_lines.push(format!("||||||| {}", options.base_label));
                        out_lines.extend(base_chunk.iter().cloned());
                    }
                    out_lines.push("=======".to_string());
                    out_lines.extend(theirs_chunk.iter().cloned());
                    out_lines.push(format!(">>>>>>> {}", options.theirs_label));
                }
                ConflictStrategy::Ours => {
                    out_lines.extend(ours_chunk.iter().cloned());
                }
                ConflictStrategy::Theirs => {
                    out_lines.extend(theirs_chunk.iter().cloned());
                }
                ConflictStrategy::Union => {
                    out_lines.extend(ours_chunk.iter().cloned());
                    out_lines.extend(theirs_chunk.iter().cloned());
                }
            }

            conflicts.push(MergeConflict {
                base_range: cluster_start..cluster_end,
                base_lines: base_chunk,
                ours_lines: ours_chunk,
                theirs_lines: theirs_chunk,
            });
        }

        base_pos = cluster_end;
    }

    emit_base_slice(&base_lines, base_pos, base_lines.len(), &mut out_lines);

    let mut merged = out_lines.join(line_ending);
    if trailing_newline && !merged.is_empty() {
        merged.push_str(line_ending);
    }

    let has_conflicts = !conflicts.is_empty();
    MergeResult {
        merged,
        has_conflicts,
        conflicts,
        clean_ours_hunks,
        clean_theirs_hunks,
        deduped_identical_hunks,
    }
}

fn detect_line_ending(base: &str, ours: &str, theirs: &str) -> &'static str {
    for text in [ours, base, theirs] {
        if text.contains("\r\n") {
            return "\r\n";
        }
        if text.contains('\n') {
            return "\n";
        }
    }
    "\n"
}

fn detect_trailing_newline(base: &str, ours: &str, theirs: &str) -> bool {
    if ours == base {
        theirs.ends_with('\n')
    } else if theirs == base {
        ours.ends_with('\n')
    } else {
        ours.ends_with('\n') || theirs.ends_with('\n')
    }
}

fn split_lines(text: &str) -> Vec<&str> {
    text.lines().map(|l| l.trim_end_matches('\r')).collect()
}

fn emit_base_slice(base: &[&str], from: usize, to: usize, out: &mut Vec<String>) {
    if from < to {
        out.extend(base[from..to].iter().map(|s| (*s).to_string()));
    }
}

fn emit_slice(lines: &[&str], from: usize, to: usize, out: &mut Vec<String>) {
    if from < to {
        out.extend(lines[from..to].iter().map(|s| (*s).to_string()));
    }
}

fn ranges_overlap(a_start: usize, a_end: usize, b_start: usize, b_end: usize) -> bool {
    if a_start == a_end && b_start == b_end {
        a_start == b_start
    } else if a_start == a_end {
        a_start > b_start && a_start < b_end
    } else if b_start == b_end {
        b_start > a_start && b_start < a_end
    } else {
        a_start < b_end && b_start < a_end
    }
}

fn reconstruct_side(
    base: &[&str],
    side: &[&str],
    hunks: &[DiffHunk],
    region_start: usize,
    region_end: usize,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut pos = region_start;
    for h in hunks {
        if pos < h.base_start {
            out.extend(base[pos..h.base_start].iter().map(|s| (*s).to_string()));
        }
        out.extend(side[h.side_start..h.side_end].iter().map(|s| (*s).to_string()));
        pos = h.base_end;
    }
    if pos < region_end {
        out.extend(base[pos..region_end].iter().map(|s| (*s).to_string()));
    }
    out
}

fn diff_hunks(base: &[&str], side: &[&str]) -> Vec<DiffHunk> {
    let matches = compute_matches(base, side);
    let mut hunks = Vec::new();
    let mut cur_b = 0usize;
    let mut cur_s = 0usize;

    for (mb, ms) in matches
        .into_iter()
        .chain(std::iter::once((base.len(), side.len())))
    {
        if cur_b < mb || cur_s < ms {
            hunks.push(DiffHunk {
                base_start: cur_b,
                base_end: mb,
                side_start: cur_s,
                side_end: ms,
            });
        }
        cur_b = mb + 1;
        cur_s = ms + 1;
    }

    hunks
}

/// Computes strictly increasing `(base_idx, side_idx)` anchor matches where `a[base_idx] == b[side_idx]`.
fn compute_matches(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }

    let mut suffix = 0usize;
    while suffix < (a.len() - prefix)
        && suffix < (b.len() - prefix)
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let mut result = Vec::with_capacity(prefix + suffix);
    for i in 0..prefix {
        result.push((i, i));
    }

    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];
    if !a_mid.is_empty() && !b_mid.is_empty() {
        let mid_matches = if a_mid.len().saturating_mul(b_mid.len()) <= LCS_DP_CELL_LIMIT {
            lcs_dp(a_mid, b_mid)
        } else {
            patience_anchors(a_mid, b_mid)
        };
        for (mi, mj) in mid_matches {
            result.push((prefix + mi, prefix + mj));
        }
    }

    let a_suf_start = a.len() - suffix;
    let b_suf_start = b.len() - suffix;
    for k in 0..suffix {
        result.push((a_suf_start + k, b_suf_start + k));
    }

    result
}

/// Exact O(N*M) LCS matching for moderate-sized changed regions.
fn lcs_dp(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let n = a.len();
    let m = b.len();
    let cols = m + 1;
    let mut dp = vec![0u32; (n + 1) * cols];

    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i * cols + j] = if a[i] == b[j] {
                dp[(i + 1) * cols + (j + 1)] + 1
            } else {
                dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
            };
        }
    }

    let mut matches = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if a[i] == b[j] {
            matches.push((i, j));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
            i += 1;
        } else {
            j += 1;
        }
    }
    matches
}

/// Linear-memory unique-line anchor matching (Patience LIS) fallback for very large diffs.
fn patience_anchors(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let mut counts_a: HashMap<&str, (usize, usize)> = HashMap::new();
    for (i, &line) in a.iter().enumerate() {
        counts_a
            .entry(line)
            .and_modify(|e| e.0 += 1)
            .or_insert((1, i));
    }

    let mut counts_b: HashMap<&str, (usize, usize)> = HashMap::new();
    for (j, &line) in b.iter().enumerate() {
        counts_b
            .entry(line)
            .and_modify(|e| e.0 += 1)
            .or_insert((1, j));
    }

    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for (i, &line) in a.iter().enumerate() {
        if let (Some(&(1, _)), Some(&(1, j))) = (counts_a.get(line), counts_b.get(line)) {
            pairs.push((i, j));
        }
    }
    if pairs.is_empty() {
        return Vec::new();
    }

    // Longest increasing subsequence on `j` in O(K log K).
    let mut tails: Vec<usize> = Vec::new();
    let mut prev: Vec<Option<usize>> = vec![None; pairs.len()];

    for idx in 0..pairs.len() {
        let j = pairs[idx].1;
        let pos = tails.partition_point(|&tail_idx| pairs[tail_idx].1 < j);
        if pos > 0 {
            prev[idx] = Some(tails[pos - 1]);
        }
        if pos == tails.len() {
            tails.push(idx);
        } else {
            tails[pos] = idx;
        }
    }

    let mut anchors = Vec::with_capacity(tails.len());
    let mut cur = tails.last().copied();
    while let Some(idx) = cur {
        anchors.push(pairs[idx]);
        cur = prev[idx];
    }
    anchors.reverse();
    anchors
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_non_overlapping_edits_on_both_sides() {
        let base = "line1\nline2\nline3\nline4\nline5\n";
        let ours = "LINE1\nline2\nline3\nline4\nline5\n";
        let theirs = "line1\nline2\nline3\nline4\nLINE5\n";

        let res = merge_three_way(base, ours, theirs, &MergeOptions::default());
        assert!(!res.has_conflicts);
        assert!(res.conflicts.is_empty());
        assert_eq!(res.clean_ours_hunks, 1);
        assert_eq!(res.clean_theirs_hunks, 1);
        assert_eq!(res.deduped_identical_hunks, 0);
        assert_eq!(res.merged, "LINE1\nline2\nline3\nline4\nLINE5\n");
    }

    #[test]
    fn identical_edits_on_both_sides_are_auto_deduped() {
        let base = "fn main() {\n    println!(\"v1\");\n}\n";
        let ours = "fn main() {\n    println!(\"v2\");\n}\n";
        let theirs = "fn main() {\n    println!(\"v2\");\n}\n";

        let res = merge_three_way(base, ours, theirs, &MergeOptions::default());
        assert!(!res.has_conflicts);
        assert!(res.conflicts.is_empty());
        assert_eq!(res.deduped_identical_hunks, 1);
        assert_eq!(res.merged, "fn main() {\n    println!(\"v2\");\n}\n");
    }

    #[test]
    fn overlapping_conflict_emits_standard_markers_and_structured_span() {
        let base = "alpha\nbeta\ngamma\n";
        let ours = "alpha\nBETA_OURS\ngamma\n";
        let theirs = "alpha\nBETA_THEIRS\ngamma\n";

        let opts = MergeOptions {
            strategy: ConflictStrategy::Markers,
            ours_label: "HEAD".to_string(),
            base_label: "ancestor".to_string(),
            theirs_label: "feature".to_string(),
            diff3_style: false,
        };
        let res = merge_three_way(base, ours, theirs, &opts);
        assert!(res.has_conflicts);
        assert_eq!(res.conflicts.len(), 1);
        let c = &res.conflicts[0];
        assert_eq!(c.base_range, 1..2);
        assert_eq!(c.base_lines, vec!["beta"]);
        assert_eq!(c.ours_lines, vec!["BETA_OURS"]);
        assert_eq!(c.theirs_lines, vec!["BETA_THEIRS"]);

        let expected = "\
alpha
<<<<<<< HEAD
BETA_OURS
=======
BETA_THEIRS
>>>>>>> feature
gamma
";
        assert_eq!(res.merged, expected);
    }

    #[test]
    fn diff3_style_markers_include_base_section() {
        let base = "a\nb\nc\n";
        let ours = "a\nB1\nc\n";
        let theirs = "a\nB2\nc\n";

        let opts = MergeOptions {
            diff3_style: true,
            ..MergeOptions::default()
        };
        let res = merge_three_way(base, ours, theirs, &opts);
        assert!(res.has_conflicts);
        assert!(res.merged.contains("<<<<<<< ours\nB1\n||||||| base\nb\n=======\nB2\n>>>>>>> theirs\n"));
    }

    #[test]
    fn conflict_strategies_ours_theirs_and_union() {
        let base = "header\nold\nfooter\n";
        let ours = "header\nfrom_ours\nfooter\n";
        let theirs = "header\nfrom_theirs\nfooter\n";

        let res_ours = merge_three_way(
            base,
            ours,
            theirs,
            &MergeOptions {
                strategy: ConflictStrategy::Ours,
                ..MergeOptions::default()
            },
        );
        assert!(res_ours.has_conflicts);
        assert_eq!(res_ours.conflicts.len(), 1);
        assert_eq!(res_ours.merged, "header\nfrom_ours\nfooter\n");

        let res_theirs = merge_three_way(
            base,
            ours,
            theirs,
            &MergeOptions {
                strategy: ConflictStrategy::Theirs,
                ..MergeOptions::default()
            },
        );
        assert!(res_theirs.has_conflicts);
        assert_eq!(res_theirs.merged, "header\nfrom_theirs\nfooter\n");

        let res_union = merge_three_way(
            base,
            ours,
            theirs,
            &MergeOptions {
                strategy: ConflictStrategy::Union,
                ..MergeOptions::default()
            },
        );
        assert!(res_union.has_conflicts);
        assert_eq!(
            res_union.merged,
            "header\nfrom_ours\nfrom_theirs\nfooter\n"
        );
    }

    #[test]
    fn preserves_crlf_line_endings_for_clean_and_conflict_merges() {
        let base = "one\r\ntwo\r\nthree\r\n";
        let ours = "ONE\r\ntwo\r\nthree\r\n";
        let theirs = "one\r\ntwo\r\nTHREE\r\n";

        let clean = merge_three_way(base, ours, theirs, &MergeOptions::default());
        assert!(!clean.has_conflicts);
        assert_eq!(clean.merged, "ONE\r\ntwo\r\nTHREE\r\n");

        let theirs_conflict = "ONE_ALT\r\ntwo\r\nthree\r\n";
        let conflict = merge_three_way(base, ours, theirs_conflict, &MergeOptions::default());
        assert!(conflict.has_conflicts);
        assert_eq!(
            conflict.merged,
            "<<<<<<< ours\r\nONE\r\n=======\r\nONE_ALT\r\n>>>>>>> theirs\r\ntwo\r\nthree\r\n"
        );
    }

    #[test]
    fn handles_same_point_insertions_dedup_and_conflict() {
        let base = "a\nb\n";
        let ours_same = "a\nx\nb\n";
        let theirs_same = "a\nx\nb\n";
        let dedup = merge_three_way(base, ours_same, theirs_same, &MergeOptions::default());
        assert!(!dedup.has_conflicts);
        assert_eq!(dedup.deduped_identical_hunks, 1);
        assert_eq!(dedup.merged, "a\nx\nb\n");

        let theirs_diff = "a\ny\nb\n";
        let conflict = merge_three_way(base, ours_same, theirs_diff, &MergeOptions::default());
        assert!(conflict.has_conflicts);
        assert_eq!(conflict.conflicts[0].base_range, 1..1);
        assert!(conflict.conflicts[0].base_lines.is_empty());
        assert_eq!(conflict.conflicts[0].ours_lines, vec!["x"]);
        assert_eq!(conflict.conflicts[0].theirs_lines, vec!["y"]);
    }

    #[test]
    fn clusters_transitively_overlapping_hunks() {
        let base = "l0\nl1\nl2\nl3\nl4\nl5\n";
        let ours = "O0\nO1\nl2\nO3\nO4\nl5\n";
        let theirs = "l0\nT1\nT2\nT3\nl4\nl5\n";

        let res = merge_three_way(base, ours, theirs, &MergeOptions::default());
        assert!(res.has_conflicts);
        assert_eq!(res.conflicts.len(), 1);
        assert_eq!(res.conflicts[0].base_range, 0..5);
        assert_eq!(res.conflicts[0].ours_lines, vec!["O0", "O1", "l2", "O3", "O4"]);
        assert_eq!(res.conflicts[0].theirs_lines, vec!["l0", "T1", "T2", "T3", "l4"]);
    }
}
