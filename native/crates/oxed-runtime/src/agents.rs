//! Native terminal screen classifier for AI coding agents
//! (Claude Code, Codex CLI, Gemini CLI, Cursor, Copilot, Antigravity).

use oxed_protocol::AgentScreenStateResult;

/// Classifies the live terminal viewport of an AI agent pane in microseconds.
pub fn classify_agent_screen(lines: &[String], agent_hint: Option<&str>) -> AgentScreenStateResult {
    let non_empty: Vec<&str> = lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();

    if non_empty.is_empty() {
        return AgentScreenStateResult {
            state: "idle".to_string(),
            agent: agent_hint.map(|s| s.to_string()),
            prompt: None,
            confidence: 0.5,
        };
    }

    let tail_start = non_empty.len().saturating_sub(14);
    let tail = &non_empty[tail_start..];
    let joined_lower = tail.join("\n").to_ascii_lowercase();

    // 1. Permission / approval prompts have highest priority (user action required).
    const PERMISSION_PATTERNS: &[&str] = &[
        "do you want to proceed",
        "allow this tool",
        "approve this command",
        "allow once",
        "allow always",
        "yes, allow",
        "press y to approve",
        "run this command?",
        "execute command?",
        "[y/n]",
        "(y/n)",
        "1. yes",
    ];
    for pat in PERMISSION_PATTERNS {
        if joined_lower.contains(pat) {
            let prompt = tail
                .iter()
                .rev()
                .find(|l| l.to_ascii_lowercase().contains(pat))
                .map(|s| (*s).to_string());
            return AgentScreenStateResult {
                state: "permission_prompt".to_string(),
                agent: detect_agent(&joined_lower, agent_hint),
                prompt,
                confidence: 0.95,
            };
        }
    }

    // 2. Active spinner / working indicators.
    const WORKING_SPINNERS: &[char] = &['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏', '◐', '◓', '◑', '◒'];
    const WORKING_PHRASES: &[&str] = &[
        "esc to interrupt",
        "ctrl+c to cancel",
        "thinking...",
        "working...",
        "running command",
        "searching files",
        "editing ",
        "analyzing",
        "generating",
    ];
    let has_spinner = tail
        .iter()
        .any(|line| line.chars().any(|c| WORKING_SPINNERS.contains(&c)));
    let has_working_phrase = WORKING_PHRASES.iter().any(|p| joined_lower.contains(p));
    if has_spinner || has_working_phrase {
        return AgentScreenStateResult {
            state: "working".to_string(),
            agent: detect_agent(&joined_lower, agent_hint),
            prompt: None,
            confidence: if has_spinner && has_working_phrase { 0.96 } else { 0.85 },
        };
    }

    // 3. Fatal / API error indicators on the tail.
    const ERROR_PHRASES: &[&str] = &[
        "rate limit exceeded",
        "authentication failed",
        "api error:",
        "error: enoent",
        "fatal:",
        "unhandled rejection",
        "quota exceeded",
    ];
    for pat in ERROR_PHRASES {
        if joined_lower.contains(pat) {
            let prompt = tail
                .iter()
                .rev()
                .find(|l| l.to_ascii_lowercase().contains(pat))
                .map(|s| (*s).to_string());
            return AgentScreenStateResult {
                state: "error".to_string(),
                agent: detect_agent(&joined_lower, agent_hint),
                prompt,
                confidence: 0.9,
            };
        }
    }

    // 4. Waiting for user prompt input.
    let last = tail.last().copied().unwrap_or("");
    let waiting_prompt = last.starts_with('❯')
        || last.starts_with('>')
        || last.starts_with("›")
        || joined_lower.contains("type a message")
        || joined_lower.contains("ask anything")
        || joined_lower.contains("send a message")
        || joined_lower.contains("enter to send");

    if waiting_prompt {
        return AgentScreenStateResult {
            state: "waiting_input".to_string(),
            agent: detect_agent(&joined_lower, agent_hint),
            prompt: Some(last.to_string()),
            confidence: 0.9,
        };
    }

    AgentScreenStateResult {
        state: "idle".to_string(),
        agent: detect_agent(&joined_lower, agent_hint),
        prompt: None,
        confidence: 0.6,
    }
}

fn detect_agent(lower: &str, hint: Option<&str>) -> Option<String> {
    if let Some(h) = hint {
        if !h.trim().is_empty() {
            return Some(h.trim().to_ascii_lowercase());
        }
    }
    if lower.contains("claude code") || lower.contains("anthropic") {
        Some("claude".to_string())
    } else if lower.contains("openai codex") || lower.contains("codex") {
        Some("codex".to_string())
    } else if lower.contains("gemini") {
        Some("gemini".to_string())
    } else if lower.contains("antigravity") || lower.contains("agy") {
        Some("antigravity".to_string())
    } else if lower.contains("cursor") {
        Some("cursor".to_string())
    } else if lower.contains("copilot") {
        Some("copilot".to_string())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_permission_prompt_over_everything_else() {
        let lines = vec![
            "Claude Code v2.0".to_string(),
            "Run bash: rm -rf ./dist".to_string(),
            "Do you want to proceed? 1. Yes / 2. No".to_string(),
        ];
        let res = classify_agent_screen(&lines, None);
        assert_eq!(res.state, "permission_prompt");
        assert_eq!(res.agent.as_deref(), Some("claude"));
        assert!(res.confidence >= 0.9);
    }

    #[test]
    fn detects_working_spinner_and_waiting_input() {
        let working = classify_agent_screen(
            &["⠋ Thinking... (esc to interrupt)".to_string()],
            Some("codex"),
        );
        assert_eq!(working.state, "working");
        assert_eq!(working.agent.as_deref(), Some("codex"));

        let waiting = classify_agent_screen(&["❯ ".to_string()], Some("claude"));
        assert_eq!(waiting.state, "waiting_input");
    }
}
