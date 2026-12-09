//! Native shell AST parser (`tree-sitter-bash`), risk classifier, and streaming secret redactor (Wave E).
//! Eliminates `web-tree-sitter` WASM overhead while maintaining strict fail-closed parity with `shell-parse.ts`.

pub mod audit_chain;
pub mod command_guard;
pub mod dlp_redactor;
pub mod http_audit;
pub mod path_guard;
pub mod policy;
pub mod sandbox_policy;
pub mod secrets_scan;
pub use audit_chain::{
    compute_entry_hash, sha256_bytes, sha256_hex, AuditFilter, AuditLedger, AuditRecord,
    ChainVerification, GENESIS_HASH,
};
pub use command_guard::{analyze_command, CommandRisk, CommandRiskReport};
pub use dlp_redactor::{
    redact_json_str, redact_json_value, redact_sensitive_text, JsonValue, RedactOptions,
    RedactResult,
};
pub use http_audit::audit_http_command;
pub use path_guard::validate_workspace_path;
pub use policy::evaluate_shell_policy;
pub use sandbox_policy::{
    evaluate_env_access, evaluate_fs_access, evaluate_net_access, FsAccessKind, SandboxDecision,
    SandboxProfile,
};
pub use secrets_scan::scan_workspace_secrets;

use oxed_protocol::{ParsedShellResult, RedactSecretsResult, ShellRiskResult};
use regex::Regex;
use std::sync::OnceLock;
use tree_sitter::{Node, Parser};

const MAX_LINE: usize = 16_384;

const OPAQUE_KINDS: &[&str] = &[
    "variable_assignment",
    "declaration_command",
    "function_definition",
    "unset_command",
];

fn computed_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"[$`]|^\(|^<\(|^>\("#).unwrap())
}

fn redirect_op_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"^\s*\d*(>>?|&>>?|>\|)(&?)"#).unwrap())
}

fn fd_target_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"^\d+-?$"#).unwrap())
}

fn protected_file_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:^|[\\/\s"'`=(])(?:\.mcp\.json|agents\.md|claude(?:\.local)?\.md|gemini\.md|\.cursorrules|\.windsurfrules|copilot-instructions\.md|oxe\.yaml|\.gitconfig|\.claude[\\/]settings(?:\.local)?\.json|\.claude[\\/]hooks[\\/]|\.codex[\\/](?:hooks(?:\.json|[\\/])|config\.toml)|\.gemini[\\/]settings\.json|\.git[\\/](?:hooks[\\/]|config(?:\.worktree)?|info[\\/]attributes)|\.husky[\\/]|\.(?:cursor|vscode)[\\/]mcp\.json|\.cursor[\\/]rules[\\/]|\.github[\\/]copilot-instructions\.md|\.oxespace[\\/]policy\.json)(?:$|[\\/\s"'`;|&<>])"#).unwrap()
    })
}

fn secret_patterns() -> &'static [Regex] {
    static RES: OnceLock<Vec<Regex>> = OnceLock::new();
    RES.get_or_init(|| {
        vec![
            Regex::new(r#"-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----"#).unwrap(),
            Regex::new(r#"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b"#).unwrap(),
            Regex::new(r#"\bgithub_pat_[A-Za-z0-9_]{22,}\b"#).unwrap(),
            Regex::new(r#"\bsk-(?:ant-[a-zA-Z0-9_-]{20,}|proj-[a-zA-Z0-9_-]{20,}|[a-zA-Z0-9]{20,})\b"#).unwrap(),
            Regex::new(r#"\bAKIA[0-9A-Z]{16}\b"#).unwrap(),
            Regex::new(r#"(?i)\bBearer\s+[A-Za-z0-9._\-]{20,}\b"#).unwrap(),
        ]
    })
}

fn visit(node: Node<'_>, source: &[u8], out: &mut ParsedShellResult) {
    let kind = node.kind();
    if OPAQUE_KINDS.contains(&kind) {
        out.unanalysable = true;
        return;
    }
    if kind == "command" {
        match node.child_by_field_name("name") {
            Some(name_node) => {
                let name_text = name_node.utf8_text(source).unwrap_or("");
                if name_text.is_empty() || computed_name_re().is_match(name_text) {
                    out.unanalysable = true;
                } else if let Ok(cmd_text) = node.utf8_text(source) {
                    out.commands.push(cmd_text.to_string());
                }
            }
            None => {
                out.unanalysable = true;
            }
        }
    } else if kind == "file_redirect" {
        let text = node.utf8_text(source).unwrap_or("");
        if let Some(caps) = redirect_op_re().captures(text) {
            let amp = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            let target = node
                .child_by_field_name("destination")
                .and_then(|d| d.utf8_text(source).ok())
                .unwrap_or("");
            if !(amp == "&" && fd_target_re().is_match(target)) {
                out.writes.push(target.to_string());
            }
        }
    }

    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        visit(child, source, out);
    }
}

/// Parses a bash command line with native `tree-sitter-bash` (fail-closed parity with `shell-parse.ts`).
pub fn parse_shell_command(line: &str) -> ParsedShellResult {
    if line.len() > MAX_LINE {
        return ParsedShellResult {
            commands: Vec::new(),
            writes: Vec::new(),
            unanalysable: true,
        };
    }

    let mut parser = Parser::new();
    let language = tree_sitter_bash::LANGUAGE.into();
    if parser.set_language(&language).is_err() {
        return ParsedShellResult {
            commands: Vec::new(),
            writes: Vec::new(),
            unanalysable: true,
        };
    }

    let Some(tree) = parser.parse(line, None) else {
        return ParsedShellResult {
            commands: Vec::new(),
            writes: Vec::new(),
            unanalysable: true,
        };
    };

    let root = tree.root_node();
    let mut out = ParsedShellResult {
        commands: Vec::new(),
        writes: Vec::new(),
        unanalysable: false,
    };

    if root.has_error() {
        out.unanalysable = true;
        return out;
    }

    visit(root, line.as_bytes(), &mut out);
    if out.commands.is_empty() && !out.unanalysable {
        out.unanalysable = true;
    }
    out
}

/// Deterministic shell command risk classification powered by native `tree-sitter-bash` AST.
pub fn classify_shell_risk(line: &str) -> ShellRiskResult {
    let parsed = parse_shell_command(line);
    let guarded = protected_file_re().is_match(line);
    if parsed.unanalysable {
        return ShellRiskResult {
            risk: "high".into(),
            reversible: false,
            guarded,
            unanalysable: true,
            commands: parsed.commands,
            writes: parsed.writes,
        };
    }

    const RED_HEADS: &[&str] = &[
        "rm", "rmdir", "del", "erase", "rd", "remove-item", "ri", "dd", "mkfs", "format",
        "shutdown", "reboot", "sudo", "su", "chown", "chmod", "kill", "killall", "taskkill",
        "stop-process", "eval", "iex", "invoke-expression",
    ];
    const READ_ONLY_HEADS: &[&str] = &[
        "cd", "echo", "ls", "dir", "pwd", "cat", "head", "tail", "findstr", "wc", "tr", "cut",
        "cmp", "which", "basename", "dirname", "realpath", "readlink", "stat", "file", "du", "df",
        "sleep", "nl", "grep", "rg", "tree",
    ];

    let mut is_high = guarded;
    let mut all_read_only = parsed.writes.is_empty();

    for cmd in &parsed.commands {
        let head = cmd
            .split_whitespace()
            .next()
            .unwrap_or("")
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let head = head
            .trim_end_matches(".exe")
            .trim_end_matches(".cmd")
            .trim_end_matches(".bat");

        if RED_HEADS.contains(&head) {
            is_high = true;
            all_read_only = false;
        } else if !READ_ONLY_HEADS.contains(&head) {
            all_read_only = false;
        }
    }

    let (risk, reversible) = if is_high {
        ("high".into(), false)
    } else if all_read_only {
        ("low".into(), true)
    } else {
        ("medium".into(), true)
    };

    ShellRiskResult {
        risk,
        reversible,
        guarded,
        unanalysable: false,
        commands: parsed.commands,
        writes: parsed.writes,
    }
}

/// Fast compiled-regex secret redaction matching OXESpace's secret token classes.
pub fn redact_secrets(text: &str) -> RedactSecretsResult {
    let mut current = text.to_string();
    let mut redacted_count = 0usize;
    for re in secret_patterns() {
        let matches = re.find_iter(&current).count();
        if matches > 0 {
            redacted_count += matches;
            current = re.replace_all(&current, "[REDACTED]").into_owned();
        }
    }
    RedactSecretsResult {
        text: current,
        redacted: redacted_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_simple_and_piped_commands_and_redirects() {
        let res = parse_shell_command("git status && cat foo.txt > out.txt 2>&1");
        assert!(!res.unanalysable);
        assert_eq!(res.commands.len(), 2);
        assert_eq!(res.writes, vec!["out.txt"]);
    }

    #[test]
    fn fails_closed_on_assignments_and_computed_names() {
        assert!(parse_shell_command("FOO=bar").unanalysable);
        assert!(parse_shell_command("$CMD --flag").unanalysable);
        assert!(parse_shell_command("function evil() { rm -rf /; }").unanalysable);
        assert!(parse_shell_command("echo \"unterminated").unanalysable);
    }

    #[test]
    fn classifies_risk_and_redacts_secrets() {
        let low = classify_shell_risk("ls -la && pwd");
        assert_eq!(low.risk, "low");
        assert!(!low.guarded);

        let high = classify_shell_risk("rm -rf ./dist");
        assert_eq!(high.risk, "high");

        let guarded = classify_shell_risk("cat .mcp.json");
        assert!(guarded.guarded);
        assert_eq!(guarded.risk, "high");

        let secret = redact_secrets("token=ghp_1234567890abcdefghij1234567890");
        assert_eq!(secret.redacted, 1);
        assert!(secret.text.contains("[REDACTED]"));
        assert!(!secret.text.contains("ghp_"));
    }
}
