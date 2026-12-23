//! Pure-Rust repository churn, author ownership concentration (bus factor),
//! hot-file ranking, and two-branch merge-conflict risk predictor.

use std::collections::BTreeMap;
use std::fmt::Write as _;

/// Default Git merge context window (in lines) within which adjacent hunks can conflict.
const ADJACENT_HUNK_CONTEXT_LINES: usize = 3;

/// A 1-based inclusive line range modified in a file (typically from a diff hunk).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineRange {
    pub start: usize,
    pub end: usize,
}

impl LineRange {
    /// Creates a normalized inclusive line range (`start <= end`).
    pub fn new(start: usize, end: usize) -> Self {
        if start <= end {
            Self { start, end }
        } else {
            Self {
                start: end,
                end: start,
            }
        }
    }

    /// Number of lines covered by this inclusive range.
    pub fn len(&self) -> usize {
        if self.end >= self.start {
            self.end - self.start + 1
        } else {
            0
        }
    }

    /// Returns true if the range covers zero lines.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns true if two inclusive line ranges overlap by at least one line.
    pub fn overlaps(&self, other: &Self) -> bool {
        self.start <= other.end && other.start <= self.end
    }

    /// Returns the line gap between two ranges (`0` if overlapping, `1` if immediately touching).
    pub fn proximity_distance(&self, other: &Self) -> usize {
        if self.overlaps(other) {
            0
        } else if self.end < other.start {
            other.start - self.end
        } else {
            self.start - other.end
        }
    }
}

/// Per-file change statistics from a commit, branch diff, or history window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChangeStat {
    /// Repository-relative file path.
    pub path: String,
    /// Lines added.
    pub additions: usize,
    /// Lines deleted.
    pub deletions: usize,
    /// Number of commits touching this file.
    pub commits: usize,
    /// Author contributions as `(author_name, lines_or_commits_touched)`.
    pub author_touches: Vec<(String, usize)>,
    /// Modified 1-based line ranges (hunks) for merge-overlap prediction.
    pub touched_ranges: Vec<LineRange>,
    /// True if the file is binary.
    pub is_binary: bool,
    /// True if the file was deleted.
    pub is_deleted: bool,
}

impl FileChangeStat {
    /// Convenience constructor for a text file modification with default flags.
    pub fn new(path: impl Into<String>, additions: usize, deletions: usize, commits: usize) -> Self {
        Self {
            path: path.into(),
            additions,
            deletions,
            commits,
            author_touches: Vec::new(),
            touched_ranges: Vec::new(),
            is_binary: false,
            is_deleted: false,
        }
    }
}

/// Ownership share of a single author for a file or branch.
#[derive(Debug, Clone, PartialEq)]
pub struct AuthorOwnership {
    pub author: String,
    pub touches: usize,
    /// Percentage in `0.0..=100.0`, rounded to 2 decimal places.
    pub share_pct: f64,
}

/// Per-file churn and ownership concentration metrics.
#[derive(Debug, Clone, PartialEq)]
pub struct FileChurnMetric {
    pub path: String,
    pub total_lines_changed: usize,
    pub additions: usize,
    pub deletions: usize,
    pub commits: usize,
    /// Composite churn score combining line volume, commit frequency, and author dispersion.
    pub churn_score: f64,
    /// Top contributor by touch share, if author data was supplied.
    pub top_owner: Option<String>,
    /// Top contributor's share percentage (`0.0..=100.0`).
    pub top_owner_pct: f64,
    /// Minimum number of authors accounting for >50% of touches (`0` if no author data).
    pub bus_factor: usize,
    /// Count of distinct authors with non-zero touches.
    pub unique_authors: usize,
    /// Author ownership breakdown sorted descending by touches.
    pub authors: Vec<AuthorOwnership>,
}

/// Aggregated churn, ownership concentration, and hot-file ranking report for a branch or window.
#[derive(Debug, Clone, PartialEq)]
pub struct BranchChurnReport {
    pub total_files: usize,
    pub total_additions: usize,
    pub total_deletions: usize,
    pub total_commits_touched: usize,
    /// Branch-wide bus factor (minimum authors accounting for >50% of all touches).
    pub overall_bus_factor: usize,
    /// Top contributor across all files, if any.
    pub overall_top_owner: Option<String>,
    /// Top contributor's share percentage across all files (`0.0..=100.0`).
    pub overall_top_owner_pct: f64,
    /// Top hot files sorted descending by `churn_score` (capped by `top_hot_limit`).
    pub hot_files: Vec<FileChurnMetric>,
    /// All per-file churn metrics sorted descending by `churn_score`.
    pub files: Vec<FileChurnMetric>,
}

impl BranchChurnReport {
    /// Serializes this churn report into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(512);
        out.push('{');
        let _ = write!(
            out,
            "\"totalFiles\":{},\"totalAdditions\":{},\"totalDeletions\":{},\"totalCommitsTouched\":{},\"overallBusFactor\":{}",
            self.total_files,
            self.total_additions,
            self.total_deletions,
            self.total_commits_touched,
            self.overall_bus_factor
        );
        out.push_str(",\"overallTopOwner\":");
        match &self.overall_top_owner {
            Some(owner) => push_json_escaped(&mut out, owner),
            None => out.push_str("null"),
        }
        let _ = write!(out, ",\"overallTopOwnerPct\":{:.2}", self.overall_top_owner_pct);
        out.push_str(",\"hotFiles\":[");
        for (idx, file) in self.hot_files.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            push_file_churn_json(&mut out, file);
        }
        out.push_str("]}");
        out
    }
}

/// Categorical merge-conflict risk level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ConflictRiskLevel {
    Low,
    Medium,
    High,
    Critical,
}

impl ConflictRiskLevel {
    /// Returns a lowercase string tag (`"low"`, `"medium"`, `"high"`, `"critical"`).
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Critical => "critical",
        }
    }
}

/// Predicted merge-conflict risk for a single file touched by both branches.
#[derive(Debug, Clone, PartialEq)]
pub struct FileConflictRisk {
    pub path: String,
    pub risk_level: ConflictRiskLevel,
    /// Normalized risk score in `0.0..=100.0`.
    pub risk_score: f64,
    /// Number of directly overlapping hunk pairs between ours and theirs.
    pub overlapping_hunks: usize,
    /// Number of non-overlapping hunk pairs within 3 context lines of each other.
    pub adjacent_hunks: usize,
    /// True if one branch deleted the file while the other modified it.
    pub delete_modify_conflict: bool,
    /// True if either branch marks the file as binary.
    pub binary_conflict: bool,
    pub ours_lines_changed: usize,
    pub theirs_lines_changed: usize,
    /// Human-readable explanations contributing to the risk score.
    pub reasons: Vec<String>,
}

/// Aggregate merge-conflict risk prediction between two branches (`ours` vs `theirs`).
#[derive(Debug, Clone, PartialEq)]
pub struct ConflictRiskReport {
    pub overall_risk: ConflictRiskLevel,
    /// Aggregate risk score in `0.0..=100.0`.
    pub overall_score: f64,
    pub ours_file_count: usize,
    pub theirs_file_count: usize,
    pub overlapping_file_count: usize,
    pub total_overlapping_hunks: usize,
    pub total_adjacent_hunks: usize,
    /// Overlapping files sorted descending by `risk_score`, then ascending by `path`.
    pub conflicting_files: Vec<FileConflictRisk>,
}

impl ConflictRiskReport {
    /// Serializes this conflict risk report into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(512);
        out.push('{');
        out.push_str("\"overallRisk\":");
        push_json_escaped(&mut out, self.overall_risk.as_str());
        let _ = write!(
            out,
            ",\"overallScore\":{:.2},\"oursFileCount\":{},\"theirsFileCount\":{},\"overlappingFileCount\":{},\"totalOverlappingHunks\":{},\"totalAdjacentHunks\":{},\"conflictingFiles\":[",
            self.overall_score,
            self.ours_file_count,
            self.theirs_file_count,
            self.overlapping_file_count,
            self.total_overlapping_hunks,
            self.total_adjacent_hunks
        );
        for (idx, file) in self.conflicting_files.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            push_file_conflict_json(&mut out, file);
        }
        out.push_str("]}");
        out
    }
}

#[derive(Default)]
struct AggregatedFile {
    additions: usize,
    deletions: usize,
    commits: usize,
    authors: BTreeMap<String, usize>,
    ranges: Vec<LineRange>,
    is_binary: bool,
    is_deleted: bool,
}

/// Computes per-file churn scores, author ownership concentration (bus factor & top owner %),
/// and ranked hot files from a slice of `FileChangeStat` records.
///
/// Multiple entries for the same path (e.g., per-commit stats) are automatically aggregated.
/// Pass `top_hot_limit == 0` to include all files in `hot_files`.
pub fn analyze_branch_churn(
    files: &[FileChangeStat],
    top_hot_limit: usize,
) -> BranchChurnReport {
    let aggregated = aggregate_by_path(files);
    let mut overall_authors: BTreeMap<String, usize> = BTreeMap::new();
    let mut total_additions = 0usize;
    let mut total_deletions = 0usize;
    let mut total_commits_touched = 0usize;
    let mut metrics = Vec::with_capacity(aggregated.len());

    for (path, agg) in aggregated {
        let total_lines_changed = agg.additions.saturating_add(agg.deletions);
        let effective_commits = if agg.commits > 0 {
            agg.commits
        } else if total_lines_changed > 0 || agg.is_binary || agg.is_deleted {
            1
        } else {
            0
        };

        total_additions = total_additions.saturating_add(agg.additions);
        total_deletions = total_deletions.saturating_add(agg.deletions);
        total_commits_touched = total_commits_touched.saturating_add(effective_commits);

        for (author, &touches) in &agg.authors {
            if touches > 0 {
                let entry = overall_authors.entry(author.clone()).or_insert(0);
                *entry = entry.saturating_add(touches);
            }
        }

        let (authors, top_owner, top_owner_pct, bus_factor) = compute_ownership(&agg.authors);
        let unique_authors = authors.len();

        let volume = (total_lines_changed as f64).ln_1p() * 10.0;
        let frequency = (effective_commits as f64) * 5.0;
        let dispersion = if unique_authors > 1 {
            ((unique_authors - 1) as f64) * 4.0
        } else {
            0.0
        };
        let churn_score = round2(volume + frequency + dispersion);

        metrics.push(FileChurnMetric {
            path,
            total_lines_changed,
            additions: agg.additions,
            deletions: agg.deletions,
            commits: effective_commits,
            churn_score,
            top_owner,
            top_owner_pct,
            bus_factor,
            unique_authors,
            authors,
        });
    }

    metrics.sort_by(|a, b| {
        b.churn_score
            .total_cmp(&a.churn_score)
            .then_with(|| b.total_lines_changed.cmp(&a.total_lines_changed))
            .then_with(|| a.path.cmp(&b.path))
    });

    let (_, overall_top_owner, overall_top_owner_pct, overall_bus_factor) =
        compute_ownership(&overall_authors);

    let hot_files = if top_hot_limit == 0 {
        metrics.clone()
    } else {
        metrics.iter().take(top_hot_limit).cloned().collect()
    };

    BranchChurnReport {
        total_files: metrics.len(),
        total_additions,
        total_deletions,
        total_commits_touched,
        overall_bus_factor,
        overall_top_owner,
        overall_top_owner_pct,
        hot_files,
        files: metrics,
    }
}

/// Predicts merge-conflict risk between two branches (`ours_files` and `theirs_files`)
/// based on overlapping files, overlapping or near-adjacent diff hunks, binary edits,
/// modify/delete collisions, and combined change volume.
pub fn predict_merge_conflict_risk(
    ours_files: &[FileChangeStat],
    theirs_files: &[FileChangeStat],
) -> ConflictRiskReport {
    let ours_map = aggregate_by_path(ours_files);
    let theirs_map = aggregate_by_path(theirs_files);

    let mut conflicting_files = Vec::new();
    let mut total_overlapping_hunks = 0usize;
    let mut total_adjacent_hunks = 0usize;

    for (path, ours) in &ours_map {
        let Some(theirs) = theirs_map.get(path) else {
            continue;
        };

        let mut overlapping_hunks = 0usize;
        let mut adjacent_hunks = 0usize;
        for a in &ours.ranges {
            for b in &theirs.ranges {
                if a.overlaps(b) {
                    overlapping_hunks += 1;
                } else if a.proximity_distance(b) <= ADJACENT_HUNK_CONTEXT_LINES {
                    adjacent_hunks += 1;
                }
            }
        }

        total_overlapping_hunks = total_overlapping_hunks.saturating_add(overlapping_hunks);
        total_adjacent_hunks = total_adjacent_hunks.saturating_add(adjacent_hunks);

        let binary_conflict = ours.is_binary || theirs.is_binary;
        let delete_modify_conflict = ours.is_deleted != theirs.is_deleted;
        let ours_lines_changed = ours.additions.saturating_add(ours.deletions);
        let theirs_lines_changed = theirs.additions.saturating_add(theirs.deletions);
        let combined_lines = ours_lines_changed.saturating_add(theirs_lines_changed);

        let mut score = 20.0_f64;
        let mut reasons = Vec::new();

        if binary_conflict {
            score += 65.0;
            reasons.push("binary file modified on both branches".to_string());
        }
        if delete_modify_conflict {
            score += 60.0;
            reasons.push("modify/delete conflict between branches".to_string());
        }
        if overlapping_hunks > 0 {
            let bonus = 35.0 + (((overlapping_hunks - 1) as f64) * 12.0).min(35.0);
            score += bonus;
            reasons.push(format!("{overlapping_hunks} overlapping hunk(s)"));
        }
        if adjacent_hunks > 0 {
            let bonus = ((adjacent_hunks as f64) * 10.0).min(25.0);
            score += bonus;
            reasons.push(format!(
                "{adjacent_hunks} adjacent hunk(s) within {ADJACENT_HUNK_CONTEXT_LINES} context lines"
            ));
        }

        let volume_bonus = ((combined_lines as f64).ln_1p() * 3.5).min(20.0);
        score += volume_bonus;

        if ours.ranges.is_empty()
            && theirs.ranges.is_empty()
            && !binary_conflict
            && !delete_modify_conflict
        {
            score += 10.0;
            reasons.push("same file modified on both branches without hunk ranges".to_string());
        } else if reasons.is_empty() {
            reasons.push("same file modified in disjoint hunks on both branches".to_string());
        }

        let risk_score = round2(score.clamp(0.0, 100.0));
        let risk_level = risk_level_from_score(risk_score);

        conflicting_files.push(FileConflictRisk {
            path: path.clone(),
            risk_level,
            risk_score,
            overlapping_hunks,
            adjacent_hunks,
            delete_modify_conflict,
            binary_conflict,
            ours_lines_changed,
            theirs_lines_changed,
            reasons,
        });
    }

    conflicting_files.sort_by(|a, b| {
        b.risk_score
            .total_cmp(&a.risk_score)
            .then_with(|| a.path.cmp(&b.path))
    });

    let overlapping_file_count = conflicting_files.len();
    let (overall_risk, overall_score) = if let Some(top) = conflicting_files.first() {
        let breadth_bonus = ((overlapping_file_count.saturating_sub(1) as f64) * 5.0).min(20.0);
        let agg_score = round2((top.risk_score + breadth_bonus).min(100.0));
        let agg_level = risk_level_from_score(agg_score).max(top.risk_level);
        (agg_level, agg_score)
    } else {
        (ConflictRiskLevel::Low, 0.0)
    };

    ConflictRiskReport {
        overall_risk,
        overall_score,
        ours_file_count: ours_map.len(),
        theirs_file_count: theirs_map.len(),
        overlapping_file_count,
        total_overlapping_hunks,
        total_adjacent_hunks,
        conflicting_files,
    }
}

fn aggregate_by_path(files: &[FileChangeStat]) -> BTreeMap<String, AggregatedFile> {
    let mut map: BTreeMap<String, AggregatedFile> = BTreeMap::new();
    for stat in files {
        let path = stat.path.replace('\\', "/");
        if path.is_empty() {
            continue;
        }
        let entry = map.entry(path).or_default();
        entry.additions = entry.additions.saturating_add(stat.additions);
        entry.deletions = entry.deletions.saturating_add(stat.deletions);
        entry.commits = entry.commits.saturating_add(stat.commits);
        entry.is_binary |= stat.is_binary;
        entry.is_deleted |= stat.is_deleted;
        for range in &stat.touched_ranges {
            entry.ranges.push(LineRange::new(range.start, range.end));
        }
        for (author, touches) in &stat.author_touches {
            let trimmed = author.trim();
            if !trimmed.is_empty() && *touches > 0 {
                let count = entry.authors.entry(trimmed.to_string()).or_insert(0);
                *count = count.saturating_add(*touches);
            }
        }
    }
    map
}

fn compute_ownership(
    author_map: &BTreeMap<String, usize>,
) -> (Vec<AuthorOwnership>, Option<String>, f64, usize) {
    let mut pairs: Vec<(String, usize)> = author_map
        .iter()
        .filter(|(_, &touches)| touches > 0)
        .map(|(author, &touches)| (author.clone(), touches))
        .collect();

    if pairs.is_empty() {
        return (Vec::new(), None, 0.0, 0);
    }

    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let total: usize = pairs.iter().map(|(_, t)| *t).sum();
    let mut ownership = Vec::with_capacity(pairs.len());
    let mut cumulative = 0usize;
    let mut bus_factor = 0usize;

    for (author, touches) in pairs {
        if cumulative.saturating_mul(2) <= total {
            cumulative = cumulative.saturating_add(touches);
            bus_factor += 1;
        }
        let share_pct = round2((touches as f64 / total as f64) * 100.0);
        ownership.push(AuthorOwnership {
            author,
            touches,
            share_pct,
        });
    }

    let top_owner = ownership.first().map(|a| a.author.clone());
    let top_owner_pct = ownership.first().map(|a| a.share_pct).unwrap_or(0.0);
    (ownership, top_owner, top_owner_pct, bus_factor)
}

fn risk_level_from_score(score: f64) -> ConflictRiskLevel {
    if score >= 75.0 {
        ConflictRiskLevel::Critical
    } else if score >= 50.0 {
        ConflictRiskLevel::High
    } else if score >= 25.0 {
        ConflictRiskLevel::Medium
    } else {
        ConflictRiskLevel::Low
    }
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

fn push_json_escaped(out: &mut String, value: &str) {
    out.push('"');
    for ch in value.chars() {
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

fn push_file_churn_json(out: &mut String, file: &FileChurnMetric) {
    out.push_str("{\"path\":");
    push_json_escaped(out, &file.path);
    let _ = write!(
        out,
        ",\"totalLinesChanged\":{},\"additions\":{},\"deletions\":{},\"commits\":{},\"churnScore\":{:.2},\"topOwner\":",
        file.total_lines_changed, file.additions, file.deletions, file.commits, file.churn_score
    );
    match &file.top_owner {
        Some(owner) => push_json_escaped(out, owner),
        None => out.push_str("null"),
    }
    let _ = write!(
        out,
        ",\"topOwnerPct\":{:.2},\"busFactor\":{},\"uniqueAuthors\":{}}}",
        file.top_owner_pct, file.bus_factor, file.unique_authors
    );
}

fn push_file_conflict_json(out: &mut String, file: &FileConflictRisk) {
    out.push_str("{\"path\":");
    push_json_escaped(out, &file.path);
    out.push_str(",\"riskLevel\":");
    push_json_escaped(out, file.risk_level.as_str());
    let _ = write!(
        out,
        ",\"riskScore\":{:.2},\"overlappingHunks\":{},\"adjacentHunks\":{},\"deleteModifyConflict\":{},\"binaryConflict\":{},\"oursLinesChanged\":{},\"theirsLinesChanged\":{}}}",
        file.risk_score,
        file.overlapping_hunks,
        file.adjacent_hunks,
        file.delete_modify_conflict,
        file.binary_conflict,
        file.ours_lines_changed,
        file.theirs_lines_changed
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_range_overlap_and_proximity() {
        let a = LineRange::new(10, 20);
        let b = LineRange::new(20, 30);
        let c = LineRange::new(23, 35);
        let d = LineRange::new(40, 50);

        assert!(a.overlaps(&b));
        assert_eq!(a.proximity_distance(&b), 0);
        assert!(!a.overlaps(&c));
        assert_eq!(a.proximity_distance(&c), 3);
        assert_eq!(a.proximity_distance(&d), 20);

        // Reversed bounds normalize automatically
        let rev = LineRange::new(25, 15);
        assert_eq!(rev.start, 15);
        assert_eq!(rev.end, 25);
        assert_eq!(rev.len(), 11);
    }

    #[test]
    fn analyzes_branch_churn_ownership_bus_factor_and_hot_ranking() {
        let stats = vec![
            FileChangeStat {
                path: "src\\core\\engine.rs".into(),
                additions: 120,
                deletions: 40,
                commits: 6,
                author_touches: vec![
                    ("alice".into(), 100),
                    ("bob".into(), 40),
                    ("carol".into(), 20),
                ],
                touched_ranges: vec![LineRange::new(1, 50)],
                is_binary: false,
                is_deleted: false,
            },
            // Duplicate path record for engine.rs (simulating another commit)
            FileChangeStat {
                path: "src/core/engine.rs".into(),
                additions: 30,
                deletions: 10,
                commits: 2,
                author_touches: vec![("bob".into(), 40)],
                touched_ranges: vec![LineRange::new(60, 80)],
                is_binary: false,
                is_deleted: false,
            },
            FileChangeStat {
                path: "src/utils.rs".into(),
                additions: 10,
                deletions: 2,
                commits: 1,
                author_touches: vec![("alice".into(), 12)],
                touched_ranges: vec![],
                is_binary: false,
                is_deleted: false,
            },
            FileChangeStat {
                path: "src/shared.rs".into(),
                additions: 45,
                deletions: 15,
                commits: 3,
                author_touches: vec![
                    ("alice".into(), 20),
                    ("bob".into(), 20),
                    ("carol".into(), 20),
                ],
                touched_ranges: vec![],
                is_binary: false,
                is_deleted: false,
            },
        ];

        let report = analyze_branch_churn(&stats, 2);
        assert_eq!(report.total_files, 3);
        assert_eq!(report.total_additions, 205);
        assert_eq!(report.total_deletions, 67);
        assert_eq!(report.total_commits_touched, 12);
        assert_eq!(report.hot_files.len(), 2);

        // engine.rs must rank #1
        let top = &report.hot_files[0];
        assert_eq!(top.path, "src/core/engine.rs");
        assert_eq!(top.total_lines_changed, 200);
        assert_eq!(top.commits, 8);
        assert_eq!(top.unique_authors, 3);
        assert_eq!(top.top_owner.as_deref(), Some("alice"));
        // alice=100, bob=80, carol=20 -> total=200; alice is 50%, needs alice+bob (>50%) -> bus_factor=2
        assert_eq!(top.top_owner_pct, 50.0);
        assert_eq!(top.bus_factor, 2);

        // shared.rs has 3 equal authors -> bus factor 2 (20+20 > 30)
        let shared = report
            .files
            .iter()
            .find(|f| f.path == "src/shared.rs")
            .unwrap();
        assert_eq!(shared.bus_factor, 2);

        // utils.rs has single owner -> bus factor 1, 100%
        let utils = report
            .files
            .iter()
            .find(|f| f.path == "src/utils.rs")
            .unwrap();
        assert_eq!(utils.bus_factor, 1);
        assert_eq!(utils.top_owner_pct, 100.0);

        let json = report.to_json();
        assert!(json.contains("\"totalFiles\":3"));
        assert!(json.contains("\"overallBusFactor\":"));
    }

    #[test]
    fn predicts_low_risk_when_branches_touch_disjoint_files() {
        let ours = vec![FileChangeStat::new("src/a.rs", 25, 5, 2)];
        let theirs = vec![FileChangeStat::new("src/b.rs", 15, 3, 1)];

        let report = predict_merge_conflict_risk(&ours, &theirs);
        assert_eq!(report.overall_risk, ConflictRiskLevel::Low);
        assert_eq!(report.overall_score, 0.0);
        assert_eq!(report.overlapping_file_count, 0);
        assert!(report.conflicting_files.is_empty());
    }

    #[test]
    fn predicts_critical_risk_for_overlapping_hunks_and_binary_or_delete_conflicts() {
        let ours = vec![
            FileChangeStat {
                path: "src/router.rs".into(),
                additions: 40,
                deletions: 12,
                commits: 2,
                author_touches: vec![],
                touched_ranges: vec![LineRange::new(10, 35), LineRange::new(80, 95)],
                is_binary: false,
                is_deleted: false,
            },
            FileChangeStat {
                path: "assets/logo.png".into(),
                additions: 0,
                deletions: 0,
                commits: 1,
                author_touches: vec![],
                touched_ranges: vec![],
                is_binary: true,
                is_deleted: false,
            },
            FileChangeStat {
                path: "src/legacy.rs".into(),
                additions: 0,
                deletions: 100,
                commits: 1,
                author_touches: vec![],
                touched_ranges: vec![],
                is_binary: false,
                is_deleted: true,
            },
        ];

        let theirs = vec![
            FileChangeStat {
                path: "src/router.rs".into(),
                additions: 22,
                deletions: 8,
                commits: 1,
                author_touches: vec![],
                touched_ranges: vec![LineRange::new(20, 40), LineRange::new(97, 110)],
                is_binary: false,
                is_deleted: false,
            },
            FileChangeStat {
                path: "assets/logo.png".into(),
                additions: 0,
                deletions: 0,
                commits: 1,
                author_touches: vec![],
                touched_ranges: vec![],
                is_binary: true,
                is_deleted: false,
            },
            FileChangeStat {
                path: "src/legacy.rs".into(),
                additions: 15,
                deletions: 2,
                commits: 1,
                author_touches: vec![],
                touched_ranges: vec![LineRange::new(1, 20)],
                is_binary: false,
                is_deleted: false,
            },
        ];

        let report = predict_merge_conflict_risk(&ours, &theirs);
        assert_eq!(report.overall_risk, ConflictRiskLevel::Critical);
        assert_eq!(report.overlapping_file_count, 3);
        assert_eq!(report.total_overlapping_hunks, 1);
        assert_eq!(report.total_adjacent_hunks, 1);

        let router = report
            .conflicting_files
            .iter()
            .find(|f| f.path == "src/router.rs")
            .unwrap();
        assert_eq!(router.overlapping_hunks, 1);
        assert_eq!(router.adjacent_hunks, 1);
        assert!(router.risk_level >= ConflictRiskLevel::High);

        let logo = report
            .conflicting_files
            .iter()
            .find(|f| f.path == "assets/logo.png")
            .unwrap();
        assert!(logo.binary_conflict);
        assert_eq!(logo.risk_level, ConflictRiskLevel::Critical);

        let legacy = report
            .conflicting_files
            .iter()
            .find(|f| f.path == "src/legacy.rs")
            .unwrap();
        assert!(legacy.delete_modify_conflict);
        assert_eq!(legacy.risk_level, ConflictRiskLevel::Critical);

        let json = report.to_json();
        assert!(json.contains("\"overallRisk\":\"critical\""));
        assert!(json.contains("\"totalOverlappingHunks\":1"));
    }

    #[test]
    fn predicts_medium_risk_for_same_file_with_disjoint_distant_hunks() {
        let ours = vec![FileChangeStat {
            path: "src/app.rs".into(),
            additions: 5,
            deletions: 2,
            commits: 1,
            author_touches: vec![],
            touched_ranges: vec![LineRange::new(10, 15)],
            is_binary: false,
            is_deleted: false,
        }];
        let theirs = vec![FileChangeStat {
            path: "src/app.rs".into(),
            additions: 4,
            deletions: 1,
            commits: 1,
            author_touches: vec![],
            touched_ranges: vec![LineRange::new(200, 205)],
            is_binary: false,
            is_deleted: false,
        }];

        let report = predict_merge_conflict_risk(&ours, &theirs);
        assert_eq!(report.overlapping_file_count, 1);
        assert_eq!(report.total_overlapping_hunks, 0);
        assert_eq!(report.total_adjacent_hunks, 0);
        assert_eq!(report.overall_risk, ConflictRiskLevel::Medium);
    }
}
