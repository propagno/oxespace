//! Native workspace secret leak scanner (`oxed-security`).
//! Scans text files in a workspace for leaked API keys, tokens, and private keys
//! while skipping build/vendor directories and redacting previews.

use oxed_protocol::{SecretFinding, SecretScanResult};
use regex::Regex;
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Instant;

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
const MAX_FILE_BYTES: u64 = 512 * 1024;
const DEFAULT_MAX_FINDINGS: usize = 200;

struct SecretRule {
    id: &'static str,
    regex: Regex,
}

fn rules() -> &'static [SecretRule] {
    static RULES: OnceLock<Vec<SecretRule>> = OnceLock::new();
    RULES.get_or_init(|| {
        vec![
            SecretRule {
                id: "github_pat",
                regex: Regex::new(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b").unwrap(),
            },
            SecretRule {
                id: "openai_key",
                regex: Regex::new(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b").unwrap(),
            },
            SecretRule {
                id: "anthropic_key",
                regex: Regex::new(r"\bsk-ant-[A-Za-z0-9_-]{20,}\b").unwrap(),
            },
            SecretRule {
                id: "aws_access_key",
                regex: Regex::new(r"\bAKIA[0-9A-Z]{16}\b").unwrap(),
            },
            SecretRule {
                id: "private_key_block",
                regex: Regex::new(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----").unwrap(),
            },
            SecretRule {
                id: "slack_token",
                regex: Regex::new(r"\bxox[baprs]-[0-9A-Za-z-]{16,}\b").unwrap(),
            },
        ]
    })
}

/// Scans a workspace root for potential leaked secrets, returning redacted previews.
pub fn scan_workspace_secrets(root: &str, max_findings: Option<usize>) -> SecretScanResult {
    let started = Instant::now();
    let root_path = Path::new(root);
    if !root_path.exists() {
        return SecretScanResult {
            findings: Vec::new(),
            files_scanned: 0,
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("Scan root does not exist".to_string()),
        };
    }

    let cap = max_findings.unwrap_or(DEFAULT_MAX_FINDINGS).clamp(1, 2_000);
    let mut findings = Vec::new();
    let mut files_scanned = 0usize;
    let mut truncated = false;
    walk_scan(root_path, root_path, cap, &mut findings, &mut files_scanned, &mut truncated);

    SecretScanResult {
        findings,
        files_scanned,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        error: None,
    }
}

fn walk_scan(
    root: &Path,
    dir: &Path,
    cap: usize,
    findings: &mut Vec<SecretFinding>,
    files_scanned: &mut usize,
    truncated: &mut bool,
) {
    if *truncated {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if *truncated {
            return;
        }
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            if SKIP_DIRS.contains(&name_str.as_ref()) {
                continue;
            }
            walk_scan(root, &path, cap, findings, files_scanned, truncated);
        } else if meta.is_file() && meta.len() > 0 && meta.len() <= MAX_FILE_BYTES {
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if bytes.iter().take(512).any(|&b| b == 0) {
                continue; // skip binary files
            }
            let Ok(text) = std::str::from_utf8(&bytes) else {
                continue;
            };
            *files_scanned += 1;
            let rel = path
                .strip_prefix(root)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| name_str.into_owned());

            for (idx, line) in text.lines().enumerate() {
                for rule in rules() {
                    if let Some(m) = rule.regex.find(line) {
                        if findings.len() >= cap {
                            *truncated = true;
                            return;
                        }
                        let matched = m.as_str();
                        let redacted_preview = if matched.len() > 10 {
                            format!("{}…[REDACTED]", &matched[..6])
                        } else {
                            "[REDACTED]".to_string()
                        };
                        findings.push(SecretFinding {
                            path: rel.clone(),
                            line_number: idx + 1,
                            rule: rule.id.to_string(),
                            preview: redacted_preview,
                        });
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_leaked_tokens_and_redacts_preview() {
        let dir = std::env::temp_dir().join(format!("oxed-secrets-scan-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(
            dir.join("src/config.ts"),
            "export const GH = 'ghp_1234567890abcdefghijklmnop'\nexport const OK = 'safe'\n",
        )
        .unwrap();

        let res = scan_workspace_secrets(dir.to_str().unwrap(), Some(10));
        assert!(res.error.is_none());
        assert_eq!(res.files_scanned, 1);
        assert_eq!(res.findings.len(), 1);
        assert_eq!(res.findings[0].rule, "github_pat");
        assert_eq!(res.findings[0].line_number, 1);
        assert!(!res.findings[0].preview.contains("1234567890"));

        let _ = fs::remove_dir_all(&dir);
    }
}
