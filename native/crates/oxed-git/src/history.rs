//! Zero-spawn Git commit log and reference inspector powered by `gix`.

use oxed_protocol::{GitCommitEntry, GitLogResult, GitRefEntry, GitRefsResult};
use std::path::Path;

/// Reads recent commit history starting from `HEAD` (or an optional revision) without spawning `git`.
pub fn read_git_log(root: &str, rev: Option<&str>, limit: usize) -> GitLogResult {
    let max_commits = limit.clamp(1, 500);
    let repo = match gix::discover(Path::new(root)) {
        Ok(r) => r,
        Err(err) => {
            return GitLogResult {
                commits: Vec::new(),
                truncated: false,
                error: Some(format!("git discover failed: {err}")),
            };
        }
    };

    let start_id = match rev {
        Some(spec) if !spec.trim().is_empty() => match repo.rev_parse_single(spec.trim()) {
            Ok(id) => id.detach(),
            Err(err) => {
                return GitLogResult {
                    commits: Vec::new(),
                    truncated: false,
                    error: Some(format!("rev parse failed: {err}")),
                };
            }
        },
        _ => match repo.head_id() {
            Ok(id) => id.detach(),
            Err(_) => {
                // Unborn HEAD (empty repo) — return empty list cleanly.
                return GitLogResult {
                    commits: Vec::new(),
                    truncated: false,
                    error: None,
                };
            }
        },
    };

    let walk = match repo.rev_walk([start_id]).all() {
        Ok(w) => w,
        Err(err) => {
            return GitLogResult {
                commits: Vec::new(),
                truncated: false,
                error: Some(format!("rev_walk failed: {err}")),
            };
        }
    };

    let mut commits = Vec::with_capacity(max_commits.min(64));
    let mut truncated = false;

    for info in walk {
        if commits.len() >= max_commits {
            truncated = true;
            break;
        }
        let Ok(info) = info else {
            continue;
        };
        let Ok(commit) = info.object() else {
            continue;
        };
        let hash = commit.id().to_string();
        let short_hash = hash.chars().take(7).collect();
        let author_sig = commit.author().ok();
        let author = author_sig
            .as_ref()
            .map(|s| String::from_utf8_lossy(s.name.as_ref()).into_owned())
            .unwrap_or_default();
        let email = author_sig
            .as_ref()
            .map(|s| String::from_utf8_lossy(s.email.as_ref()).into_owned())
            .unwrap_or_default();
        let timestamp_ms = commit
            .time()
            .map(|t| t.seconds.saturating_mul(1000))
            .unwrap_or(0);
        let subject = commit
            .message_raw()
            .map(|raw| {
                String::from_utf8_lossy(raw.as_ref())
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string()
            })
            .unwrap_or_default();
        let parents = commit
            .parent_ids()
            .map(|p| p.to_string())
            .collect::<Vec<_>>();

        commits.push(GitCommitEntry {
            hash,
            short_hash,
            author,
            email,
            timestamp_ms,
            subject,
            parents,
        });
    }

    GitLogResult {
        commits,
        truncated,
        error: None,
    }
}

/// Lists local branches, remote branches, and tags directly from `.git` refs without spawning `git`.
pub fn read_git_refs(root: &str) -> GitRefsResult {
    let repo = match gix::discover(Path::new(root)) {
        Ok(r) => r,
        Err(err) => {
            return GitRefsResult {
                head: None,
                refs: Vec::new(),
                error: Some(format!("git discover failed: {err}")),
            };
        }
    };

    let head_name = repo
        .head_name()
        .ok()
        .flatten()
        .map(|n| n.as_bstr().to_string());

    let platform = match repo.references() {
        Ok(p) => p,
        Err(err) => {
            return GitRefsResult {
                head: head_name,
                refs: Vec::new(),
                error: Some(format!("references failed: {err}")),
            };
        }
    };

    let Ok(iter) = platform.all() else {
        return GitRefsResult {
            head: head_name,
            refs: Vec::new(),
            error: Some("failed to iterate references".to_string()),
        };
    };

    let mut refs = Vec::new();
    for item in iter.flatten() {
        let full = item.name().as_bstr().to_string();
        let (kind, short_name) = if let Some(rest) = full.strip_prefix("refs/heads/") {
            ("branch", rest.to_string())
        } else if let Some(rest) = full.strip_prefix("refs/remotes/") {
            ("remote", rest.to_string())
        } else if let Some(rest) = full.strip_prefix("refs/tags/") {
            ("tag", rest.to_string())
        } else {
            continue;
        };

        let target_hash = item
            .into_fully_peeled_id()
            .ok()
            .map(|id| id.to_string())
            .unwrap_or_default();
        let is_head = head_name.as_deref() == Some(full.as_str());

        refs.push(GitRefEntry {
            name: short_name,
            full_name: full,
            kind: kind.to_string(),
            target_hash,
            is_head,
        });
    }

    refs.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.name.cmp(&b.name)));

    GitRefsResult {
        head: head_name.map(|h| h.strip_prefix("refs/heads/").unwrap_or(&h).to_string()),
        refs,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn reads_git_log_and_refs_from_temp_repo() {
        let dir = std::env::temp_dir().join(format!(
            "oxed-git-history-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let run = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&dir)
                .env("GIT_AUTHOR_NAME", "OXE Test")
                .env("GIT_AUTHOR_EMAIL", "oxe@example.com")
                .env("GIT_COMMITTER_NAME", "OXE Test")
                .env("GIT_COMMITTER_EMAIL", "oxe@example.com")
                .output()
                .expect("git must be installed")
        };

        assert!(run(&["init", "-b", "main"]).status.success());
        std::fs::write(dir.join("README.md"), "# OXE\n").unwrap();
        assert!(run(&["add", "README.md"]).status.success());
        assert!(run(&["commit", "-m", "chore: initial commit"]).status.success());
        assert!(run(&["tag", "v0.1.0"]).status.success());

        let log = read_git_log(dir.to_str().unwrap(), None, 10);
        assert!(log.error.is_none());
        assert_eq!(log.commits.len(), 1);
        assert_eq!(log.commits[0].subject, "chore: initial commit");
        assert_eq!(log.commits[0].author, "OXE Test");
        assert_eq!(log.commits[0].short_hash.len(), 7);

        let refs = read_git_refs(dir.to_str().unwrap());
        assert!(refs.error.is_none());
        assert_eq!(refs.head.as_deref(), Some("main"));
        assert!(refs.refs.iter().any(|r| r.kind == "branch" && r.name == "main" && r.is_head));
        assert!(refs.refs.iter().any(|r| r.kind == "tag" && r.name == "v0.1.0"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
