//! High-speed workspace file tree snapshot & incremental diff engine (`oxed-runtime`).

use oxed_protocol::{WorkspaceFileMeta, WorkspaceTreeDiffResult, WorkspaceTreeSnapshotResult};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::{Instant, UNIX_EPOCH};

const MAX_SNAPSHOT_FILES: usize = 25_000;
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "out",
    ".next",
    ".turbo",
    ".cache",
];

/// Captures a lightweight metadata snapshot (`path`, `size`, `mtimeMs`) of a workspace directory.
pub fn snapshot_workspace_tree(root: &str, max_files: Option<usize>) -> WorkspaceTreeSnapshotResult {
    let started = Instant::now();
    let root_path = Path::new(root);
    if !root_path.exists() {
        return WorkspaceTreeSnapshotResult {
            files: Vec::new(),
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("Workspace root does not exist".to_string()),
        };
    }

    let cap = max_files.unwrap_or(MAX_SNAPSHOT_FILES).min(MAX_SNAPSHOT_FILES);
    let mut files = Vec::new();
    let mut truncated = false;
    walk_dir(root_path, root_path, cap, &mut files, &mut truncated);
    files.sort_by(|a, b| a.path.cmp(&b.path));

    WorkspaceTreeSnapshotResult {
        files,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        error: None,
    }
}

fn walk_dir(
    root: &Path,
    dir: &Path,
    cap: usize,
    out: &mut Vec<WorkspaceFileMeta>,
    truncated: &mut bool,
) {
    if *truncated {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= cap {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            if SKIP_DIRS.contains(&name.as_ref()) {
                continue;
            }
            walk_dir(root, &path, cap, out, truncated);
        } else if meta.is_file() {
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            out.push(WorkspaceFileMeta {
                path: rel_str,
                size: meta.len(),
                mtime_ms,
            });
        }
    }
}

/// Computes `added`, `modified`, and `deleted` paths between two workspace snapshots.
pub fn diff_workspace_trees(
    before: &[WorkspaceFileMeta],
    after: &[WorkspaceFileMeta],
) -> WorkspaceTreeDiffResult {
    let before_map: HashMap<&str, &WorkspaceFileMeta> =
        before.iter().map(|f| (f.path.as_str(), f)).collect();
    let after_map: HashMap<&str, &WorkspaceFileMeta> =
        after.iter().map(|f| (f.path.as_str(), f)).collect();

    let mut added = Vec::new();
    let mut modified = Vec::new();
    let mut deleted = Vec::new();

    for (path, next) in &after_map {
        match before_map.get(path) {
            None => added.push((*path).to_string()),
            Some(prev) => {
                if prev.size != next.size || prev.mtime_ms != next.mtime_ms {
                    modified.push((*path).to_string());
                }
            }
        }
    }
    for path in before_map.keys() {
        if !after_map.contains_key(path) {
            deleted.push((*path).to_string());
        }
    }

    added.sort();
    modified.sort();
    deleted.sort();

    WorkspaceTreeDiffResult {
        added,
        modified,
        deleted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_and_diffs_workspace_changes() {
        let dir = std::env::temp_dir().join(format!("oxed-watcher-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::write(dir.join("src/a.ts"), "export const a = 1\n").unwrap();
        fs::write(dir.join("src/b.ts"), "export const b = 2\n").unwrap();
        fs::write(dir.join("node_modules/pkg/index.js"), "ignored").unwrap();

        let snap1 = snapshot_workspace_tree(dir.to_str().unwrap(), None);
        assert!(snap1.error.is_none());
        assert_eq!(snap1.files.len(), 2);

        fs::write(dir.join("src/a.ts"), "export const a = 12345\n").unwrap();
        fs::remove_file(dir.join("src/b.ts")).unwrap();
        fs::write(dir.join("src/c.ts"), "export const c = 3\n").unwrap();

        let snap2 = snapshot_workspace_tree(dir.to_str().unwrap(), None);
        let diff = diff_workspace_trees(&snap1.files, &snap2.files);
        assert_eq!(diff.added, vec!["src/c.ts"]);
        assert_eq!(diff.modified, vec!["src/a.ts"]);
        assert_eq!(diff.deleted, vec!["src/b.ts"]);

        let _ = fs::remove_dir_all(&dir);
    }
}
