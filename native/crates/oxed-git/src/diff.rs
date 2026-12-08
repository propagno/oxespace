//! Native unified diff & worktree numstat engine powered by `similar` + `gix` + `rayon`.

use crate::{read_git_status, show_git_blob};
use oxed_protocol::{DiffHunkEntry, DiffLineEntry, GitDiffSummaryEntry, GitWorktreeDiffSummaryResult, TextDiffResult};
use rayon::prelude::*;
use similar::{ChangeTag, TextDiff};
use std::fs;
use std::path::Path;

const MAX_DIFF_FILES: usize = 300;
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// Computes structured unified diff hunks and additions/deletions between two UTF-8 strings.
pub fn diff_text_unified(old_text: &str, new_text: &str, context_lines: usize) -> TextDiffResult {
    let diff = TextDiff::from_lines(old_text, new_text);
    let mut additions = 0usize;
    let mut deletions = 0usize;
    let mut hunks = Vec::new();

    for group in diff.grouped_ops(context_lines) {
        let mut lines = Vec::new();
        let mut old_start = 0usize;
        let mut old_lines = 0usize;
        let mut new_start = 0usize;
        let mut new_lines = 0usize;

        for (idx, op) in group.iter().enumerate() {
            if idx == 0 {
                old_start = op.old_range().start + 1;
                new_start = op.new_range().start + 1;
            }
            old_lines += op.old_range().len();
            new_lines += op.new_range().len();

            for change in diff.iter_changes(op) {
                let kind = match change.tag() {
                    ChangeTag::Equal => "context",
                    ChangeTag::Insert => {
                        additions += 1;
                        "add"
                    }
                    ChangeTag::Delete => {
                        deletions += 1;
                        "del"
                    }
                };
                lines.push(DiffLineEntry {
                    kind: kind.to_string(),
                    old_line: change.old_index().map(|i| i + 1),
                    new_line: change.new_index().map(|i| i + 1),
                    content: change.value().trim_end_matches(&['\r', '\n'][..]).to_string(),
                });
            }
        }

        hunks.push(DiffHunkEntry {
            old_start,
            old_lines,
            new_start,
            new_lines,
            lines,
        });
    }

    TextDiffResult {
        additions,
        deletions,
        hunks,
    }
}

/// Computes worktree diff summary (status + additions + deletions + binary) vs HEAD in parallel with zero `git.exe` spawns.
pub fn worktree_diff_summary(root: &str) -> Result<GitWorktreeDiffSummaryResult, String> {
    let status = read_git_status(root)?;
    let root_path = Path::new(root);

    let files: Vec<GitDiffSummaryEntry> = status
        .files
        .into_par_iter()
        .take(MAX_DIFF_FILES)
        .map(|entry| {
            let abs = root_path.join(&entry.path);
            if entry.untracked {
                let Ok(meta) = fs::metadata(&abs) else {
                    return GitDiffSummaryEntry {
                        path: entry.path,
                        status: "A".into(),
                        additions: 0,
                        deletions: 0,
                        binary: false,
                    };
                };
                if meta.len() > MAX_FILE_BYTES {
                    return GitDiffSummaryEntry {
                        path: entry.path,
                        status: "A".into(),
                        additions: 0,
                        deletions: 0,
                        binary: true,
                    };
                }
                let Ok(bytes) = fs::read(&abs) else {
                    return GitDiffSummaryEntry {
                        path: entry.path,
                        status: "A".into(),
                        additions: 0,
                        deletions: 0,
                        binary: false,
                    };
                };
                let binary = bytes[..bytes.len().min(8000)].contains(&0);
                let newlines = bytes.iter().filter(|&&b| b == b'\n').count();
                let additions = if binary || bytes.is_empty() {
                    0
                } else if bytes.last() == Some(&b'\n') {
                    newlines
                } else {
                    newlines + 1
                };
                return GitDiffSummaryEntry {
                    path: entry.path,
                    status: "A".into(),
                    additions,
                    deletions: 0,
                    binary,
                };
            }

            let head_blob = show_git_blob(root, "HEAD", &entry.path).ok();
            let old_text = match &head_blob {
                Some(b) if !b.missing && !b.binary => b.content.as_str(),
                _ => "",
            };
            let head_binary = head_blob.as_ref().map(|b| b.binary).unwrap_or(false);

            if entry.worktree_status == "D" || !abs.exists() {
                let deletions = if head_binary || old_text.is_empty() {
                    0
                } else {
                    old_text.lines().count()
                };
                return GitDiffSummaryEntry {
                    path: entry.path,
                    status: "D".into(),
                    additions: 0,
                    deletions,
                    binary: head_binary,
                };
            }

            let Ok(bytes) = fs::read(&abs) else {
                return GitDiffSummaryEntry {
                    path: entry.path,
                    status: "M".into(),
                    additions: 0,
                    deletions: 0,
                    binary: head_binary,
                };
            };
            let disk_binary = bytes[..bytes.len().min(8000)].contains(&0);
            if head_binary || disk_binary {
                return GitDiffSummaryEntry {
                    path: entry.path,
                    status: "M".into(),
                    additions: 0,
                    deletions: 0,
                    binary: true,
                };
            }
            let new_text = String::from_utf8_lossy(&bytes);
            let td = diff_text_unified(old_text, &new_text, 0);
            GitDiffSummaryEntry {
                path: entry.path,
                status: if head_blob.map(|b| b.missing).unwrap_or(true) {
                    "A".into()
                } else {
                    "M".into()
                },
                additions: td.additions,
                deletions: td.deletions,
                binary: false,
            }
        })
        .collect();

    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();

    Ok(GitWorktreeDiffSummaryResult {
        branch: status.branch,
        files,
        additions: total_additions,
        deletions: total_deletions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_structured_unified_diff_hunks() {
        let old = "line1\nline2\nline3\n";
        let new = "line1\nline2_edited\nline3\nline4\n";
        let res = diff_text_unified(old, new, 1);
        assert_eq!(res.additions, 2);
        assert_eq!(res.deletions, 1);
        assert!(!res.hunks.is_empty());
    }
}
