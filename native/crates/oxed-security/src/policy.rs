//! Deterministic Policy & Approval Rule Evaluator powered by native `tree-sitter-bash` AST (Wave E2).

use crate::classify_shell_risk;
use oxed_protocol::PolicyEvalResult;

fn matches_rule(cmd: &str, rule: &str) -> bool {
    let trimmed = rule.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Some(prefix) = trimmed.strip_suffix('*') {
        cmd.starts_with(prefix)
    } else {
        cmd == trimmed || cmd.starts_with(&format!("{trimmed} "))
    }
}

/// Evaluates a shell command against deny/allow policy rules.
/// Invariants:
/// 1. Unanalysable syntax or protected-config touches ALWAYS fail closed (`ask` or `deny`, never auto-`allow`).
/// 2. Any subcommand matching `deny_rules` yields `deny`.
/// 3. Auto-`allow` requires EVERY subcommand in a chain/pipeline to match `allow_rules` and zero file writes/guarded files.
pub fn evaluate_shell_policy(
    line: &str,
    allow_rules: &[String],
    deny_rules: &[String],
) -> PolicyEvalResult {
    let risk = classify_shell_risk(line);

    // Check deny rules against full line and each parsed subcommand first.
    for rule in deny_rules {
        if matches_rule(line.trim(), rule)
            || risk.commands.iter().any(|c| matches_rule(c.trim(), rule))
        {
            return PolicyEvalResult {
                decision: "deny".into(),
                risk: risk.risk,
                reason: format!("Matched deny rule: {rule}"),
                guarded: risk.guarded,
                unanalysable: risk.unanalysable,
            };
        }
    }

    if risk.unanalysable {
        return PolicyEvalResult {
            decision: "ask".into(),
            risk: "high".into(),
            reason: "Command contains unanalysable syntax; explicit approval required".into(),
            guarded: risk.guarded,
            unanalysable: true,
        };
    }

    if risk.guarded {
        return PolicyEvalResult {
            decision: "ask".into(),
            risk: "high".into(),
            reason: "Command touches protected configuration files".into(),
            guarded: true,
            unanalysable: false,
        };
    }

    if !risk.writes.is_empty() {
        return PolicyEvalResult {
            decision: "ask".into(),
            risk: risk.risk,
            reason: "Command contains output file redirection".into(),
            guarded: false,
            unanalysable: false,
        };
    }

    let all_allowed = !risk.commands.is_empty()
        && risk
            .commands
            .iter()
            .all(|cmd| allow_rules.iter().any(|rule| matches_rule(cmd.trim(), rule)));

    if all_allowed {
        PolicyEvalResult {
            decision: "allow".into(),
            risk: risk.risk,
            reason: "All subcommands matched Always-Allow policy".into(),
            guarded: false,
            unanalysable: false,
        }
    } else {
        PolicyEvalResult {
            decision: "ask".into(),
            risk: risk.risk,
            reason: "Approval required by policy".into(),
            guarded: false,
            unanalysable: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_deny_allow_and_fail_closed_invariants() {
        let allow = vec!["git status".to_string(), "npm test*".to_string()];
        let deny = vec!["rm -rf*".to_string()];

        assert_eq!(
            evaluate_shell_policy("git status && npm test -- --run", &allow, &deny).decision,
            "allow"
        );
        assert_eq!(
            evaluate_shell_policy("git status && rm -rf /tmp/x", &allow, &deny).decision,
            "deny"
        );
        // Output redirect blocks auto-allow even for allowed command
        assert_eq!(
            evaluate_shell_policy("git status > out.txt", &allow, &deny).decision,
            "ask"
        );
        // Protected file blocks auto-allow
        assert_eq!(
            evaluate_shell_policy("cat .mcp.json", &["cat*".to_string()], &deny).decision,
            "ask"
        );
    }
}
