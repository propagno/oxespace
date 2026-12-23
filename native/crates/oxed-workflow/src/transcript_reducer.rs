//! Deterministic, single-pass reducer over conversation event streams (`oxed-workflow`).
//!
//! Produces a compact [`TranscriptSummary`] (counts, pending approvals with auto-policy
//! silencing, cumulative tokens, estimated USD cost, active state, last activity timestamp)
//! and groups event streams into compact [`TurnDigest`] records via [`group_turns`].

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::policy_eval::{
    evaluate_approval_policy, ApprovalPolicy, ApprovalRequest, DecisionKind, PolicyMode, ToolKind,
};

/// Maximum number of characters retained in [`TurnDigest::user_prompt_preview`].
const MAX_PROMPT_PREVIEW_CHARS: usize = 160;

/// Fallback per-token USD rates used only when a `Usage` event omits `cost_usd`.
const DEFAULT_INPUT_USD_PER_TOKEN: f64 = 3.0 / 1_000_000.0;
const DEFAULT_OUTPUT_USD_PER_TOKEN: f64 = 15.0 / 1_000_000.0;
const DEFAULT_CACHED_USD_PER_TOKEN: f64 = 0.30 / 1_000_000.0;

/// Message author role in a conversation stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    User,
    Assistant,
    System,
}

/// Lifecycle state of an individual tool call event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolCallStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

/// Lifecycle state of an approval event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalStatus {
    Pending,
    Approved,
    Denied,
    AutoApproved,
    Cancelled,
}

/// Active operational state of the conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConversationActiveState {
    #[default]
    Idle,
    Running,
    WaitingApproval,
    Error,
}

/// Normalized event in a conversation transcript stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ConversationEvent {
    Message {
        timestamp_ms: u64,
        role: MessageRole,
        content: String,
    },
    Tool {
        timestamp_ms: u64,
        call_id: String,
        tool_name: String,
        status: ToolCallStatus,
    },
    Approval {
        timestamp_ms: u64,
        id: String,
        tool_name: String,
        #[serde(default)]
        kind: Option<ToolKind>,
        #[serde(default)]
        command: Option<String>,
        #[serde(default)]
        paths: Vec<String>,
        status: ApprovalStatus,
        #[serde(default)]
        policy_mode: Option<PolicyMode>,
        #[serde(default)]
        silent: bool,
    },
    Usage {
        timestamp_ms: u64,
        input_tokens: u64,
        output_tokens: u64,
        #[serde(default)]
        cached_tokens: u64,
        #[serde(default)]
        cost_usd: Option<f64>,
    },
    Status {
        timestamp_ms: u64,
        state: ConversationActiveState,
        #[serde(default)]
        policy_mode: Option<PolicyMode>,
    },
    Error {
        timestamp_ms: u64,
        message: String,
    },
}

impl ConversationEvent {
    /// Returns the event's millisecond timestamp.
    pub fn timestamp_ms(&self) -> u64 {
        match self {
            Self::Message { timestamp_ms, .. }
            | Self::Tool { timestamp_ms, .. }
            | Self::Approval { timestamp_ms, .. }
            | Self::Usage { timestamp_ms, .. }
            | Self::Status { timestamp_ms, .. }
            | Self::Error { timestamp_ms, .. } => *timestamp_ms,
        }
    }
}

/// An unresolved approval request that still requires user interaction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingApproval {
    pub id: String,
    pub tool_name: String,
    pub requested_at: u64,
}

/// Aggregated single-pass summary of a conversation event stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct TranscriptSummary {
    pub turn_count: usize,
    pub message_count: usize,
    pub tool_call_count: usize,
    pub failed_tool_count: usize,
    pub pending_approvals: Vec<PendingApproval>,
    pub silenced_approval_count: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_tokens: u64,
    pub estimated_cost_usd: f64,
    pub active_state: ConversationActiveState,
    pub last_activity_at: Option<u64>,
}

/// Compact digest of a single user-initiated turn in a conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnDigest {
    pub turn_index: usize,
    pub user_prompt_preview: String,
    pub tools_invoked: Vec<String>,
    pub assistant_response_len: usize,
    pub duration_ms: u64,
    pub started_at: u64,
    pub ended_at: u64,
}

/// Reduces a conversation event stream into a [`TranscriptSummary`] in a single deterministic pass.
pub fn reduce_transcript(events: &[ConversationEvent]) -> TranscriptSummary {
    reduce_transcript_with_policy(events, None)
}

/// Reduces a conversation event stream with an optional [`ApprovalPolicy`] used to
/// automatically silence approvals already resolved by auto-policies
/// (`full-access`, `always-allow`, `auto-approve-reads`).
pub fn reduce_transcript_with_policy(
    events: &[ConversationEvent],
    policy: Option<&ApprovalPolicy>,
) -> TranscriptSummary {
    let mut summary = TranscriptSummary::default();
    let mut seen_tools: HashMap<&str, ToolCallStatus> = HashMap::new();
    let mut active_policy_mode: Option<PolicyMode> = policy.map(|p| p.mode);
    let mut base_state = ConversationActiveState::Idle;

    for event in events {
        let ts = event.timestamp_ms();
        summary.last_activity_at = Some(match summary.last_activity_at {
            Some(prev) => prev.max(ts),
            None => ts,
        });

        match event {
            ConversationEvent::Message { role, .. } => {
                summary.message_count += 1;
                if *role == MessageRole::User {
                    summary.turn_count += 1;
                    base_state = ConversationActiveState::Running;
                }
            }
            ConversationEvent::Tool {
                call_id, status, ..
            } => {
                match seen_tools.get(call_id.as_str()).copied() {
                    None => {
                        summary.tool_call_count += 1;
                        if *status == ToolCallStatus::Failed {
                            summary.failed_tool_count += 1;
                        }
                        seen_tools.insert(call_id.as_str(), *status);
                    }
                    Some(prev_status) => {
                        if prev_status != ToolCallStatus::Failed
                            && *status == ToolCallStatus::Failed
                        {
                            summary.failed_tool_count += 1;
                        }
                        seen_tools.insert(call_id.as_str(), *status);
                    }
                }
                if *status == ToolCallStatus::Running
                    && base_state != ConversationActiveState::Error
                {
                    base_state = ConversationActiveState::Running;
                }
            }
            ConversationEvent::Approval {
                id,
                tool_name,
                kind,
                command,
                paths,
                status,
                policy_mode,
                silent,
                timestamp_ms,
            } => {
                if let Some(mode) = *policy_mode {
                    active_policy_mode = Some(mode);
                }
                match status {
                    ApprovalStatus::Pending => {
                        let auto_silenced = *silent
                            || is_silenced_by_policy(
                                policy,
                                policy_mode.or(active_policy_mode),
                                tool_name,
                                *kind,
                                command.as_deref(),
                                paths,
                            );

                        if auto_silenced {
                            summary.silenced_approval_count += 1;
                            summary.pending_approvals.retain(|p| p.id != *id);
                        } else if !summary.pending_approvals.iter().any(|p| p.id == *id) {
                            summary.pending_approvals.push(PendingApproval {
                                id: id.clone(),
                                tool_name: tool_name.clone(),
                                requested_at: *timestamp_ms,
                            });
                        }
                    }
                    ApprovalStatus::AutoApproved => {
                        summary.silenced_approval_count += 1;
                        summary.pending_approvals.retain(|p| p.id != *id);
                    }
                    ApprovalStatus::Approved
                    | ApprovalStatus::Denied
                    | ApprovalStatus::Cancelled => {
                        summary.pending_approvals.retain(|p| p.id != *id);
                        if summary.pending_approvals.is_empty()
                            && base_state == ConversationActiveState::WaitingApproval
                        {
                            base_state = ConversationActiveState::Running;
                        }
                    }
                }
            }
            ConversationEvent::Usage {
                input_tokens,
                output_tokens,
                cached_tokens,
                cost_usd,
                ..
            } => {
                summary.input_tokens = summary.input_tokens.saturating_add(*input_tokens);
                summary.output_tokens = summary.output_tokens.saturating_add(*output_tokens);
                summary.cached_tokens = summary.cached_tokens.saturating_add(*cached_tokens);
                let delta_cost = match cost_usd {
                    Some(c) if c.is_finite() && *c >= 0.0 => *c,
                    _ => {
                        (*input_tokens as f64) * DEFAULT_INPUT_USD_PER_TOKEN
                            + (*output_tokens as f64) * DEFAULT_OUTPUT_USD_PER_TOKEN
                            + (*cached_tokens as f64) * DEFAULT_CACHED_USD_PER_TOKEN
                    }
                };
                summary.estimated_cost_usd += delta_cost;
            }
            ConversationEvent::Status {
                state, policy_mode, ..
            } => {
                if let Some(mode) = *policy_mode {
                    active_policy_mode = Some(mode);
                }
                base_state = *state;
            }
            ConversationEvent::Error { .. } => {
                base_state = ConversationActiveState::Error;
            }
        }
    }

    summary.active_state = if base_state == ConversationActiveState::Error {
        ConversationActiveState::Error
    } else if !summary.pending_approvals.is_empty() {
        ConversationActiveState::WaitingApproval
    } else if base_state == ConversationActiveState::WaitingApproval {
        // Pending approvals were all resolved or silenced; do not leave stale WaitingApproval.
        ConversationActiveState::Running
    } else {
        base_state
    };

    summary
}

/// Groups a conversation event stream into compact [`TurnDigest`] records.
///
/// Each `Message` with [`MessageRole::User`] starts a new turn. Events arriving before
/// the first user message are ignored. Tool names within a turn are deduplicated while
/// preserving first-invocation order.
pub fn group_turns(events: &[ConversationEvent]) -> Vec<TurnDigest> {
    let mut turns: Vec<TurnDigest> = Vec::new();
    let mut current_tools: HashSet<String> = HashSet::new();

    for event in events {
        let ts = event.timestamp_ms();
        match event {
            ConversationEvent::Message {
                role: MessageRole::User,
                content,
                ..
            } => {
                current_tools.clear();
                turns.push(TurnDigest {
                    turn_index: turns.len() + 1,
                    user_prompt_preview: build_prompt_preview(content),
                    tools_invoked: Vec::new(),
                    assistant_response_len: 0,
                    duration_ms: 0,
                    started_at: ts,
                    ended_at: ts,
                });
            }
            ConversationEvent::Message {
                role: MessageRole::Assistant,
                content,
                ..
            } => {
                if let Some(turn) = turns.last_mut() {
                    turn.assistant_response_len += content.chars().count();
                    update_turn_bounds(turn, ts);
                }
            }
            ConversationEvent::Tool { tool_name, .. } => {
                if let Some(turn) = turns.last_mut() {
                    if current_tools.insert(tool_name.clone()) {
                        turn.tools_invoked.push(tool_name.clone());
                    }
                    update_turn_bounds(turn, ts);
                }
            }
            ConversationEvent::Message {
                role: MessageRole::System,
                ..
            }
            | ConversationEvent::Approval { .. }
            | ConversationEvent::Usage { .. }
            | ConversationEvent::Status { .. }
            | ConversationEvent::Error { .. } => {
                if let Some(turn) = turns.last_mut() {
                    update_turn_bounds(turn, ts);
                }
            }
        }
    }

    turns
}

fn is_silenced_by_policy(
    explicit_policy: Option<&ApprovalPolicy>,
    effective_mode: Option<PolicyMode>,
    tool_name: &str,
    kind: Option<ToolKind>,
    command: Option<&str>,
    paths: &[String],
) -> bool {
    let req = ApprovalRequest {
        tool_name: tool_name.to_string(),
        kind,
        command: command.map(str::to_string),
        paths: paths.to_vec(),
    };

    if let Some(pol) = explicit_policy {
        let verdict = evaluate_approval_policy(pol, &req);
        return verdict.decision == DecisionKind::Allow && verdict.silent;
    }

    if let Some(mode) = effective_mode {
        if mode.supports_silent_approval() {
            let derived = ApprovalPolicy::new(mode);
            let verdict = evaluate_approval_policy(&derived, &req);
            return verdict.decision == DecisionKind::Allow && verdict.silent;
        }
    }

    false
}

fn update_turn_bounds(turn: &mut TurnDigest, ts: u64) {
    if ts > turn.ended_at {
        turn.ended_at = ts;
    }
    turn.duration_ms = turn.ended_at.saturating_sub(turn.started_at);
}

fn build_prompt_preview(content: &str) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let char_count = collapsed.chars().count();
    if char_count <= MAX_PROMPT_PREVIEW_CHARS {
        return collapsed;
    }
    let truncated: String = collapsed
        .chars()
        .take(MAX_PROMPT_PREVIEW_CHARS.saturating_sub(3))
        .collect();
    format!("{}...", truncated.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(ts: u64, role: MessageRole, content: &str) -> ConversationEvent {
        ConversationEvent::Message {
            timestamp_ms: ts,
            role,
            content: content.to_string(),
        }
    }

    fn tool(ts: u64, call_id: &str, tool_name: &str, status: ToolCallStatus) -> ConversationEvent {
        ConversationEvent::Tool {
            timestamp_ms: ts,
            call_id: call_id.to_string(),
            tool_name: tool_name.to_string(),
            status,
        }
    }

    #[test]
    fn reduces_full_conversation_summary_in_single_pass() {
        let events = vec![
            msg(1_000, MessageRole::User, "Fix the bug in parser"),
            tool(1_100, "c1", "read_file", ToolCallStatus::Running),
            tool(1_200, "c1", "read_file", ToolCallStatus::Completed),
            tool(1_300, "c2", "run_command", ToolCallStatus::Running),
            tool(1_500, "c2", "run_command", ToolCallStatus::Failed),
            ConversationEvent::Usage {
                timestamp_ms: 1_600,
                input_tokens: 1_200,
                output_tokens: 450,
                cached_tokens: 300,
                cost_usd: Some(0.0125),
            },
            msg(1_700, MessageRole::Assistant, "Found and fixed the bug."),
            ConversationEvent::Status {
                timestamp_ms: 1_800,
                state: ConversationActiveState::Idle,
                policy_mode: None,
            },
        ];

        let summary = reduce_transcript(&events);
        assert_eq!(summary.turn_count, 1);
        assert_eq!(summary.message_count, 2);
        assert_eq!(summary.tool_call_count, 2);
        assert_eq!(summary.failed_tool_count, 1);
        assert!(summary.pending_approvals.is_empty());
        assert_eq!(summary.input_tokens, 1_200);
        assert_eq!(summary.output_tokens, 450);
        assert_eq!(summary.cached_tokens, 300);
        assert!((summary.estimated_cost_usd - 0.0125).abs() < 1e-9);
        assert_eq!(summary.active_state, ConversationActiveState::Idle);
        assert_eq!(summary.last_activity_at, Some(1_800));
    }

    #[test]
    fn silences_approvals_under_auto_policies_and_keeps_unapproved_pending() {
        let events = vec![
            msg(100, MessageRole::User, "Inspect and edit"),
            ConversationEvent::Approval {
                timestamp_ms: 110,
                id: "req-read".to_string(),
                tool_name: "read_file".to_string(),
                kind: Some(ToolKind::Read),
                command: None,
                paths: vec!["src/lib.rs".to_string()],
                status: ApprovalStatus::Pending,
                policy_mode: Some(PolicyMode::AutoApproveReads),
                silent: false,
            },
            ConversationEvent::Approval {
                timestamp_ms: 120,
                id: "req-write".to_string(),
                tool_name: "edit_file".to_string(),
                kind: Some(ToolKind::Write),
                command: None,
                paths: vec!["src/lib.rs".to_string()],
                status: ApprovalStatus::Pending,
                policy_mode: Some(PolicyMode::AutoApproveReads),
                silent: false,
            },
        ];

        let summary = reduce_transcript(&events);
        assert_eq!(summary.silenced_approval_count, 1);
        assert_eq!(summary.pending_approvals.len(), 1);
        assert_eq!(summary.pending_approvals[0].id, "req-write");
        assert_eq!(
            summary.active_state,
            ConversationActiveState::WaitingApproval
        );

        // Under full-access, both approvals are silenced and state stays Running.
        let full_policy = ApprovalPolicy::new(PolicyMode::FullAccess);
        let full_summary = reduce_transcript_with_policy(&events, Some(&full_policy));
        assert_eq!(full_summary.silenced_approval_count, 2);
        assert!(full_summary.pending_approvals.is_empty());
        assert_eq!(full_summary.active_state, ConversationActiveState::Running);
    }

    #[test]
    fn resolves_pending_approval_and_handles_error_state() {
        let events = vec![
            msg(10, MessageRole::User, "Run tests"),
            ConversationEvent::Approval {
                timestamp_ms: 20,
                id: "a1".to_string(),
                tool_name: "run_command".to_string(),
                kind: Some(ToolKind::Exec),
                command: Some("cargo test".to_string()),
                paths: vec![],
                status: ApprovalStatus::Pending,
                policy_mode: Some(PolicyMode::Ask),
                silent: false,
            },
            ConversationEvent::Approval {
                timestamp_ms: 30,
                id: "a1".to_string(),
                tool_name: "run_command".to_string(),
                kind: Some(ToolKind::Exec),
                command: Some("cargo test".to_string()),
                paths: vec![],
                status: ApprovalStatus::Approved,
                policy_mode: None,
                silent: false,
            },
            ConversationEvent::Error {
                timestamp_ms: 40,
                message: "provider disconnected".to_string(),
            },
        ];

        let summary = reduce_transcript(&events);
        assert!(summary.pending_approvals.is_empty());
        assert_eq!(summary.active_state, ConversationActiveState::Error);
        assert_eq!(summary.last_activity_at, Some(40));
    }

    #[test]
    fn groups_multiple_turns_with_deduped_tools_and_safe_utf8_preview() {
        let long_prompt = format!("  {}  ", "é".repeat(200));
        let events = vec![
            ConversationEvent::Status {
                timestamp_ms: 50,
                state: ConversationActiveState::Idle,
                policy_mode: None,
            },
            msg(100, MessageRole::User, &long_prompt),
            tool(120, "t1", "read_file", ToolCallStatus::Running),
            tool(130, "t1", "read_file", ToolCallStatus::Completed),
            tool(140, "t2", "grep_search", ToolCallStatus::Completed),
            msg(250, MessageRole::Assistant, "Done!"),
            msg(500, MessageRole::User, "Second   turn\nwith   spaces"),
            tool(550, "t3", "edit_file", ToolCallStatus::Completed),
            msg(900, MessageRole::Assistant, "Updated 1234"),
        ];

        let digests = group_turns(&events);
        assert_eq!(digests.len(), 2);

        assert_eq!(digests[0].turn_index, 1);
        assert!(digests[0].user_prompt_preview.ends_with("..."));
        assert_eq!(
            digests[0].user_prompt_preview.chars().count(),
            MAX_PROMPT_PREVIEW_CHARS
        );
        assert_eq!(digests[0].tools_invoked, vec!["read_file", "grep_search"]);
        assert_eq!(digests[0].assistant_response_len, 5);
        assert_eq!(digests[0].duration_ms, 150);

        assert_eq!(digests[1].turn_index, 2);
        assert_eq!(digests[1].user_prompt_preview, "Second turn with spaces");
        assert_eq!(digests[1].tools_invoked, vec!["edit_file"]);
        assert_eq!(digests[1].assistant_response_len, 12);
        assert_eq!(digests[1].duration_ms, 400);
    }

    #[test]
    fn estimates_cost_when_usage_omits_explicit_cost() {
        let events = vec![ConversationEvent::Usage {
            timestamp_ms: 100,
            input_tokens: 1_000_000,
            output_tokens: 100_000,
            cached_tokens: 0,
            cost_usd: None,
        }];
        let summary = reduce_transcript(&events);
        // 1M * $3/1M + 0.1M * $15/1M = $3.00 + $1.50 = $4.50
        assert!((summary.estimated_cost_usd - 4.5).abs() < 1e-9);
    }
}
