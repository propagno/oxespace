//! Zero-spawn Git merge-base calculator and tree directory lister powered by `gix`.

use oxed_protocol::{GitMergeBaseResult, GitTreeEntry, GitTreeListResult};
use std::path::Path;

/// Computes the common ancestor (`merge-base`) of two Git revisions without spawning `git`.
pub fn git_merge_base(root: &str, rev_a: &str, rev_b: &str) -> GitMergeBaseResult {
    let repo = match gix::discover(Path::new(root)) {
        Ok(r) => r,
        Err(err) => {
            return GitMergeBaseResult {
                found: false,
                hash: None,
                error: Some(format!("git discover failed: {err}")),
            };
        }
    };

    let id_a = match repo
        .rev_parse_single(rev_a.trim())
        .map_err(|e| e.to_string())
        .and_then(|id| id.object().map_err(|e| e.to_string()))
        .and_then(|obj| obj.peel_to_commit().map_err(|e| e.to_string()))
    {
        Ok(c) => c.id().detach(),
        Err(err) => {
            return GitMergeBaseResult {
                found: false,
                hash: None,
                error: Some(format!("rev_a parse failed: {err}")),
            };
        }
    };

    let id_b = match repo
        .rev_parse_single(rev_b.trim())
        .map_err(|e| e.to_string())
        .and_then(|id| id.object().map_err(|e| e.to_string()))
        .and_then(|obj| obj.peel_to_commit().map_err(|e| e.to_string()))
    {
        Ok(c) => c.id().detach(),
        Err(err) => {
            return GitMergeBaseResult {
                found: false,
                hash: None,
                error: Some(format!("rev_b parse failed: {err}")),
            };
        }
    };

    if id_a == id_b {
        return GitMergeBaseResult {
            found: true,
            hash: Some(id_a.to_string()),
            error: None,
        };
    }

    match repo.merge_base(id_a, id_b) {
        Ok(base) => GitMergeBaseResult {
            found: true,
            hash: Some(base.detach().to_string()),
            error: None,
        },
        Err(err) => GitMergeBaseResult {
            found: false,
            hash: None,
            error: Some(format!("merge_base failed: {err}")),
        },
    }
}

/// Lists entries of a Git tree at `rev` (and optional sub-path) without spawning `git ls-tree`.
pub fn list_git_tree(root: &str, rev: &str, sub_path: Option<&str>) -> GitTreeListResult {
    let repo = match gix::discover(Path::new(root)) {
        Ok(r) => r,
        Err(err) => {
            return GitTreeListResult {
                entries: Vec::new(),
                error: Some(format!("git discover failed: {err}")),
            };
        }
    };

    let spec = if rev.trim().is_empty() { "HEAD" } else { rev.trim() };
    let root_tree = match repo
        .rev_parse_single(spec)
        .map_err(|e| e.to_string())
        .and_then(|id| id.object().map_err(|e| e.to_string()))
        .and_then(|obj| obj.peel_to_tree().map_err(|e| e.to_string()))
    {
        Ok(t) => t,
        Err(err) => {
            return GitTreeListResult {
                entries: Vec::new(),
                error: Some(format!("tree lookup failed: {err}")),
            };
        }
    };

    let target_tree = match sub_path.map(|s| s.trim().trim_matches('/')).filter(|s| !s.is_empty()) {
        None => root_tree,
        Some(rel) => match root_tree.lookup_entry_by_path(rel) {
            Ok(Some(entry)) => match entry
                .object()
                .map_err(|e| e.to_string())
                .and_then(|o| o.peel_to_tree().map_err(|e| e.to_string()))
            {
                Ok(t) => t,
                Err(err) => {
                    return GitTreeListResult {
                        entries: Vec::new(),
                        error: Some(format!("subpath is not a tree: {err}")),
                    };
                }
            },
            Ok(None) => {
                return GitTreeListResult {
                    entries: Vec::new(),
                    error: Some(format!("path not found in tree: {rel}")),
                };
            }
            Err(err) => {
                return GitTreeListResult {
                    entries: Vec::new(),
                    error: Some(format!("tree path lookup failed: {err}")),
                };
            }
        },
    };

    let mut entries = Vec::new();
    for item in target_tree.iter().flatten() {
        let mode = item.mode();
        let kind = if mode.is_tree() {
            "tree"
        } else if mode.is_commit() {
            "commit"
        } else {
            "blob"
        };
        entries.push(GitTreeEntry {
            name: String::from_utf8_lossy(item.filename().as_ref()).into_owned(),
            kind: kind.to_string(),
            hash: item.object_id().to_string(),
        });
    }
    entries.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.name.cmp(&b.name)));

    GitTreeListResult {
        entries,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn computes_merge_base_and_lists_tree_entries() {
        let dir = std::env::temp_dir().join(format!("oxed-git-tree-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();

        let run = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&dir)
                .env("GIT_AUTHOR_NAME", "OXE")
                .env("GIT_AUTHOR_EMAIL", "oxe@example.com")
                .env("GIT_COMMITTER_NAME", "OXE")
                .env("GIT_COMMITTER_EMAIL", "oxe@example.com")
                .output()
                .expect("git required")
        };

        assert!(run(&["init", "-b", "main"]).status.success());
        std::fs::write(dir.join("src/app.ts"), "export const x = 1\n").unwrap();
        assert!(run(&["add", "."]).status.success());
        assert!(run(&["commit", "-m", "base"]).status.success());

        assert!(run(&["checkout", "-b", "feat"]).status.success());
        std::fs::write(dir.join("src/feat.ts"), "export const y = 2\n").unwrap();
        assert!(run(&["add", "."]).status.success());
        assert!(run(&["commit", "-m", "feat"]).status.success());

        let mb = git_merge_base(dir.to_str().unwrap(), "main", "feat");
        assert!(mb.found);
        assert!(mb.hash.is_some());

        let tree = list_git_tree(dir.to_str().unwrap(), "feat", Some("src"));
        assert!(tree.error.is_none());
        assert!(tree.entries.iter().any(|e| e.name == "feat.ts" && e.kind == "blob"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
