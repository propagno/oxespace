//! Workspace path boundary & symlink escape guard (`oxed-security`).
//! Blocks directory traversal, Windows reserved device names, UNC paths, and symlink escapes.

use oxed_protocol::PathGuardResult;
use std::path::{Component, Path, PathBuf};

const RESERVED_WIN_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Validates that `candidate` resolves strictly inside `workspace_root` with no traversal or symlink escape.
pub fn validate_workspace_path(workspace_root: &str, candidate: &str) -> PathGuardResult {
    if candidate.contains('\0') {
        return deny("null_byte_in_path");
    }
    if candidate.starts_with("\\\\") || candidate.starts_with("//") {
        return deny("unc_or_device_path_forbidden");
    }

    let root = match std::fs::canonicalize(Path::new(workspace_root)) {
        Ok(p) => p,
        Err(_) => return deny("workspace_root_invalid"),
    };

    // Check reserved Windows device names in any component.
    let cand_path = Path::new(candidate);
    for comp in cand_path.components() {
        if let Component::Normal(os) = comp {
            let s = os.to_string_lossy();
            let stem = s.split('.').next().unwrap_or(&s).to_ascii_uppercase();
            if RESERVED_WIN_NAMES.contains(&stem.as_str()) {
                return deny("reserved_device_name");
            }
        }
    }

    let joined = if cand_path.is_absolute() {
        cand_path.to_path_buf()
    } else {
        root.join(cand_path)
    };

    // Canonicalize existing path or nearest existing ancestor to catch symlink escapes even for new files.
    let resolved = match canonicalize_with_nonexistent_tail(&joined) {
        Some(p) => p,
        None => return deny("cannot_resolve_path"),
    };

    if !resolved.starts_with(&root) {
        return deny("escapes_workspace_root");
    }

    let rel = resolved
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();

    let is_sensitive = is_sensitive_rel_path(&rel);

    PathGuardResult {
        allowed: true,
        normalized_relative: Some(rel),
        is_sensitive,
        reason: None,
    }
}

fn canonicalize_with_nonexistent_tail(path: &Path) -> Option<PathBuf> {
    if path.exists() {
        return std::fs::canonicalize(path).ok();
    }
    let mut missing = Vec::new();
    let mut cur = path;
    while !cur.exists() {
        let name = cur.file_name()?;
        missing.push(name.to_os_string());
        cur = cur.parent()?;
    }
    let mut base = std::fs::canonicalize(cur).ok()?;
    for part in missing.into_iter().rev() {
        let s = part.to_string_lossy();
        if s == ".." {
            base.pop();
        } else if s != "." {
            base.push(part);
        }
    }
    Some(base)
}

fn is_sensitive_rel_path(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    file_name == ".env"
        || file_name.starts_with(".env.")
        || file_name.ends_with(".pem")
        || file_name.ends_with(".key")
        || lower.starts_with(".git/")
}

fn deny(reason: &str) -> PathGuardResult {
    PathGuardResult {
        allowed: false,
        normalized_relative: None,
        is_sensitive: false,
        reason: Some(reason.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_inside_workspace_and_blocks_traversal_and_devices() {
        let dir = std::env::temp_dir().join(format!("oxed-path-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/index.ts"), "").unwrap();

        let ok = validate_workspace_path(dir.to_str().unwrap(), "src/index.ts");
        assert!(ok.allowed);
        assert_eq!(ok.normalized_relative.as_deref(), Some("src/index.ts"));
        assert!(!ok.is_sensitive);

        let env = validate_workspace_path(dir.to_str().unwrap(), ".env.local");
        assert!(env.allowed);
        assert!(env.is_sensitive);

        let escape = validate_workspace_path(dir.to_str().unwrap(), "../../etc/passwd");
        assert!(!escape.allowed);

        let device = validate_workspace_path(dir.to_str().unwrap(), "src/CON.txt");
        assert!(!device.allowed);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
