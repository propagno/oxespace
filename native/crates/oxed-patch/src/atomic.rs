//! Atomic SHA-256 precondition workspace file patcher (`oxed-patch`).
//! Enforces workspace boundary via `oxed-security::validate_workspace_path` and prevents lost updates.

use crate::unified::apply_unified_patch_text;
use oxed_protocol::PatchApplyResult;
use oxed_security::validate_workspace_path;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

/// Atomically applies a unified diff to a workspace file, optionally verifying `expected_sha256`
/// before writing (optimistic concurrency control). Supports `dry_run` mode.
pub fn apply_patch_to_workspace_file(
    workspace_root: &str,
    relative_path: &str,
    patch: &str,
    expected_sha256: Option<&str>,
    dry_run: bool,
) -> PatchApplyResult {
    let guard = validate_workspace_path(workspace_root, relative_path);
    if !guard.allowed {
        return PatchApplyResult {
            ok: false,
            dry_run,
            before_sha256: None,
            after_sha256: None,
            hunks_applied: 0,
            additions: 0,
            deletions: 0,
            error: Some(format!(
                "path blocked by workspace guard: {}",
                guard.reason.unwrap_or_else(|| "forbidden".to_string())
            )),
        };
    }

    let full_path = Path::new(workspace_root).join(relative_path);
    let original = match fs::read_to_string(&full_path) {
        Ok(s) => s,
        Err(err) => {
            return PatchApplyResult {
                ok: false,
                dry_run,
                before_sha256: None,
                after_sha256: None,
                hunks_applied: 0,
                additions: 0,
                deletions: 0,
                error: Some(format!("failed to read target file: {err}")),
            };
        }
    };

    let before_sha = sha256_hex(original.as_bytes());
    if let Some(expected) = expected_sha256 {
        if !expected.trim().is_empty() && !before_sha.eq_ignore_ascii_case(expected.trim()) {
            return PatchApplyResult {
                ok: false,
                dry_run,
                before_sha256: Some(before_sha),
                after_sha256: None,
                hunks_applied: 0,
                additions: 0,
                deletions: 0,
                error: Some("sha256 precondition mismatch: file changed on disk".to_string()),
            };
        }
    }

    let preview = apply_unified_patch_text(&original, patch);
    if !preview.ok {
        return PatchApplyResult {
            ok: false,
            dry_run,
            before_sha256: Some(before_sha),
            after_sha256: None,
            hunks_applied: preview.hunks_applied,
            additions: preview.additions,
            deletions: preview.deletions,
            error: preview.error,
        };
    }

    let after_sha = sha256_hex(preview.patched.as_bytes());

    if !dry_run {
        let tmp_path = full_path.with_extension("oxepatch.tmp");
        if let Err(err) = fs::write(&tmp_path, preview.patched.as_bytes()) {
            return PatchApplyResult {
                ok: false,
                dry_run,
                before_sha256: Some(before_sha),
                after_sha256: Some(after_sha),
                hunks_applied: preview.hunks_applied,
                additions: preview.additions,
                deletions: preview.deletions,
                error: Some(format!("failed to write temp patch file: {err}")),
            };
        }
        if let Err(err) = fs::rename(&tmp_path, &full_path) {
            let _ = fs::remove_file(&tmp_path);
            return PatchApplyResult {
                ok: false,
                dry_run,
                before_sha256: Some(before_sha),
                after_sha256: Some(after_sha),
                hunks_applied: preview.hunks_applied,
                additions: preview.additions,
                deletions: preview.deletions,
                error: Some(format!("failed to commit atomic rename: {err}")),
            };
        }
    }

    PatchApplyResult {
        ok: true,
        dry_run,
        before_sha256: Some(before_sha),
        after_sha256: Some(after_sha),
        hunks_applied: preview.hunks_applied,
        additions: preview.additions,
        deletions: preview.deletions,
        error: None,
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_sha256_precondition_and_writes_atomically() {
        let dir = std::env::temp_dir().join(format!("oxed-atomic-patch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("hello.txt");
        fs::write(&file, "hello\nworld\n").unwrap();

        let patch = "@@ -1,2 +1,2 @@\n hello\n-world\n+rust\n";

        let mismatch = apply_patch_to_workspace_file(
            dir.to_str().unwrap(),
            "hello.txt",
            patch,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
            false,
        );
        assert!(!mismatch.ok);

        let dry = apply_patch_to_workspace_file(dir.to_str().unwrap(), "hello.txt", patch, None, true);
        assert!(dry.ok);
        assert_eq!(fs::read_to_string(&file).unwrap(), "hello\nworld\n");

        let real = apply_patch_to_workspace_file(
            dir.to_str().unwrap(),
            "hello.txt",
            patch,
            dry.before_sha256.as_deref(),
            false,
        );
        assert!(real.ok);
        assert_eq!(fs::read_to_string(&file).unwrap(), "hello\nrust\n");

        let _ = fs::remove_dir_all(&dir);
    }
}
