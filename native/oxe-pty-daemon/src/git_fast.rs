//! Fast, read-only Git metadata & parallel file hashing (Wave 3).
//! Eliminates `git.exe` spawns for `pane-branch.ts` and accelerates `thread-checkpoints.ts` / untracked line counts.

use crate::protocol::{FileHashEntry, GitBranchResult};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_HASH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_HASH_FILES: usize = 500;

fn fold_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

fn outside_repository_top(top: &Path, home: Option<&Path>) -> bool {
    // Drive root or `/` has parent() == None.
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

/// Resolves the checked-out Git branch at `cwd` by reading `.git/HEAD` directly (zero `git.exe` spawn).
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

/// Computes SHA-256 + byte size + line count for up to 500 relative paths under `root`.
/// Enforces canonical containment inside `root` (refuses traversal and escaping symlinks).
pub fn hash_files(root: &str, paths: &[String]) -> Result<Vec<FileHashEntry>, String> {
    let root_canon = fs::canonicalize(root).map_err(|e| format!("Invalid root {root}: {e}"))?;
    let mut results = Vec::with_capacity(paths.len().min(MAX_HASH_FILES));

    for rel in paths.iter().take(MAX_HASH_FILES) {
        if rel.is_empty() || rel.contains('\0') || Path::new(rel).is_absolute() {
            results.push(FileHashEntry {
                path: rel.clone(),
                exists: false,
                bytes: 0,
                sha256: None,
                line_count: 0,
                binary: false,
            });
            continue;
        }
        let joined = root_canon.join(rel);
        let Ok(canon) = fs::canonicalize(&joined) else {
            results.push(FileHashEntry {
                path: rel.clone(),
                exists: false,
                bytes: 0,
                sha256: None,
                line_count: 0,
                binary: false,
            });
            continue;
        };
        if !canon.starts_with(&root_canon) || !canon.is_file() {
            results.push(FileHashEntry {
                path: rel.clone(),
                exists: false,
                bytes: 0,
                sha256: None,
                line_count: 0,
                binary: false,
            });
            continue;
        }
        let Ok(meta) = fs::metadata(&canon) else {
            results.push(FileHashEntry {
                path: rel.clone(),
                exists: false,
                bytes: 0,
                sha256: None,
                line_count: 0,
                binary: false,
            });
            continue;
        };
        if meta.len() > MAX_HASH_FILE_BYTES {
            results.push(FileHashEntry {
                path: rel.clone(),
                exists: true,
                bytes: meta.len(),
                sha256: None,
                line_count: 0,
                binary: true,
            });
            continue;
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
                results.push(FileHashEntry {
                    path: rel.clone(),
                    exists: true,
                    bytes: data.len() as u64,
                    sha256: Some(digest),
                    line_count,
                    binary,
                });
            }
            Err(_) => {
                results.push(FileHashEntry {
                    path: rel.clone(),
                    exists: false,
                    bytes: 0,
                    sha256: None,
                    line_count: 0,
                    binary: false,
                });
            }
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_branch_from_dot_git_dir_and_worktree_pointer() {
        let base = std::env::temp_dir().join(format!("oxe-git-fast-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/feat/rust-wave3\n").unwrap();

        let res = read_git_branch(repo.to_str().unwrap(), None);
        assert_eq!(res.branch.as_deref(), Some("feat/rust-wave3"));

        // Worktree pointer file
        let wt = base.join("wt");
        let wt_git = base.join("wt-git");
        fs::create_dir_all(&wt).unwrap();
        fs::create_dir_all(&wt_git).unwrap();
        fs::write(wt_git.join("HEAD"), "ref: refs/heads/worktree-branch\n").unwrap();
        fs::write(wt.join(".git"), format!("gitdir: {}\n", wt_git.display())).unwrap();

        let wt_res = read_git_branch(wt.to_str().unwrap(), None);
        assert_eq!(wt_res.branch.as_deref(), Some("worktree-branch"));

        // Detached HEAD returns None
        fs::write(wt_git.join("HEAD"), "deadbeef1234567890\n").unwrap();
        let det_res = read_git_branch(wt.to_str().unwrap(), None);
        assert_eq!(det_res.branch, None);

        // Hash files with line count and traversal refusal
        fs::write(repo.join("sample.txt"), "line1\nline2\nline3").unwrap();
        let hashed = hash_files(
            repo.to_str().unwrap(),
            &["sample.txt".to_string(), "../wt/.git".to_string()],
        )
        .unwrap();
        assert_eq!(hashed.len(), 2);
        assert!(hashed[0].exists);
        assert_eq!(hashed[0].line_count, 3);
        assert!(hashed[0].sha256.is_some());
        assert!(!hashed[1].exists);

        let _ = fs::remove_dir_all(&base);
    }
}
