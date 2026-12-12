//! Native unified diff & worktree numstat engine powered by `similar` + `gix` + `rayon`.

use crate::read_git_branch;
use oxed_protocol::{DiffHunkEntry, DiffLineEntry, GitDiffSummaryEntry, GitWorktreeDiffSummaryResult, TextDiffResult};
use rayon::prelude::*;
use similar::{ChangeTag, DiffTag, TextDiff};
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
    complete_summary(root).map_err(|err| format!("worktree_diff_unsupported: {err}"))
}

fn complete_summary(root: &str) -> Result<GitWorktreeDiffSummaryResult, String> {
    use gix::status::index_worktree::Item;
    use gix::status::plumbing::index_as_worktree::{Change, EntryStatus};
    let repo = gix::discover(root).map_err(|err| err.to_string())?;
    let root_path = fs::canonicalize(root).map_err(|err| err.to_string())?;
    let checkout = repo.workdir().ok_or("bare repository")?;
    if fs::canonicalize(checkout).map_err(|err| err.to_string())? != root_path {
        return Err("expected worktree root".into());
    }
    let head = repo.head_tree_id().map_err(|err| err.to_string())?.detach();
    let mut platform = repo.status(gix::progress::Discard).map_err(|err| err.to_string())?;
    let mut scans_untracked = false;
    platform.dirwalk_options_mut(|_| scans_untracked = true);
    if !scans_untracked {
        return Err("untracked file scan disabled".into());
    }
    let iter = platform
        .head_tree(head)
        .untracked_files(gix::status::UntrackedFiles::Files)
        .into_iter(Vec::new())
        .map_err(|err| err.to_string())?;
    let mut changes = Vec::new();
    for item in iter {
        let gix::status::Item::IndexWorktree(item) = item.map_err(|err| err.to_string())? else {
            return Err("staged changes".into());
        };
        let path = std::str::from_utf8(item.rela_path().as_ref())
            .map_err(|_| "non-UTF-8 path")?
            .to_owned();
        let (status, blob) = match item {
            Item::Modification { entry, status, .. } => {
                let code = match status {
                    EntryStatus::Change(Change::Removed) => "D",
                    EntryStatus::Change(Change::Modification { .. }) => "M",
                    _ => return Err("unsupported index entry".into()),
                };
                (code, Some(entry.id))
            }
            Item::DirectoryContents { entry, .. } => {
                if !matches!(entry.status, gix::dir::entry::Status::Untracked) {
                    continue;
                }
                ("A", None)
            }
            Item::Rewrite { .. } => return Err("unsupported rewrite".into()),
        };
        changes.push((path, status, blob));
        if changes.len() > MAX_DIFF_FILES {
            return Err("diff file limit exceeded".into());
        }
    }
    changes.sort_unstable_by(|left, right| {
        (left.2.is_none(), &left.0).cmp(&(right.2.is_none(), &right.0))
    });
    if changes.iter().any(|change| change.2.is_some()) {
        let mut attributes = repo
            .worktree()
            .ok_or("bare repository")?
            .attributes_only()
            .map_err(|err| err.to_string())?;
        let mut matches = attributes.selected_attribute_matches([
            "diff", "filter", "working-tree-encoding", "ident",
        ]);
        for (path, _, blob) in &changes {
            if blob.is_none() {
                continue;
            }
            attributes
                .at_path(path, None)
                .map_err(|err| err.to_string())?
                .matching_attributes(&mut matches);
            if matches.iter_selected().any(|item| !item.assignment.state.is_unspecified()) {
                return Err("custom diff or conversion attributes".into());
            }
        }
    }
    let files: Vec<GitDiffSummaryEntry> = changes
        .into_par_iter()
        .with_min_len(8)
        .map_init(
            || gix::open(root),
            |repo, (path, status, blob)| {
                let repo = repo.as_ref().map_err(|err| err.to_string())?;
                summarize_entry(repo, &root_path, path, status, blob)
            },
        )
        .collect::<Result<_, _>>()?;
    if repo.head_tree_id().map_err(|err| err.to_string())?.detach() != head {
        return Err("HEAD changed during scan".into());
    }

    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();
    let branch = read_git_branch(root, None);

    Ok(GitWorktreeDiffSummaryResult {
        branch: branch.branch.or_else(|| branch.detached_head.map(|_| "(detached)".into())),
        files,
        additions: total_additions,
        deletions: total_deletions,
    })
}

fn summarize_entry(
    repo: &gix::Repository,
    root_path: &Path,
    path: String,
    status: &str,
    blob_id: Option<gix::ObjectId>,
) -> Result<GitDiffSummaryEntry, String> {
    let mut file = GitDiffSummaryEntry {
        path,
        status: status.into(),
        additions: 0,
        deletions: 0,
        binary: false,
    };

    let mut old_text = String::new();
    if let Some(id) = blob_id {
        let mut blob = repo.find_object(id).map_err(|err| err.to_string())?;
        if !blob.kind.is_blob() || blob.data.len() > MAX_FILE_BYTES as usize {
            return Err("missing or oversized HEAD blob".into());
        }
        file.binary = blob.data[..blob.data.len().min(8000)].contains(&0);
        if !file.binary {
            old_text = String::from_utf8(std::mem::take(&mut blob.data)).map_err(|_| "non-UTF-8 blob")?;
        }
        if file.status == "D" {
            file.deletions = old_text.lines().count();
            return Ok(file);
        }
    }

    let absolute = root_path.join(&file.path);
    let metadata = fs::symlink_metadata(&absolute).map_err(|err| err.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return Err("unsupported file type or size".into());
    }
    let resolved = fs::canonicalize(&absolute).map_err(|err| err.to_string())?;
    if !resolved.starts_with(root_path) {
        return Err("file outside worktree".into());
    }
    let bytes = fs::read(resolved).map_err(|err| err.to_string())?;
    if bytes.len() > MAX_FILE_BYTES as usize {
        return Err("file size limit exceeded".into());
    }
    file.binary |= bytes[..bytes.len().min(8000)].contains(&0);
    if blob_id.is_none() {
        file.binary |= bytes.len() > 1024 * 1024;
        if !file.binary {
            file.additions = bytes.iter().filter(|&&byte| byte == b'\n').count()
                + usize::from(!bytes.is_empty() && bytes.last() != Some(&b'\n'));
        }
    } else if !file.binary {
        let new_text = std::str::from_utf8(&bytes).map_err(|_| "non-UTF-8 file")?;
        if old_text.contains("\r\n") != new_text.contains("\r\n") {
            return Err("line ending conversion".into());
        }
        // Git splits only at LF. A standalone CR belongs to the line's contents.
        let old_lines: Vec<_> = old_text.split_inclusive('\n').collect();
        let new_lines: Vec<_> = new_text.split_inclusive('\n').collect();
        for op in TextDiff::from_slices(&old_lines, &new_lines).ops() {
            if op.tag() != DiffTag::Equal {
                file.additions += op.new_range().len();
                file.deletions += op.old_range().len();
            }
        }
    }
    Ok(file)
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
