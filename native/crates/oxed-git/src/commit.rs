//! Zero-spawn Git single-commit inspector powered by `gix`.

use oxed_protocol::GitCommitDetailResult;
use std::path::Path;

/// Reads full commit metadata (hash, author, committer, timestamp, full message, parents) without spawning `git`.
pub fn show_git_commit(root: &str, rev: &str) -> GitCommitDetailResult {
    let repo = match gix::discover(Path::new(root)) {
        Ok(r) => r,
        Err(err) => {
            return GitCommitDetailResult {
                found: false,
                hash: String::new(),
                short_hash: String::new(),
                author: String::new(),
                email: String::new(),
                timestamp_ms: 0,
                subject: String::new(),
                body: String::new(),
                parents: Vec::new(),
                error: Some(format!("git discover failed: {err}")),
            };
        }
    };

    let spec = if rev.trim().is_empty() { "HEAD" } else { rev.trim() };
    let id = match repo.rev_parse_single(spec) {
        Ok(id) => id,
        Err(err) => {
            return GitCommitDetailResult {
                found: false,
                hash: String::new(),
                short_hash: String::new(),
                author: String::new(),
                email: String::new(),
                timestamp_ms: 0,
                subject: String::new(),
                body: String::new(),
                parents: Vec::new(),
                error: Some(format!("rev parse failed: {err}")),
            };
        }
    };

    let commit = match id
        .object()
        .map_err(|e| e.to_string())
        .and_then(|obj| obj.peel_to_commit().map_err(|e| e.to_string()))
    {
        Ok(c) => c,
        Err(err) => {
            return GitCommitDetailResult {
                found: false,
                hash: String::new(),
                short_hash: String::new(),
                author: String::new(),
                email: String::new(),
                timestamp_ms: 0,
                subject: String::new(),
                body: String::new(),
                parents: Vec::new(),
                error: Some(format!("commit lookup failed: {err}")),
            };
        }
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
    let raw_msg = commit
        .message_raw()
        .map(|raw| String::from_utf8_lossy(raw.as_ref()).into_owned())
        .unwrap_or_default();
    let mut lines = raw_msg.lines();
    let subject = lines.next().unwrap_or("").trim().to_string();
    let body = lines.collect::<Vec<_>>().join("\n").trim().to_string();
    let parents = commit.parent_ids().map(|p| p.to_string()).collect();

    GitCommitDetailResult {
        found: true,
        hash,
        short_hash,
        author,
        email,
        timestamp_ms,
        subject,
        body,
        parents,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn inspects_commit_metadata_and_body() {
        let dir = std::env::temp_dir().join(format!("oxed-git-commit-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let run = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&dir)
                .env("GIT_AUTHOR_NAME", "OXE Bot")
                .env("GIT_AUTHOR_EMAIL", "bot@oxe.dev")
                .env("GIT_COMMITTER_NAME", "OXE Bot")
                .env("GIT_COMMITTER_EMAIL", "bot@oxe.dev")
                .output()
                .expect("git must be installed")
        };

        assert!(run(&["init", "-b", "main"]).status.success());
        std::fs::write(dir.join("a.txt"), "hello\n").unwrap();
        assert!(run(&["add", "a.txt"]).status.success());
        assert!(run(&["commit", "-m", "feat: add a\n\nDetailed commit body."]).status.success());

        let detail = show_git_commit(dir.to_str().unwrap(), "HEAD");
        assert!(detail.found);
        assert_eq!(detail.subject, "feat: add a");
        assert_eq!(detail.body, "Detailed commit body.");
        assert_eq!(detail.author, "OXE Bot");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
