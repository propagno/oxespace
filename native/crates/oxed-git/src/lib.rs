//! Fast, read-only Git engine (`gix`), parallel file hashing (`rayon`), and blob reads.
//! Eliminates `git.exe` spawns for branch polling, status, file originals, and checkpoints.

pub mod blame_stats;
pub mod checkpoint;
pub mod commit;
pub mod diff;
pub mod history;
pub mod hunk_selector;
pub mod pr_readiness;
pub mod tree;
pub mod worktree_mgr;
pub use blame_stats::{
    analyze_branch_churn, predict_merge_conflict_risk, AuthorOwnership, BranchChurnReport,
    ConflictRiskLevel, ConflictRiskReport, FileChangeStat, FileChurnMetric, FileConflictRisk,
    LineRange,
};
pub use commit::show_git_commit;
pub use diff::{diff_text_unified, worktree_diff_summary};
pub use history::{read_git_log, read_git_refs};
pub use hunk_selector::{
    apply_unified_patch_to_text, invert_unified_patch, parse_unified_patch, select_hunk_lines,
    select_hunks, HunkLine, HunkLineKind, PatchFile, PatchHunk, UnifiedPatch,
};
pub use pr_readiness::{
    evaluate_pr_readiness, group_release_notes, parse_conventional_commit, CommitFooter,
    ConventionalCommit, FindingCode, FindingSeverity, PrCommitInput, PrFileChange, PrFinding,
    PrReadinessConfig, PrReadinessReport, PrReadinessStatus, ReleaseNoteEntry, ReleaseNoteSection,
    ReleaseNotes,
};
pub use tree::{git_merge_base, list_git_tree};
pub use worktree_mgr::{
    find_branch_worktree_collision, list_worktrees, plan_worktree_prune, WorktreeHeadState,
    WorktreeInfo, WorktreePruneCandidate, WorktreePrunePlan,
};

use oxed_protocol::{
    FileHashEntry, GitBranchResult, GitShowBlobResult, GitStatusEntry, GitStatusResult,
};
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_HASH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_HASH_FILES: usize = 500;
const MAX_BLOB_BYTES: usize = 5 * 1024 * 1024;
const MAX_STATUS_FILES: usize = 1_000;

fn fold_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

fn outside_repository_top(top: &Path, home: Option<&Path>) -> bool {
    if top.parent().is_none() {
        return true;
    }
    if let Some(h) = home {
        if fold_path(top) == fold_path(h) {
            return true;
        }
    }
    false
}

/// Resolves the checked-out Git branch or detached HEAD short SHA at `cwd` by reading `.git/HEAD` directly.
/// Supports standard `.git/` directories and worktree `.git` pointer files (`gitdir: ...`).
pub fn read_git_branch(cwd: &str, home: Option<&str>) -> GitBranchResult {
    let start = PathBuf::from(cwd);
    if cwd.is_empty() || !start.exists() {
        return GitBranchResult {
            branch: None,
            top_level: None,
            detached_head: None,
        };
    }
    let home_path = home.filter(|h| !h.is_empty()).map(PathBuf::from);
    let mut cur = fs::canonicalize(&start).unwrap_or(start);

    loop {
        let dot_git = cur.join(".git");
        if dot_git.exists() {
            if outside_repository_top(&cur, home_path.as_deref()) {
                return GitBranchResult {
                    branch: None,
                    top_level: None,
                    detached_head: None,
                };
            }
            let git_dir = if dot_git.is_dir() {
                dot_git
            } else if let Ok(content) = fs::read_to_string(&dot_git) {
                let first = content.lines().next().unwrap_or("").trim();
                let Some(rel) = first.strip_prefix("gitdir:").map(str::trim) else {
                    return GitBranchResult {
                        branch: None,
                        top_level: Some(cur.to_string_lossy().to_string()),
                        detached_head: None,
                    };
                };
                let target = PathBuf::from(rel);
                if target.is_absolute() {
                    target
                } else {
                    cur.join(target)
                }
            } else {
                return GitBranchResult {
                    branch: None,
                    top_level: Some(cur.to_string_lossy().to_string()),
                    detached_head: None,
                };
            };

            let head_raw = fs::read_to_string(git_dir.join("HEAD")).unwrap_or_default();
            let head_line = head_raw.lines().next().unwrap_or("").trim();
            let branch = head_line
                .strip_prefix("ref:")
                .map(str::trim)
                .and_then(|r| r.strip_prefix("refs/heads/"))
                .filter(|b| !b.is_empty())
                .map(|b| b.to_string());
            let detached_head = if branch.is_none()
                && (head_line.len() == 40 || head_line.len() == 64)
                && head_line.bytes().all(|b| b.is_ascii_hexdigit())
            {
                Some(head_line[..7].to_string())
            } else {
                None
            };

            return GitBranchResult {
                branch,
                top_level: Some(cur.to_string_lossy().to_string()),
                detached_head,
            };
        }
        let Some(parent) = cur.parent() else {
            break;
        };
        cur = parent.to_path_buf();
    }

    GitBranchResult {
        branch: None,
        top_level: None,
        detached_head: None,
    }
}

/// Computes SHA-256 + byte size + line count + binary flag in parallel (via rayon) for up to 500 relative paths under `root`.
/// Enforces canonical containment inside `root` (refuses traversal and escaping symlinks).
pub fn hash_files(root: &str, paths: &[String]) -> Result<Vec<FileHashEntry>, String> {
    let root_canon = fs::canonicalize(root).map_err(|e| format!("Invalid root {root}: {e}"))?;
    let capped = &paths[..paths.len().min(MAX_HASH_FILES)];
    let results = capped
        .par_iter()
        .map(|rel| {
            let missing = || FileHashEntry {
                path: rel.clone(),
                exists: false,
                bytes: 0,
                sha256: None,
                line_count: 0,
                binary: false,
            };
            if rel.is_empty() || rel.contains('\0') || Path::new(rel).is_absolute() {
                return missing();
            }
            let joined = root_canon.join(rel);
            let Ok(canon) = fs::canonicalize(&joined) else {
                return missing();
            };
            if !canon.starts_with(&root_canon) || !canon.is_file() {
                return missing();
            }
            let Ok(meta) = fs::metadata(&canon) else {
                return missing();
            };
            if meta.len() > MAX_HASH_FILE_BYTES {
                return FileHashEntry {
                    path: rel.clone(),
                    exists: true,
                    bytes: meta.len(),
                    sha256: None,
                    line_count: 0,
                    binary: true,
                };
            }
            match fs::read(&canon) {
                Ok(data) => {
                    let mut hasher = Sha256::new();
                    hasher.update(&data);
                    let digest = hex::encode(hasher.finalize());
                    let binary = data[..data.len().min(8000)].contains(&0);
                    let newlines = data.iter().filter(|&&b| b == b'\n').count();
                    let line_count = if binary || data.is_empty() {
                        0
                    } else if data.last() == Some(&b'\n') {
                        newlines
                    } else {
                        newlines + 1
                    };
                    FileHashEntry {
                        path: rel.clone(),
                        exists: true,
                        bytes: data.len() as u64,
                        sha256: Some(digest),
                        line_count,
                        binary,
                    }
                }
                Err(_) => missing(),
            }
        })
        .collect();

    Ok(results)
}

/// Reads a single file blob from Git object database (`<rev>:<path>`) without spawning `git show`.
/// When `rev` is empty, reads from the index (`:<path>`).
pub fn show_git_blob(root: &str, rev: &str, rel_path: &str) -> Result<GitShowBlobResult, String> {
    let repo = gix::discover(root).map_err(|e| format!("gix discover failed: {e}"))?;
    let normalized = rel_path.replace('\\', "/");

    let raw_bytes: Vec<u8> = if rev.is_empty() {
        let index = repo
            .index()
            .map_err(|e| format!("index read failed: {e}"))?;
        let Some(entry) = index.entry_by_path(normalized.as_str().into()) else {
            return Ok(GitShowBlobResult {
                content: String::new(),
                missing: true,
                binary: false,
                size: 0,
                truncated: false,
            });
        };
        let obj = repo
            .find_object(entry.id)
            .map_err(|e| format!("object read failed: {e}"))?;
        obj.data.clone()
    } else {
        let spec = format!("{rev}:{normalized}");
        let Ok(id) = repo.rev_parse_single(spec.as_str()) else {
            return Ok(GitShowBlobResult {
                content: String::new(),
                missing: true,
                binary: false,
                size: 0,
                truncated: false,
            });
        };
        let Ok(obj) = id.object() else {
            return Ok(GitShowBlobResult {
                content: String::new(),
                missing: true,
                binary: false,
                size: 0,
                truncated: false,
            });
        };
        if !obj.kind.is_blob() {
            return Ok(GitShowBlobResult {
                content: String::new(),
                missing: true,
                binary: false,
                size: 0,
                truncated: false,
            });
        }
        obj.data.clone()
    };

    let size = raw_bytes.len();
    let binary = raw_bytes[..size.min(8000)].contains(&0);
    if binary {
        return Ok(GitShowBlobResult {
            content: String::new(),
            missing: false,
            binary: true,
            size,
            truncated: false,
        });
    }
    let truncated = size > MAX_BLOB_BYTES;
    let slice = if truncated {
        &raw_bytes[..MAX_BLOB_BYTES]
    } else {
        &raw_bytes[..]
    };
    let content = String::from_utf8_lossy(slice).into_owned();
    Ok(GitShowBlobResult {
        content,
        missing: false,
        binary: false,
        size,
        truncated,
    })
}

/// Fast read-only repository status using `gix` (index vs worktree + HEAD vs index + untracked).
/// Never acquires `.git/index.lock` or modifies the repository.
pub fn read_git_status(root: &str) -> Result<GitStatusResult, String> {
    let repo = gix::discover(root).map_err(|e| format!("gix discover failed: {e}"))?;
    let branch_info = read_git_branch(root, None);
    let branch = branch_info
        .branch
        .or_else(|| branch_info.detached_head.map(|_| "(detached)".to_string()));

    let mut files: Vec<GitStatusEntry> = Vec::new();
    let mut by_path: std::collections::BTreeMap<String, (char, char)> =
        std::collections::BTreeMap::new();

    // 1. Index-to-worktree + untracked files via gix status platform
    let status_platform = repo
        .status(gix::progress::Discard)
        .map_err(|e| format!("gix status init failed: {e}"))?;
    let iter = status_platform
        .into_index_worktree_iter(Vec::new())
        .map_err(|e| format!("gix status iter failed: {e}"))?;

    for item in iter {
        let Ok(item) = item else { continue };
        match item {
            gix::status::index_worktree::Item::Modification {
                rela_path, status, ..
            } => {
                let p = rela_path.to_string();
                let code = match status {
                    gix::status::plumbing::index_as_worktree::EntryStatus::Change(
                        gix::status::plumbing::index_as_worktree::Change::Removed,
                    ) => 'D',
                    gix::status::plumbing::index_as_worktree::EntryStatus::Conflict { .. } => 'U',
                    _ => 'M',
                };
                let entry = by_path.entry(p).or_insert((' ', ' '));
                entry.1 = code;
            }
            gix::status::index_worktree::Item::DirectoryContents { entry, .. } => {
                if matches!(entry.status, gix::dir::entry::Status::Untracked) {
                    let p = entry.rela_path.to_string();
                    by_path.entry(p).or_insert(('?', '?'));
                }
            }
            gix::status::index_worktree::Item::Rewrite { dirwalk_entry, .. } => {
                let p = dirwalk_entry.rela_path.to_string();
                let entry = by_path.entry(p).or_insert((' ', ' '));
                entry.1 = 'M';
            }
        }
        if by_path.len() >= MAX_STATUS_FILES {
            break;
        }
    }

    for (path, (index_code, worktree_code)) in by_path.into_iter().take(MAX_STATUS_FILES) {
        let untracked = index_code == '?' && worktree_code == '?';
        let staged = !untracked && index_code != ' ';
        let unstaged = !untracked && worktree_code != ' ';
        files.push(GitStatusEntry {
            path,
            index_status: index_code.to_string(),
            worktree_status: worktree_code.to_string(),
            staged,
            unstaged,
            untracked,
        });
    }

    Ok(GitStatusResult {
        branch,
        upstream: None,
        ahead: 0,
        behind: 0,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn reads_branch_and_detached_head() {
        let base = std::env::temp_dir().join(format!("oxed-git-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/feat/oxed-git\n").unwrap();

        let res = read_git_branch(repo.to_str().unwrap(), None);
        assert_eq!(res.branch.as_deref(), Some("feat/oxed-git"));
        assert_eq!(res.detached_head, None);

        fs::write(
            repo.join(".git/HEAD"),
            "0123456789abcdef0123456789abcdef01234567\n",
        )
        .unwrap();
        let det = read_git_branch(repo.to_str().unwrap(), None);
        assert_eq!(det.branch, None);
        assert_eq!(det.detached_head.as_deref(), Some("0123456"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn hashes_files_in_parallel_and_blocks_traversal() {
        let base = std::env::temp_dir().join(format!("oxed-git-hash-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join("a.txt"), "one\ntwo\n").unwrap();
        fs::write(base.join("bin.dat"), b"\x00\x01\x02\x03").unwrap();

        let entries = hash_files(
            base.to_str().unwrap(),
            &[
                "a.txt".to_string(),
                "bin.dat".to_string(),
                "../escape.txt".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(entries.len(), 3);
        assert!(entries[0].exists);
        assert_eq!(entries[0].line_count, 2);
        assert!(!entries[0].binary);
        assert!(entries[1].exists);
        assert!(entries[1].binary);
        assert_eq!(entries[1].line_count, 0);
        assert!(!entries[2].exists);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reads_blob_and_status_from_real_git_repo() {
        let base = std::env::temp_dir().join(format!("oxed-git-real-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let run = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&base)
                .env("GIT_AUTHOR_NAME", "OXE")
                .env("GIT_AUTHOR_EMAIL", "oxe@test.local")
                .env("GIT_COMMITTER_NAME", "OXE")
                .env("GIT_COMMITTER_EMAIL", "oxe@test.local")
                .output()
                .expect("git must run")
        };

        assert!(run(&["init", "-b", "main"]).status.success());
        fs::write(base.join("hello.txt"), "hello world\nline 2\n").unwrap();
        assert!(run(&["add", "hello.txt"]).status.success());
        assert!(run(&["commit", "-m", "init"]).status.success());

        // Modify tracked file and add untracked file
        fs::write(base.join("hello.txt"), "hello world\nline 2\nline 3\n").unwrap();
        fs::write(base.join("new.txt"), "untracked\n").unwrap();

        // Blob from HEAD should still have 2 lines
        let blob = show_git_blob(base.to_str().unwrap(), "HEAD", "hello.txt").unwrap();
        assert!(!blob.missing);
        assert!(!blob.binary);
        assert_eq!(blob.content, "hello world\nline 2\n");

        // Status should detect modified hello.txt and untracked new.txt
        let status = read_git_status(base.to_str().unwrap()).unwrap();
        assert_eq!(status.branch.as_deref(), Some("main"));
        assert!(status
            .files
            .iter()
            .any(|f| f.path == "hello.txt" && f.unstaged));
        assert!(status
            .files
            .iter()
            .any(|f| f.path == "new.txt" && f.untracked));

        let root = base.to_str().unwrap();
        let summary = worktree_diff_summary(root).unwrap();
        assert_eq!(summary.files.len(), 2);
        assert_eq!((summary.additions, summary.deletions), (2, 0));

        assert!(run(&["add", "new.txt"]).status.success());
        assert_eq!(
            worktree_diff_summary(root).unwrap_err(),
            "worktree_diff_unsupported: staged changes"
        );
        assert!(read_git_status(root).is_ok());
        fs::write(base.join("new.txt"), "edited after stage\n").unwrap();
        assert!(worktree_diff_summary(root).is_err());

        assert!(run(&["reset", "--", "new.txt"]).status.success());
        fs::remove_file(base.join("hello.txt")).unwrap();
        fs::create_dir(base.join("nested")).unwrap();
        fs::write(base.join("nested/other.txt"), "without newline").unwrap();
        let summary = worktree_diff_summary(root).unwrap();
        assert_eq!((summary.additions, summary.deletions), (2, 2));
        assert!(summary
            .files
            .iter()
            .any(|file| file.path == "nested/other.txt"));

        assert!(run(&["config", "status.showUntrackedFiles", "no"])
            .status
            .success());
        assert!(worktree_diff_summary(root).is_err());
        assert!(run(&["config", "--unset", "status.showUntrackedFiles"])
            .status
            .success());
        for index in 0..298 {
            fs::write(base.join(format!("extra-{index}")), "new").unwrap();
        }
        assert_eq!(
            worktree_diff_summary(root).unwrap_err(),
            "worktree_diff_unsupported: diff file limit exceeded"
        );

        let _ = fs::remove_dir_all(&base);
    }
}
