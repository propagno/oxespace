//! Pure-Rust Git worktree inspector, branch collision detector, and prune planner.
//!
//! Reads `.git/HEAD`, `.git/worktrees/*/gitdir`, `.git/worktrees/*/HEAD`, and
//! `.git/worktrees/*/locked` directly from disk with zero `git` subprocess spawns.

use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

/// Parsed state of a worktree's `HEAD` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeHeadState {
    /// Checked out on a local branch (`refs/heads/<branch>`).
    Branch(String),
    /// Symbolic ref outside `refs/heads/` (e.g., `refs/remotes/...`).
    Symbolic(String),
    /// Detached at a specific commit SHA.
    Detached { sha: String, short_sha: String },
    /// `HEAD` file is missing, unreadable, or malformed.
    Missing,
}

impl WorktreeHeadState {
    /// Returns a stable camelCase/lowercase tag for serialization.
    pub fn kind_str(&self) -> &'static str {
        match self {
            Self::Branch(_) => "branch",
            Self::Symbolic(_) => "symbolic",
            Self::Detached { .. } => "detached",
            Self::Missing => "missing",
        }
    }
}

/// Metadata describing a single Git worktree (main or linked).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeInfo {
    /// `"main"` for the primary worktree, or the directory name under `.git/worktrees/`.
    pub name: String,
    /// Path to the worktree's working directory on disk.
    pub path: PathBuf,
    /// Path to the worktree's git metadata directory (`.git` or `.git/worktrees/<name>`).
    pub git_dir: PathBuf,
    /// True for the primary worktree, false for linked worktrees.
    pub is_main: bool,
    /// True when the primary repository is bare (no working tree).
    pub is_bare: bool,
    /// Local branch name (without `refs/heads/`) when checked out on a branch.
    pub branch: Option<String>,
    /// Raw symbolic ref from `HEAD` (e.g., `refs/heads/main`), if symbolic.
    pub head_ref: Option<String>,
    /// Full detached commit SHA (40 or 64 hex chars), if detached.
    pub detached_sha: Option<String>,
    /// Short 7-character detached SHA, if detached.
    pub detached_short_sha: Option<String>,
    /// Structured `HEAD` state.
    pub head_state: WorktreeHeadState,
    /// True if `.git/worktrees/<name>/locked` exists.
    pub is_locked: bool,
    /// Optional lock reason text stored inside the `locked` file.
    pub lock_reason: Option<String>,
    /// True if the linked worktree is missing or broken on disk and can be pruned.
    pub is_prunable: bool,
    /// Human-readable reason explaining why this worktree is prunable.
    pub prunable_reason: Option<String>,
}

impl WorktreeInfo {
    /// Serializes this `WorktreeInfo` into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(256);
        out.push('{');
        push_json_str_field(&mut out, "name", &self.name, true);
        push_json_str_field(&mut out, "path", &self.path.to_string_lossy(), false);
        push_json_str_field(&mut out, "gitDir", &self.git_dir.to_string_lossy(), false);
        push_json_bool_field(&mut out, "isMain", self.is_main);
        push_json_bool_field(&mut out, "isBare", self.is_bare);
        push_json_opt_str_field(&mut out, "branch", self.branch.as_deref());
        push_json_opt_str_field(&mut out, "headRef", self.head_ref.as_deref());
        push_json_opt_str_field(&mut out, "detachedSha", self.detached_sha.as_deref());
        push_json_opt_str_field(
            &mut out,
            "detachedShortSha",
            self.detached_short_sha.as_deref(),
        );
        push_json_str_field(&mut out, "headState", self.head_state.kind_str(), false);
        push_json_bool_field(&mut out, "isLocked", self.is_locked);
        push_json_opt_str_field(&mut out, "lockReason", self.lock_reason.as_deref());
        push_json_bool_field(&mut out, "isPrunable", self.is_prunable);
        push_json_opt_str_field(&mut out, "prunableReason", self.prunable_reason.as_deref());
        out.push('}');
        out
    }
}

/// A single linked worktree entry eligible for pruning.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreePruneCandidate {
    /// Linked worktree directory name under `.git/worktrees/`.
    pub name: String,
    /// Recorded working tree path (missing or broken on disk).
    pub path: PathBuf,
    /// Metadata directory under `.git/worktrees/<name>`.
    pub git_dir: PathBuf,
    /// Why this worktree is prunable.
    pub reason: String,
    /// Whether the worktree has a `locked` file.
    pub is_locked: bool,
    /// Optional lock reason if locked.
    pub lock_reason: Option<String>,
}

impl WorktreePruneCandidate {
    /// Serializes this candidate into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(192);
        out.push('{');
        push_json_str_field(&mut out, "name", &self.name, true);
        push_json_str_field(&mut out, "path", &self.path.to_string_lossy(), false);
        push_json_str_field(&mut out, "gitDir", &self.git_dir.to_string_lossy(), false);
        push_json_str_field(&mut out, "reason", &self.reason, false);
        push_json_bool_field(&mut out, "isLocked", self.is_locked);
        push_json_opt_str_field(&mut out, "lockReason", self.lock_reason.as_deref());
        out.push('}');
        out
    }
}

/// Dry-run plan classifying prunable worktrees into immediately prunable vs locked-prunable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreePrunePlan {
    /// Total number of worktrees inspected (main + linked).
    pub total_worktrees: usize,
    /// Unlocked prunable worktrees safe to prune immediately.
    pub prunable: Vec<WorktreePruneCandidate>,
    /// Locked prunable worktrees that require an explicit force/unlock before pruning.
    pub locked_prunable: Vec<WorktreePruneCandidate>,
    /// Number of healthy, non-prunable worktrees.
    pub healthy_count: usize,
}

impl WorktreePrunePlan {
    /// Returns true if there are any unlocked worktrees ready to prune.
    pub fn has_prunable(&self) -> bool {
        !self.prunable.is_empty()
    }

    /// Serializes this prune plan into a camelCase JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(256);
        out.push('{');
        let _ = write!(out, "\"totalWorktrees\":{}", self.total_worktrees);
        out.push_str(",\"prunable\":[");
        for (idx, item) in self.prunable.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str(&item.to_json());
        }
        out.push_str("],\"lockedPrunable\":[");
        for (idx, item) in self.locked_prunable.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str(&item.to_json());
        }
        let _ = write!(out, "],\"healthyCount\":{}", self.healthy_count);
        out.push('}');
        out
    }
}

/// Resolved common `.git` directory and primary worktree path.
struct RepoGitLayout {
    common_git_dir: PathBuf,
    main_worktree_path: PathBuf,
    is_bare: bool,
}

/// Lists the main worktree and all linked worktrees registered under `.git/worktrees/`.
///
/// Works whether `repo_root` is the main worktree, a linked worktree, or a bare `.git` directory.
/// Never spawns `git` and never mutates the repository.
pub fn list_worktrees(repo_root: &Path) -> Result<Vec<WorktreeInfo>, String> {
    let layout = resolve_git_layout(repo_root)?;
    let mut worktrees = Vec::new();

    // 1. Primary (main) worktree
    let main_head = parse_head_file(&layout.common_git_dir.join("HEAD"));
    worktrees.push(WorktreeInfo {
        name: "main".to_string(),
        path: layout.main_worktree_path,
        git_dir: layout.common_git_dir.clone(),
        is_main: true,
        is_bare: layout.is_bare,
        branch: main_head.branch,
        head_ref: main_head.head_ref,
        detached_sha: main_head.detached_sha,
        detached_short_sha: main_head.detached_short_sha,
        head_state: main_head.head_state,
        is_locked: false,
        lock_reason: None,
        is_prunable: false,
        prunable_reason: None,
    });

    // 2. Linked worktrees in `.git/worktrees/*`
    let worktrees_dir = layout.common_git_dir.join("worktrees");
    if worktrees_dir.is_dir() {
        let entries = fs::read_dir(&worktrees_dir)
            .map_err(|e| format!("Failed to read {}: {e}", worktrees_dir.display()))?;

        let mut linked = Vec::new();
        for entry in entries {
            let Ok(entry) = entry else { continue };
            let wt_git_dir = entry.path();
            if !wt_git_dir.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            linked.push(inspect_linked_worktree(&name, &wt_git_dir));
        }

        linked.sort_by(|a, b| a.name.cmp(&b.name));
        worktrees.extend(linked);
    }

    Ok(worktrees)
}

/// Checks if `branch` (with or without `refs/heads/` prefix) is currently checked out
/// in any worktree of the repository, returning the colliding `WorktreeInfo` if found.
pub fn find_branch_worktree_collision(
    repo_root: &Path,
    branch: &str,
) -> Result<Option<WorktreeInfo>, String> {
    let normalized = normalize_branch_name(branch);
    if normalized.is_empty() {
        return Ok(None);
    }

    let worktrees = list_worktrees(repo_root)?;
    Ok(worktrees
        .into_iter()
        .find(|wt| wt.branch.as_deref() == Some(normalized)))
}

/// Inspects all worktrees and builds a non-destructive prune plan separating
/// unlocked prunable worktrees from locked prunable worktrees.
pub fn plan_worktree_prune(repo_root: &Path) -> Result<WorktreePrunePlan, String> {
    let worktrees = list_worktrees(repo_root)?;
    let total_worktrees = worktrees.len();
    let mut prunable = Vec::new();
    let mut locked_prunable = Vec::new();

    for wt in worktrees {
        if wt.is_main || !wt.is_prunable {
            continue;
        }
        let candidate = WorktreePruneCandidate {
            name: wt.name,
            path: wt.path,
            git_dir: wt.git_dir,
            reason: wt
                .prunable_reason
                .unwrap_or_else(|| "worktree directory missing".to_string()),
            is_locked: wt.is_locked,
            lock_reason: wt.lock_reason,
        };
        if candidate.is_locked {
            locked_prunable.push(candidate);
        } else {
            prunable.push(candidate);
        }
    }

    let healthy_count = total_worktrees.saturating_sub(prunable.len() + locked_prunable.len());
    Ok(WorktreePrunePlan {
        total_worktrees,
        prunable,
        locked_prunable,
        healthy_count,
    })
}

fn normalize_branch_name(branch: &str) -> &str {
    let trimmed = branch.trim();
    trimmed.strip_prefix("refs/heads/").unwrap_or(trimmed)
}

fn resolve_git_layout(repo_root: &Path) -> Result<RepoGitLayout, String> {
    if !repo_root.exists() {
        return Err(format!(
            "Repository path does not exist: {}",
            repo_root.display()
        ));
    }

    let root = fs::canonicalize(repo_root).unwrap_or_else(|_| repo_root.to_path_buf());
    let dot_git = root.join(".git");

    if dot_git.is_dir() {
        return Ok(RepoGitLayout {
            common_git_dir: dot_git,
            main_worktree_path: root,
            is_bare: false,
        });
    }

    if dot_git.is_file() {
        let linked_git_dir = parse_gitdir_pointer(&dot_git, &root)?;
        let common_git_dir = resolve_common_git_dir(&linked_git_dir);
        let is_bare = !common_git_dir
            .file_name()
            .is_some_and(|n| n == ".git");
        let main_worktree_path = if is_bare {
            common_git_dir.clone()
        } else {
            common_git_dir
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| common_git_dir.clone())
        };
        return Ok(RepoGitLayout {
            common_git_dir,
            main_worktree_path,
            is_bare,
        });
    }

    // Bare repository or direct `.git` directory
    if root.join("HEAD").is_file() {
        let is_bare = !root.file_name().is_some_and(|n| n == ".git");
        let main_worktree_path = if is_bare {
            root.clone()
        } else {
            root.parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| root.clone())
        };
        return Ok(RepoGitLayout {
            common_git_dir: root,
            main_worktree_path,
            is_bare,
        });
    }

    Err(format!(
        "Not a Git repository (missing .git directory or HEAD): {}",
        repo_root.display()
    ))
}

fn parse_gitdir_pointer(dot_git_file: &Path, base_dir: &Path) -> Result<PathBuf, String> {
    let raw = fs::read_to_string(dot_git_file)
        .map_err(|e| format!("Failed to read {}: {e}", dot_git_file.display()))?;
    let first_line = raw.lines().next().unwrap_or("").trim();
    let target = first_line
        .strip_prefix("gitdir:")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Invalid gitdir pointer in {}", dot_git_file.display()))?;

    let path = PathBuf::from(target);
    let resolved = if path.is_absolute() {
        path
    } else {
        base_dir.join(path)
    };
    Ok(fs::canonicalize(&resolved).unwrap_or(resolved))
}

fn resolve_common_git_dir(linked_git_dir: &Path) -> PathBuf {
    let commondir_file = linked_git_dir.join("commondir");
    if let Ok(raw) = fs::read_to_string(&commondir_file) {
        let rel = raw.lines().next().unwrap_or("").trim();
        if !rel.is_empty() {
            let candidate = PathBuf::from(rel);
            let joined = if candidate.is_absolute() {
                candidate
            } else {
                linked_git_dir.join(candidate)
            };
            return fs::canonicalize(&joined).unwrap_or(joined);
        }
    }

    // Fallback: `.git/worktrees/<name>` -> `.git`
    if let Some(worktrees_parent) = linked_git_dir.parent() {
        if worktrees_parent.file_name().is_some_and(|n| n == "worktrees") {
            if let Some(common) = worktrees_parent.parent() {
                return fs::canonicalize(common).unwrap_or_else(|_| common.to_path_buf());
            }
        }
    }

    linked_git_dir.to_path_buf()
}

fn inspect_linked_worktree(name: &str, wt_git_dir: &Path) -> WorktreeInfo {
    let head = parse_head_file(&wt_git_dir.join("HEAD"));
    let (is_locked, lock_reason) = parse_locked_file(&wt_git_dir.join("locked"));

    let gitdir_file = wt_git_dir.join("gitdir");
    let (worktree_path, is_prunable, prunable_reason) = match fs::read_to_string(&gitdir_file) {
        Ok(raw) => {
            let line = raw.lines().next().unwrap_or("").trim();
            if line.is_empty() {
                (
                    PathBuf::new(),
                    true,
                    Some("empty gitdir metadata file".to_string()),
                )
            } else {
                let raw_path = PathBuf::from(line);
                let dot_git_target = if raw_path.is_absolute() {
                    raw_path
                } else {
                    wt_git_dir.join(raw_path)
                };

                let wt_dir = if dot_git_target.file_name().is_some_and(|n| n == ".git") {
                    dot_git_target
                        .parent()
                        .map(Path::to_path_buf)
                        .unwrap_or_else(|| dot_git_target.clone())
                } else {
                    dot_git_target.clone()
                };

                if !wt_dir.exists() {
                    (
                        wt_dir,
                        true,
                        Some("worktree directory does not exist".to_string()),
                    )
                } else if !wt_dir.is_dir() {
                    (
                        wt_dir,
                        true,
                        Some("worktree path is not a directory".to_string()),
                    )
                } else if !wt_dir.join(".git").exists() {
                    let canon = fs::canonicalize(&wt_dir).unwrap_or(wt_dir);
                    (
                        canon,
                        true,
                        Some("missing .git link file in worktree directory".to_string()),
                    )
                } else {
                    let canon = fs::canonicalize(&wt_dir).unwrap_or(wt_dir);
                    (canon, false, None)
                }
            }
        }
        Err(_) => (
            PathBuf::new(),
            true,
            Some("missing gitdir metadata file".to_string()),
        ),
    };

    WorktreeInfo {
        name: name.to_string(),
        path: worktree_path,
        git_dir: wt_git_dir.to_path_buf(),
        is_main: false,
        is_bare: false,
        branch: head.branch,
        head_ref: head.head_ref,
        detached_sha: head.detached_sha,
        detached_short_sha: head.detached_short_sha,
        head_state: head.head_state,
        is_locked,
        lock_reason,
        is_prunable,
        prunable_reason,
    }
}

struct ParsedHead {
    branch: Option<String>,
    head_ref: Option<String>,
    detached_sha: Option<String>,
    detached_short_sha: Option<String>,
    head_state: WorktreeHeadState,
}

fn parse_head_file(head_path: &Path) -> ParsedHead {
    let raw = match fs::read_to_string(head_path) {
        Ok(content) => content,
        Err(_) => {
            return ParsedHead {
                branch: None,
                head_ref: None,
                detached_sha: None,
                detached_short_sha: None,
                head_state: WorktreeHeadState::Missing,
            };
        }
    };

    let line = raw.lines().next().unwrap_or("").trim();
    if let Some(ref_part) = line.strip_prefix("ref:") {
        let target = ref_part.trim();
        if let Some(branch) = target.strip_prefix("refs/heads/").filter(|b| !b.is_empty()) {
            return ParsedHead {
                branch: Some(branch.to_string()),
                head_ref: Some(target.to_string()),
                detached_sha: None,
                detached_short_sha: None,
                head_state: WorktreeHeadState::Branch(branch.to_string()),
            };
        }
        if !target.is_empty() {
            return ParsedHead {
                branch: None,
                head_ref: Some(target.to_string()),
                detached_sha: None,
                detached_short_sha: None,
                head_state: WorktreeHeadState::Symbolic(target.to_string()),
            };
        }
    }

    if (line.len() == 40 || line.len() == 64) && line.bytes().all(|b| b.is_ascii_hexdigit()) {
        let sha = line.to_string();
        let short_sha = line[..7].to_string();
        return ParsedHead {
            branch: None,
            head_ref: None,
            detached_sha: Some(sha.clone()),
            detached_short_sha: Some(short_sha.clone()),
            head_state: WorktreeHeadState::Detached { sha, short_sha },
        };
    }

    ParsedHead {
        branch: None,
        head_ref: None,
        detached_sha: None,
        detached_short_sha: None,
        head_state: WorktreeHeadState::Missing,
    }
}

fn parse_locked_file(locked_path: &Path) -> (bool, Option<String>) {
    if !locked_path.exists() {
        return (false, None);
    }
    let reason = fs::read_to_string(locked_path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (true, reason)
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

fn push_json_str_field(out: &mut String, key: &str, value: &str, first: bool) {
    if !first {
        out.push(',');
    }
    push_json_escaped(out, key);
    out.push(':');
    push_json_escaped(out, value);
}

fn push_json_opt_str_field(out: &mut String, key: &str, value: Option<&str>) {
    out.push(',');
    push_json_escaped(out, key);
    out.push(':');
    match value {
        Some(v) => push_json_escaped(out, v),
        None => out.push_str("null"),
    }
}

fn push_json_bool_field(out: &mut String, key: &str, value: bool) {
    out.push(',');
    push_json_escaped(out, key);
    out.push(':');
    out.push_str(if value { "true" } else { "false" });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let id = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "oxed-git-wt-{label}-{}-{id}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create temp test dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn init_mock_repo(root: &Path, main_head: &str) {
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/HEAD"), main_head).unwrap();
    }

    fn add_mock_linked_worktree(
        repo_root: &Path,
        name: &str,
        wt_dir: &Path,
        head_content: &str,
        create_wt_dir: bool,
        create_dot_git_link: bool,
        lock_reason: Option<&str>,
    ) {
        let wt_git_dir = repo_root.join(".git/worktrees").join(name);
        fs::create_dir_all(&wt_git_dir).unwrap();
        fs::write(wt_git_dir.join("HEAD"), head_content).unwrap();
        fs::write(wt_git_dir.join("commondir"), "../..\n").unwrap();

        let dot_git_in_wt = wt_dir.join(".git");
        fs::write(
            wt_git_dir.join("gitdir"),
            format!("{}\n", dot_git_in_wt.display()),
        )
        .unwrap();

        if create_wt_dir {
            fs::create_dir_all(wt_dir).unwrap();
            if create_dot_git_link {
                fs::write(
                    &dot_git_in_wt,
                    format!("gitdir: {}\n", wt_git_dir.display()),
                )
                .unwrap();
            }
        }

        if let Some(reason) = lock_reason {
            fs::write(wt_git_dir.join("locked"), reason).unwrap();
        }
    }

    #[test]
    fn lists_main_and_linked_worktrees_including_detached_and_locked() {
        let tmp = TempDirGuard::new("list");
        let repo = tmp.path().join("repo");
        init_mock_repo(&repo, "ref: refs/heads/main\n");

        let wt_feat = tmp.path().join("wt-feat");
        add_mock_linked_worktree(
            &repo,
            "feat-auth",
            &wt_feat,
            "ref: refs/heads/feat/auth\n",
            true,
            true,
            Some("portable drive"),
        );

        let wt_det = tmp.path().join("wt-detached");
        let sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
        add_mock_linked_worktree(
            &repo,
            "detached-review",
            &wt_det,
            &format!("{sha}\n"),
            true,
            true,
            None,
        );

        let list = list_worktrees(&repo).expect("list_worktrees must succeed");
        assert_eq!(list.len(), 3);

        // Main worktree is always first
        assert!(list[0].is_main);
        assert_eq!(list[0].name, "main");
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert_eq!(list[0].head_state, WorktreeHeadState::Branch("main".into()));
        assert!(!list[0].is_prunable);

        // Linked worktrees sorted alphabetically by name
        assert_eq!(list[1].name, "detached-review");
        assert!(!list[1].is_main);
        assert_eq!(list[1].branch, None);
        assert_eq!(list[1].detached_sha.as_deref(), Some(sha));
        assert_eq!(list[1].detached_short_sha.as_deref(), Some("a1b2c3d"));
        assert!(!list[1].is_locked);
        assert!(!list[1].is_prunable);

        assert_eq!(list[2].name, "feat-auth");
        assert_eq!(list[2].branch.as_deref(), Some("feat/auth"));
        assert!(list[2].is_locked);
        assert_eq!(list[2].lock_reason.as_deref(), Some("portable drive"));
        assert!(!list[2].is_prunable);

        // Calling from inside a linked worktree resolves the same layout
        let from_linked = list_worktrees(&wt_feat).expect("list from linked wt");
        assert_eq!(from_linked.len(), 3);
        assert_eq!(from_linked[0].branch.as_deref(), Some("main"));
    }

    #[test]
    fn finds_branch_collision_with_and_without_refs_heads_prefix() {
        let tmp = TempDirGuard::new("collision");
        let repo = tmp.path().join("repo");
        init_mock_repo(&repo, "ref: refs/heads/main\n");

        let wt_bugfix = tmp.path().join("wt-bugfix");
        add_mock_linked_worktree(
            &repo,
            "bugfix",
            &wt_bugfix,
            "ref: refs/heads/fix/login-timeout\n",
            true,
            true,
            None,
        );

        let hit_main = find_branch_worktree_collision(&repo, "main")
            .unwrap()
            .expect("main should collide");
        assert!(hit_main.is_main);

        let hit_linked = find_branch_worktree_collision(&repo, "refs/heads/fix/login-timeout")
            .unwrap()
            .expect("linked branch should collide");
        assert_eq!(hit_linked.name, "bugfix");

        let miss = find_branch_worktree_collision(&repo, "feat/not-checked-out").unwrap();
        assert!(miss.is_none());

        let empty = find_branch_worktree_collision(&repo, "   ").unwrap();
        assert!(empty.is_none());
    }

    #[test]
    fn plans_prune_separating_unlocked_and_locked_prunable_worktrees() {
        let tmp = TempDirGuard::new("prune");
        let repo = tmp.path().join("repo");
        init_mock_repo(&repo, "ref: refs/heads/main\n");

        // Healthy linked worktree
        let wt_ok = tmp.path().join("wt-ok");
        add_mock_linked_worktree(
            &repo,
            "healthy",
            &wt_ok,
            "ref: refs/heads/ok\n",
            true,
            true,
            None,
        );

        // Missing directory, unlocked -> prunable
        let wt_gone = tmp.path().join("wt-gone");
        add_mock_linked_worktree(
            &repo,
            "stale-unlocked",
            &wt_gone,
            "ref: refs/heads/stale\n",
            false,
            false,
            None,
        );

        // Directory exists but .git link missing, locked -> locked_prunable
        let wt_broken = tmp.path().join("wt-broken");
        add_mock_linked_worktree(
            &repo,
            "stale-locked",
            &wt_broken,
            "ref: refs/heads/locked-branch\n",
            true,
            false,
            Some("on external disk"),
        );

        let plan = plan_worktree_prune(&repo).expect("plan_worktree_prune must succeed");
        assert_eq!(plan.total_worktrees, 4);
        assert_eq!(plan.healthy_count, 2);
        assert!(plan.has_prunable());

        assert_eq!(plan.prunable.len(), 1);
        assert_eq!(plan.prunable[0].name, "stale-unlocked");
        assert!(!plan.prunable[0].is_locked);
        assert!(plan.prunable[0].reason.contains("does not exist"));

        assert_eq!(plan.locked_prunable.len(), 1);
        assert_eq!(plan.locked_prunable[0].name, "stale-locked");
        assert!(plan.locked_prunable[0].is_locked);
        assert_eq!(
            plan.locked_prunable[0].lock_reason.as_deref(),
            Some("on external disk")
        );
        assert!(plan.locked_prunable[0].reason.contains("missing .git"));

        let json = plan.to_json();
        assert!(json.contains("\"totalWorktrees\":4"));
        assert!(json.contains("\"lockedPrunable\":["));
        assert!(json.contains("\"healthyCount\":2"));
    }

    #[test]
    fn rejects_non_git_directory_cleanly() {
        let tmp = TempDirGuard::new("nongit");
        let err = list_worktrees(tmp.path()).expect_err("non-git dir must fail");
        assert!(err.contains("Not a Git repository"));
    }
}
