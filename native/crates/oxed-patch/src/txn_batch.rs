//! Atomic two-phase multi-file patch transaction engine (`oxed-patch`).
//!
//! - **Phase 1 (Validate & Stage)**: Validates every operation up front in memory — workspace
//!   boundary / path-traversal guard (`oxed-security`), duplicate-target rejection, optional
//!   SHA-256 optimistic concurrency preconditions, and dry-run unified-patch application —
//!   before writing a single byte to disk.
//! - **Phase 2 (Backup, Atomic Write & Rollback)**: Backs up existing target files, writes new
//!   contents via sibling temporary files + atomic `rename`, and automatically rolls back every
//!   modified, created, or deleted file if any step fails.

use crate::unified::apply_unified_patch_text;
use oxed_security::validate_workspace_path;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TXN_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Kind of mutation to apply to a file within a [`PatchTransaction`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileOpKind {
    /// Apply a unified diff patch to an existing UTF-8 file.
    UnifiedPatch { patch: String },
    /// Create a new file or overwrite an existing file with exact content.
    WriteContent {
        content: String,
        create_parents: bool,
    },
    /// Delete an existing file.
    Delete,
}

/// Single file operation in a [`PatchTransaction`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilePatchOp {
    /// Workspace-relative path of the target file.
    pub relative_path: String,
    /// Optional expected SHA-256 hex digest of the existing file prior to mutation.
    pub expected_sha256: Option<String>,
    /// Mutation to apply.
    pub kind: FileOpKind,
}

impl FilePatchOp {
    /// Constructs a unified-diff patch operation for an existing file.
    pub fn unified_patch(
        relative_path: impl Into<String>,
        patch: impl Into<String>,
        expected_sha256: Option<String>,
    ) -> Self {
        Self {
            relative_path: relative_path.into(),
            expected_sha256,
            kind: FileOpKind::UnifiedPatch {
                patch: patch.into(),
            },
        }
    }

    /// Constructs a full-content write/create operation.
    pub fn write_content(
        relative_path: impl Into<String>,
        content: impl Into<String>,
        expected_sha256: Option<String>,
        create_parents: bool,
    ) -> Self {
        Self {
            relative_path: relative_path.into(),
            expected_sha256,
            kind: FileOpKind::WriteContent {
                content: content.into(),
                create_parents,
            },
        }
    }

    /// Constructs a file deletion operation.
    pub fn delete(relative_path: impl Into<String>, expected_sha256: Option<String>) -> Self {
        Self {
            relative_path: relative_path.into(),
            expected_sha256,
            kind: FileOpKind::Delete,
        }
    }
}

/// Per-file SHA-256 and diff summary returned inside [`TxnResult`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TxnFileOutcome {
    pub relative_path: String,
    pub before_sha256: Option<String>,
    pub after_sha256: Option<String>,
    pub created: bool,
    pub deleted: bool,
    pub hunks_applied: usize,
    pub additions: usize,
    pub deletions: usize,
}

/// Outcome of executing or dry-running a [`PatchTransaction`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TxnResult {
    pub ok: bool,
    pub dry_run: bool,
    pub rolled_back: bool,
    pub files: Vec<TxnFileOutcome>,
    pub error: Option<String>,
    pub rollback_errors: Vec<String>,
}

/// Atomic multi-file patch transaction bound to a workspace root directory.
#[derive(Debug, Clone)]
pub struct PatchTransaction {
    workspace_root: PathBuf,
    ops: Vec<FilePatchOp>,
    dry_run: bool,
}

struct StagedOp {
    full_path: PathBuf,
    existed: bool,
    original_bytes: Option<Vec<u8>>,
    create_parents: bool,
    new_bytes: Option<Vec<u8>>,
    outcome: TxnFileOutcome,
}

struct BackupRecord {
    full_path: PathBuf,
    backup_path: Option<PathBuf>,
    original_bytes: Option<Vec<u8>>,
    existed: bool,
    applied: bool,
}

impl PatchTransaction {
    /// Creates a new transaction targeting `workspace_root`.
    pub fn new(workspace_root: impl Into<PathBuf>) -> Self {
        Self {
            workspace_root: workspace_root.into(),
            ops: Vec::new(),
            dry_run: false,
        }
    }

    /// Enables or disables dry-run mode (runs Phase 1 validation and returns planned hashes without writing).
    pub fn dry_run(mut self, dry_run: bool) -> Self {
        self.dry_run = dry_run;
        self
    }

    /// Appends an operation to the transaction (builder style).
    pub fn add_op(mut self, op: FilePatchOp) -> Self {
        self.ops.push(op);
        self
    }

    /// Appends multiple operations to the transaction (builder style).
    pub fn with_ops(mut self, ops: impl IntoIterator<Item = FilePatchOp>) -> Self {
        self.ops.extend(ops);
        self
    }

    /// Appends an operation in place.
    pub fn push(&mut self, op: FilePatchOp) {
        self.ops.push(op);
    }

    /// Returns the queued operations.
    pub fn ops(&self) -> &[FilePatchOp] {
        &self.ops
    }

    /// Executes the two-phase commit (or Phase 1 dry-run if `dry_run` is enabled).
    pub fn commit(&self) -> TxnResult {
        self.commit_inner(None)
    }

    fn commit_inner(&self, inject_failure_at: Option<usize>) -> TxnResult {
        // --- Phase 1: Validate all operations up front in memory ---
        let root = match fs::canonicalize(&self.workspace_root) {
            Ok(p) if p.is_dir() => p,
            Ok(_) => {
                return fail_phase1(
                    self.dry_run,
                    "workspace_root is not a directory".to_string(),
                );
            }
            Err(err) => {
                return fail_phase1(
                    self.dry_run,
                    format!("workspace_root invalid: {err}"),
                );
            }
        };

        let Some(root_str) = root.to_str() else {
            return fail_phase1(
                self.dry_run,
                "workspace_root path is not valid UTF-8".to_string(),
            );
        };

        let mut seen_paths: HashSet<String> = HashSet::with_capacity(self.ops.len());
        let mut staged: Vec<StagedOp> = Vec::with_capacity(self.ops.len());

        for (idx, op) in self.ops.iter().enumerate() {
            let guard = validate_workspace_path(root_str, &op.relative_path);
            if !guard.allowed {
                return fail_phase1(
                    self.dry_run,
                    format!(
                        "op #{idx} ({}) blocked by workspace guard: {}",
                        op.relative_path,
                        guard.reason.unwrap_or_else(|| "forbidden".to_string())
                    ),
                );
            }

            let norm_rel = guard.normalized_relative.unwrap_or_default();
            if norm_rel.is_empty() {
                return fail_phase1(
                    self.dry_run,
                    format!("op #{idx} targets workspace root directly"),
                );
            }
            if !seen_paths.insert(norm_rel.clone()) {
                return fail_phase1(
                    self.dry_run,
                    format!("duplicate target path in transaction: {norm_rel}"),
                );
            }

            let full_path = root.join(&norm_rel);
            let existed = full_path.exists();
            if existed && full_path.is_dir() {
                return fail_phase1(
                    self.dry_run,
                    format!("op #{idx} ({norm_rel}) targets a directory, not a file"),
                );
            }

            let (original_bytes, before_sha256) = if existed {
                match fs::read(&full_path) {
                    Ok(bytes) => {
                        let sha = sha256_hex(&bytes);
                        (Some(bytes), Some(sha))
                    }
                    Err(err) => {
                        return fail_phase1(
                            self.dry_run,
                            format!("op #{idx} ({norm_rel}) failed to read file: {err}"),
                        );
                    }
                }
            } else {
                (None, None)
            };

            // Enforce optional SHA-256 precondition.
            if let Some(expected) = op.expected_sha256.as_deref() {
                let trimmed = expected.trim();
                if !trimmed.is_empty() {
                    match before_sha256.as_deref() {
                        Some(actual) if actual.eq_ignore_ascii_case(trimmed) => {}
                        Some(_) => {
                            return fail_phase1(
                                self.dry_run,
                                format!(
                                    "op #{idx} ({norm_rel}) sha256 precondition mismatch: file changed on disk"
                                ),
                            );
                        }
                        None => {
                            return fail_phase1(
                                self.dry_run,
                                format!(
                                    "op #{idx} ({norm_rel}) sha256 precondition failed: file does not exist"
                                ),
                            );
                        }
                    }
                }
            }

            // Stage mutation in memory.
            match &op.kind {
                FileOpKind::UnifiedPatch { patch } => {
                    let Some(ref orig_bytes) = original_bytes else {
                        return fail_phase1(
                            self.dry_run,
                            format!(
                                "op #{idx} ({norm_rel}) cannot apply unified patch: file does not exist"
                            ),
                        );
                    };
                    let orig_text = match String::from_utf8(orig_bytes.clone()) {
                        Ok(s) => s,
                        Err(err) => {
                            return fail_phase1(
                                self.dry_run,
                                format!(
                                    "op #{idx} ({norm_rel}) target file is not valid UTF-8: {err}"
                                ),
                            );
                        }
                    };
                    let preview = apply_unified_patch_text(&orig_text, patch);
                    if !preview.ok {
                        return fail_phase1(
                            self.dry_run,
                            format!(
                                "op #{idx} ({norm_rel}) patch verification failed: {}",
                                preview.error.unwrap_or_else(|| "unknown patch error".to_string())
                            ),
                        );
                    }
                    let new_bytes = preview.patched.into_bytes();
                    let after_sha = sha256_hex(&new_bytes);
                    staged.push(StagedOp {
                        full_path,
                        existed: true,
                        original_bytes,
                        create_parents: false,
                        new_bytes: Some(new_bytes),
                        outcome: TxnFileOutcome {
                            relative_path: norm_rel,
                            before_sha256,
                            after_sha256: Some(after_sha),
                            created: false,
                            deleted: false,
                            hunks_applied: preview.hunks_applied,
                            additions: preview.additions,
                            deletions: preview.deletions,
                        },
                    });
                }
                FileOpKind::WriteContent {
                    content,
                    create_parents,
                } => {
                    if !*create_parents {
                        let parent_ok = full_path
                            .parent()
                            .map(|p| p.exists() && p.is_dir())
                            .unwrap_or(false);
                        if !parent_ok {
                            return fail_phase1(
                                self.dry_run,
                                format!(
                                    "op #{idx} ({norm_rel}) parent directory does not exist and create_parents is false"
                                ),
                            );
                        }
                    }
                    let new_bytes = content.as_bytes().to_vec();
                    let after_sha = sha256_hex(&new_bytes);
                    let additions = content.lines().count();
                    let deletions = original_bytes
                        .as_deref()
                        .and_then(|b| std::str::from_utf8(b).ok())
                        .map(|s| s.lines().count())
                        .unwrap_or(0);
                    staged.push(StagedOp {
                        full_path,
                        existed,
                        original_bytes,
                        create_parents: *create_parents,
                        new_bytes: Some(new_bytes),
                        outcome: TxnFileOutcome {
                            relative_path: norm_rel,
                            before_sha256,
                            after_sha256: Some(after_sha),
                            created: !existed,
                            deleted: false,
                            hunks_applied: 0,
                            additions,
                            deletions,
                        },
                    });
                }
                FileOpKind::Delete => {
                    if !existed {
                        return fail_phase1(
                            self.dry_run,
                            format!(
                                "op #{idx} ({norm_rel}) cannot delete: file does not exist"
                            ),
                        );
                    }
                    let deletions = original_bytes
                        .as_deref()
                        .and_then(|b| std::str::from_utf8(b).ok())
                        .map(|s| s.lines().count())
                        .unwrap_or(0);
                    staged.push(StagedOp {
                        full_path,
                        existed: true,
                        original_bytes,
                        create_parents: false,
                        new_bytes: None,
                        outcome: TxnFileOutcome {
                            relative_path: norm_rel,
                            before_sha256,
                            after_sha256: None,
                            created: false,
                            deleted: true,
                            hunks_applied: 0,
                            additions: 0,
                            deletions,
                        },
                    });
                }
            }
        }

        if self.dry_run {
            return TxnResult {
                ok: true,
                dry_run: true,
                rolled_back: false,
                files: staged.into_iter().map(|s| s.outcome).collect(),
                error: None,
                rollback_errors: Vec::new(),
            };
        }

        // --- Phase 2: Create backups, apply atomically, and roll back on any failure ---
        let txn_id = format!(
            "{}-{}",
            std::process::id(),
            TXN_COUNTER.fetch_add(1, Ordering::Relaxed)
        );

        let mut backups: Vec<BackupRecord> = Vec::with_capacity(staged.len());
        for (idx, item) in staged.iter().enumerate() {
            if item.existed {
                let bak_path = sibling_path(&item.full_path, &format!(".oxetxn.{txn_id}.bak"));
                let orig = item.original_bytes.as_deref().unwrap_or(&[]);
                if let Err(err) = fs::write(&bak_path, orig) {
                    cleanup_backups(&backups);
                    return TxnResult {
                        ok: false,
                        dry_run: false,
                        rolled_back: false,
                        files: Vec::new(),
                        error: Some(format!(
                            "op #{idx} ({}) failed to create backup file: {err}",
                            item.outcome.relative_path
                        )),
                        rollback_errors: Vec::new(),
                    };
                }
                backups.push(BackupRecord {
                    full_path: item.full_path.clone(),
                    backup_path: Some(bak_path),
                    original_bytes: item.original_bytes.clone(),
                    existed: true,
                    applied: false,
                });
            } else {
                backups.push(BackupRecord {
                    full_path: item.full_path.clone(),
                    backup_path: None,
                    original_bytes: None,
                    existed: false,
                    applied: false,
                });
            }
        }

        let mut created_dirs: Vec<PathBuf> = Vec::new();

        for (idx, item) in staged.iter().enumerate() {
            let apply_res: Result<(), String> = if inject_failure_at == Some(idx) {
                Err(format!(
                    "injected write failure at op #{idx} ({})",
                    item.outcome.relative_path
                ))
            } else if let Some(ref new_bytes) = item.new_bytes {
                if item.create_parents {
                    if let Err(err) = ensure_parent_dirs(&item.full_path, &mut created_dirs) {
                        let rollback_errors = rollback(&backups, &created_dirs);
                        return TxnResult {
                            ok: false,
                            dry_run: false,
                            rolled_back: true,
                            files: Vec::new(),
                            error: Some(err),
                            rollback_errors,
                        };
                    }
                }
                let tmp_path = sibling_path(&item.full_path, &format!(".oxetxn.{txn_id}.tmp"));
                match fs::write(&tmp_path, new_bytes) {
                    Ok(()) => match fs::rename(&tmp_path, &item.full_path) {
                        Ok(()) => Ok(()),
                        Err(err) => {
                            let _ = fs::remove_file(&tmp_path);
                            Err(format!(
                                "op #{idx} ({}) failed atomic rename: {err}",
                                item.outcome.relative_path
                            ))
                        }
                    },
                    Err(err) => {
                        let _ = fs::remove_file(&tmp_path);
                        Err(format!(
                            "op #{idx} ({}) failed to write temp file: {err}",
                            item.outcome.relative_path
                        ))
                    }
                }
            } else {
                fs::remove_file(&item.full_path).map_err(|err| {
                    format!(
                        "op #{idx} ({}) failed to delete file: {err}",
                        item.outcome.relative_path
                    )
                })
            };

            match apply_res {
                Ok(()) => {
                    backups[idx].applied = true;
                }
                Err(err) => {
                    let rollback_errors = rollback(&backups, &created_dirs);
                    return TxnResult {
                        ok: false,
                        dry_run: false,
                        rolled_back: true,
                        files: Vec::new(),
                        error: Some(err),
                        rollback_errors,
                    };
                }
            }
        }

        // All operations succeeded: remove backup files.
        cleanup_backups(&backups);

        TxnResult {
            ok: true,
            dry_run: false,
            rolled_back: false,
            files: staged.into_iter().map(|s| s.outcome).collect(),
            error: None,
            rollback_errors: Vec::new(),
        }
    }
}

fn fail_phase1(dry_run: bool, error: String) -> TxnResult {
    TxnResult {
        ok: false,
        dry_run,
        rolled_back: false,
        files: Vec::new(),
        error: Some(error),
        rollback_errors: Vec::new(),
    }
}

fn sibling_path(target: &Path, suffix: &str) -> PathBuf {
    let mut name = target
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    name.push(suffix);
    target.with_file_name(name)
}

fn ensure_parent_dirs(target: &Path, created_dirs: &mut Vec<PathBuf>) -> Result<(), String> {
    let Some(parent) = target.parent() else {
        return Ok(());
    };
    if parent.exists() {
        return Ok(());
    }
    let mut to_create = Vec::new();
    let mut cur = parent;
    while !cur.exists() {
        to_create.push(cur.to_path_buf());
        match cur.parent() {
            Some(p) => cur = p,
            None => break,
        }
    }
    for dir in to_create.into_iter().rev() {
        fs::create_dir(&dir)
            .map_err(|err| format!("failed to create directory {}: {err}", dir.display()))?;
        created_dirs.push(dir);
    }
    Ok(())
}

fn cleanup_backups(backups: &[BackupRecord]) {
    for record in backups {
        if let Some(ref bak) = record.backup_path {
            let _ = fs::remove_file(bak);
        }
    }
}

fn rollback(backups: &[BackupRecord], created_dirs: &[PathBuf]) -> Vec<String> {
    let mut errors = Vec::new();

    for record in backups.iter().rev() {
        if record.applied {
            if record.existed {
                let mut restored = false;
                if let Some(ref bak) = record.backup_path {
                    if fs::rename(bak, &record.full_path).is_ok() {
                        restored = true;
                    }
                }
                if !restored {
                    if let Some(ref bytes) = record.original_bytes {
                        match fs::write(&record.full_path, bytes) {
                            Ok(()) => {
                                restored = true;
                                if let Some(ref bak) = record.backup_path {
                                    let _ = fs::remove_file(bak);
                                }
                            }
                            Err(err) => {
                                errors.push(format!(
                                    "failed to restore {}: {err}",
                                    record.full_path.display()
                                ));
                            }
                        }
                    }
                }
                if !restored && record.original_bytes.is_none() {
                    errors.push(format!(
                        "failed to restore {}: no backup available",
                        record.full_path.display()
                    ));
                }
            } else if let Err(err) = fs::remove_file(&record.full_path) {
                if err.kind() != ErrorKind::NotFound {
                    errors.push(format!(
                        "failed to remove created file {}: {err}",
                        record.full_path.display()
                    ));
                }
            }
        } else if let Some(ref bak) = record.backup_path {
            let _ = fs::remove_file(bak);
        }
    }

    for dir in created_dirs.iter().rev() {
        let _ = fs::remove_dir(dir);
    }

    errors
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh_temp_dir(label: &str) -> PathBuf {
        let id = TXN_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "oxed-txn-batch-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn commits_multi_file_patch_create_and_delete_atomically() {
        let dir = fresh_temp_dir("atomic-commit");
        fs::write(dir.join("a.txt"), "hello\nworld\n").unwrap();
        fs::write(dir.join("obsolete.txt"), "remove me\n").unwrap();

        let a_sha = sha256_hex(b"hello\nworld\n");
        let obs_sha = sha256_hex(b"remove me\n");

        let txn = PatchTransaction::new(&dir)
            .add_op(FilePatchOp::unified_patch(
                "a.txt",
                "@@ -1,2 +1,2 @@\n hello\n-world\n+oxespace\n",
                Some(a_sha.clone()),
            ))
            .add_op(FilePatchOp::write_content(
                "nested/new.txt",
                "brand new\n",
                None,
                true,
            ))
            .add_op(FilePatchOp::delete("obsolete.txt", Some(obs_sha.clone())));

        // Dry run validates and computes hashes without touching disk.
        let dry = txn.clone().dry_run(true).commit();
        assert!(dry.ok);
        assert!(dry.dry_run);
        assert!(!dry.rolled_back);
        assert_eq!(dry.files.len(), 3);
        assert_eq!(dry.files[0].before_sha256.as_deref(), Some(a_sha.as_str()));
        assert_eq!(
            dry.files[0].after_sha256.as_deref(),
            Some(sha256_hex(b"hello\noxespace\n").as_str())
        );
        assert!(dry.files[1].created);
        assert!(dry.files[2].deleted);
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "hello\nworld\n");
        assert!(!dir.join("nested/new.txt").exists());
        assert!(dir.join("obsolete.txt").exists());

        // Real commit applies all three operations.
        let res = txn.commit();
        assert!(res.ok);
        assert!(!res.dry_run);
        assert!(!res.rolled_back);
        assert!(res.rollback_errors.is_empty());
        assert_eq!(res.files.len(), 3);
        assert_eq!(
            fs::read_to_string(dir.join("a.txt")).unwrap(),
            "hello\noxespace\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("nested/new.txt")).unwrap(),
            "brand new\n"
        );
        assert!(!dir.join("obsolete.txt").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase1_rejects_precondition_mismatch_and_traversal_without_touching_disk() {
        let dir = fresh_temp_dir("phase1-reject");
        fs::write(dir.join("first.txt"), "v1\n").unwrap();
        fs::write(dir.join("second.txt"), "v1\n").unwrap();

        // Precondition failure on op #2 must prevent op #1 from being written.
        let mismatch = PatchTransaction::new(&dir)
            .add_op(FilePatchOp::write_content("first.txt", "v2\n", None, false))
            .add_op(FilePatchOp::write_content(
                "second.txt",
                "v2\n",
                Some("0000000000000000000000000000000000000000000000000000000000000000".to_string()),
                false,
            ))
            .commit();

        assert!(!mismatch.ok);
        assert!(!mismatch.rolled_back);
        assert!(mismatch.error.as_deref().unwrap_or("").contains("sha256 precondition mismatch"));
        assert_eq!(fs::read_to_string(dir.join("first.txt")).unwrap(), "v1\n");
        assert_eq!(fs::read_to_string(dir.join("second.txt")).unwrap(), "v1\n");

        // Path traversal on op #2 must prevent op #1 from being written.
        let traversal = PatchTransaction::new(&dir)
            .add_op(FilePatchOp::write_content("first.txt", "v2\n", None, false))
            .add_op(FilePatchOp::write_content(
                "../../escape.txt",
                "pwned\n",
                None,
                true,
            ))
            .commit();

        assert!(!traversal.ok);
        assert!(!traversal.rolled_back);
        assert!(traversal.error.as_deref().unwrap_or("").contains("workspace guard"));
        assert_eq!(fs::read_to_string(dir.join("first.txt")).unwrap(), "v1\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase2_write_failure_rolls_back_modified_created_and_deleted_files() {
        let dir = fresh_temp_dir("phase2-rollback");
        fs::write(dir.join("existing.txt"), "original existing\n").unwrap();
        fs::write(dir.join("to_delete.txt"), "keep me on rollback\n").unwrap();
        fs::write(dir.join("third.txt"), "third original\n").unwrap();

        let txn = PatchTransaction::new(&dir)
            .add_op(FilePatchOp::unified_patch(
                "existing.txt",
                "@@ -1,1 +1,1 @@\n-original existing\n+mutated existing\n",
                None,
            ))
            .add_op(FilePatchOp::write_content(
                "sub/created.txt",
                "temp file\n",
                None,
                true,
            ))
            .add_op(FilePatchOp::delete("to_delete.txt", None))
            .add_op(FilePatchOp::write_content(
                "third.txt",
                "mutated third\n",
                None,
                false,
            ));

        // Fail during Phase 2 at op #3 after ops #0, #1, #2 have already executed on disk.
        let res = txn.commit_inner(Some(3));
        assert!(!res.ok);
        assert!(res.rolled_back);
        assert!(res.rollback_errors.is_empty());
        assert!(res.error.as_deref().unwrap_or("").contains("injected write failure"));

        // Verify full rollback of every file and newly created directory.
        assert_eq!(
            fs::read_to_string(dir.join("existing.txt")).unwrap(),
            "original existing\n"
        );
        assert!(!dir.join("sub/created.txt").exists());
        assert!(!dir.join("sub").exists());
        assert_eq!(
            fs::read_to_string(dir.join("to_delete.txt")).unwrap(),
            "keep me on rollback\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("third.txt")).unwrap(),
            "third original\n"
        );

        // Verify no leftover .bak or .tmp files remain in the workspace root.
        let leftovers: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".oxetxn."))
            .collect();
        assert!(leftovers.is_empty(), "unexpected temp/backup files: {leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase1_rejects_duplicate_targets_and_bad_hunks() {
        let dir = fresh_temp_dir("phase1-dups-hunks");
        fs::write(dir.join("a.txt"), "alpha\n").unwrap();

        let dup = PatchTransaction::new(&dir)
            .add_op(FilePatchOp::write_content("a.txt", "one\n", None, false))
            .add_op(FilePatchOp::write_content("./a.txt", "two\n", None, false))
            .commit();
        assert!(!dup.ok);
        assert!(dup.error.as_deref().unwrap_or("").contains("duplicate target"));
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "alpha\n");

        let bad_hunk = PatchTransaction::new(&dir)
            .add_op(FilePatchOp::unified_patch(
                "a.txt",
                "@@ -1,1 +1,1 @@\n-nonexistent\n+replacement\n",
                None,
            ))
            .commit();
        assert!(!bad_hunk.ok);
        assert!(bad_hunk.error.as_deref().unwrap_or("").contains("patch verification failed"));
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "alpha\n");

        let _ = fs::remove_dir_all(&dir);
    }
}
