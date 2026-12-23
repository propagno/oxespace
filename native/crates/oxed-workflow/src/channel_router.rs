//! Pure-Rust Channels + OxeAgents (`personal:<slug>` and workspace agents) routing engine.
//!
//! Extracts `@mention` targets while ignoring fenced code blocks and inline backticks,
//! resolves member identities (`personal:<slug>`, canonical agent IDs, aliases, display names),
//! enforces `AccessMode` (`ReadOnly`, `ReplyOnly`, `FullAccess`, `Muted`), and prevents infinite
//! agent-to-agent loops via `max_chain_depth`, cycle detection, and `pause_chain`.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

/// Access control mode for a channel member.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccessMode {
    /// Can observe channel traffic, but cannot be dispatched to reply or execute tools.
    ReadOnly,
    /// Can be dispatched to reply when routed, but cannot execute tools or mutating actions.
    ReplyOnly,
    /// Can be dispatched to reply and execute tools.
    FullAccess,
    /// Suppressed from all channel routing and dispatch.
    Muted,
}

/// Classification of a channel participant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MemberKind {
    /// Personal OxeAgent identified by `personal:<slug>`.
    PersonalOxeAgent,
    /// Workspace-scoped agent.
    WorkspaceAgent,
    /// Human participant.
    Human,
}

/// A registered member of a channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelMember {
    /// Canonical member ID (e.g. `personal:architect`, `agent-reviewer`, `user:alice`).
    pub id: String,
    pub kind: MemberKind,
    pub display_name: String,
    pub aliases: Vec<String>,
    pub access_mode: AccessMode,
    /// When `true`, receives human messages that contain no explicit `@mention`.
    pub default_responder: bool,
}

impl ChannelMember {
    /// Returns the `<slug>` portion when this member uses a `personal:<slug>` identity.
    pub fn personal_slug(&self) -> Option<&str> {
        self.id.strip_prefix("personal:")
    }

    /// Returns `true` if this member is an automated agent (personal or workspace).
    pub fn is_agent(&self) -> bool {
        matches!(
            self.kind,
            MemberKind::PersonalOxeAgent | MemberKind::WorkspaceAgent
        )
    }
}

/// Guardrail policy governing agent-to-agent routing chains in a channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainPolicy {
    /// Maximum consecutive agent-to-agent hops permitted before pausing the chain.
    pub max_chain_depth: usize,
    /// Circuit-breaker that halts all agent-originated routing when `true`.
    pub pause_chain: bool,
    /// Whether a member may trigger itself via self-mention.
    pub allow_self_mention: bool,
    /// Maximum number of dispatch targets allowed for a single message.
    pub max_targets_per_message: usize,
}

impl Default for ChainPolicy {
    fn default() -> Self {
        Self {
            max_chain_depth: 3,
            pause_chain: false,
            allow_self_mention: false,
            max_targets_per_message: 8,
        }
    }
}

/// An incoming channel message to be routed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingMessage {
    pub message_id: String,
    pub channel_id: String,
    pub sender_id: String,
    pub sender_is_agent: bool,
    pub body: String,
    /// Current consecutive agent-to-agent hop depth (`0` for human messages).
    pub chain_depth: usize,
    /// Agent IDs already visited in the current chain (used to detect loops).
    pub chain_visited_agents: Vec<String>,
}

/// A `@mention` token extracted from a message body outside code blocks and inline backticks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedMention {
    /// Raw mention token without the leading `@`.
    pub raw: String,
    /// Byte offset of the leading `@` in the source message body.
    pub start_byte: usize,
    /// Exclusive byte offset immediately after the mention token.
    pub end_byte: usize,
}

/// Reason a candidate mention or member was not dispatched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkipReason {
    UnresolvedMention,
    SelfMentionDisallowed,
    Muted,
    ReadOnlyAccess,
    ChainPaused,
    ChainDepthExceeded {
        depth: usize,
        max_chain_depth: usize,
    },
    CycleDetected {
        agent_id: String,
    },
    TargetCapReached {
        max_targets: usize,
    },
}

/// Record of a mention or candidate target skipped during routing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedTarget {
    pub mention: String,
    pub resolved_member_id: Option<String>,
    pub reason: SkipReason,
}

/// An approved dispatch target produced by `ChannelRouter::route`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchTarget {
    pub member_id: String,
    pub member_kind: MemberKind,
    pub access_mode: AccessMode,
    pub can_reply: bool,
    pub can_execute_tools: bool,
    pub matched_via: String,
    pub next_chain_depth: usize,
}

/// Deterministic routing output for a single `IncomingMessage`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteDecision {
    pub channel_id: String,
    pub message_id: String,
    pub extracted_mentions: Vec<String>,
    pub dispatch_targets: Vec<DispatchTarget>,
    pub skipped: Vec<SkippedTarget>,
    pub chain_paused: bool,
    pub pause_reason: Option<String>,
}

/// Pure-Rust channel message router supporting `personal:<slug>` OxeAgents, workspace agents,
/// access mode enforcement, and loop-preventing chain guardrails.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelRouter {
    channel_id: String,
    policy: ChainPolicy,
    members: BTreeMap<String, ChannelMember>,
}

impl ChannelRouter {
    /// Creates a new router for `channel_id` with the given `ChainPolicy`.
    pub fn new(channel_id: impl Into<String>, policy: ChainPolicy) -> Self {
        Self {
            channel_id: channel_id.into(),
            policy,
            members: BTreeMap::new(),
        }
    }

    /// Registers or updates a channel member keyed by its canonical `id`.
    pub fn add_member(&mut self, member: ChannelMember) {
        self.members.insert(member.id.clone(), member);
    }

    /// Removes a member by canonical ID.
    pub fn remove_member(&mut self, member_id: &str) -> Option<ChannelMember> {
        self.members.remove(member_id)
    }

    /// Updates a member's `AccessMode`, returning `true` if the member existed.
    pub fn set_access_mode(&mut self, member_id: &str, mode: AccessMode) -> bool {
        if let Some(member) = self.members.get_mut(member_id) {
            member.access_mode = mode;
            true
        } else {
            false
        }
    }

    /// Toggles the `pause_chain` circuit-breaker.
    pub fn set_pause_chain(&mut self, paused: bool) {
        self.policy.pause_chain = paused;
    }

    /// Returns the active `ChainPolicy`.
    pub fn policy(&self) -> ChainPolicy {
        self.policy
    }

    /// Returns all registered members in deterministic canonical ID order.
    pub fn members(&self) -> &BTreeMap<String, ChannelMember> {
        &self.members
    }

    /// Resolves a raw mention token (without leading `@`) to a registered `ChannelMember`.
    ///
    /// Resolution priority (case-insensitive, deterministic `BTreeMap` tie-break):
    /// 1. Exact canonical `member.id` match (e.g. `personal:architect`, `agent-review`).
    /// 2. `personal:<slug>` shorthand match for `PersonalOxeAgent` members (e.g. `architect`).
    /// 3. Registered `member.aliases` match.
    /// 4. `member.display_name` match (exact or space-normalized to `-`).
    pub fn resolve_mention(&self, token: &str) -> Option<&ChannelMember> {
        let needle = token.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return None;
        }

        // 1. Canonical ID match.
        if let Some(m) = self
            .members
            .values()
            .find(|m| m.id.to_ascii_lowercase() == needle)
        {
            return Some(m);
        }

        // 2. `personal:<slug>` shorthand match.
        if let Some(m) = self.members.values().find(|m| {
            m.kind == MemberKind::PersonalOxeAgent
                && m.personal_slug()
                    .map(|slug| slug.to_ascii_lowercase() == needle)
                    .unwrap_or(false)
        }) {
            return Some(m);
        }

        // 3. Explicit alias match.
        if let Some(m) = self.members.values().find(|m| {
            m.aliases
                .iter()
                .any(|alias| alias.to_ascii_lowercase() == needle)
        }) {
            return Some(m);
        }

        // 4. Display name match (exact or spaces normalized to hyphens).
        self.members.values().find(|m| {
            let lower = m.display_name.to_ascii_lowercase();
            lower == needle || lower.replace(' ', "-") == needle
        })
    }

    /// Evaluates an `IncomingMessage` and returns a deterministic ordered `RouteDecision`.
    pub fn route(&self, msg: &IncomingMessage) -> RouteDecision {
        let mentions = extract_mentions(&msg.body);
        let extracted_mentions: Vec<String> = mentions.iter().map(|m| m.raw.clone()).collect();

        let mut dispatch_targets = Vec::new();
        let mut skipped = Vec::new();

        // Enforce agent-to-agent chain guardrails before dispatching any mention.
        if msg.sender_is_agent {
            if self.policy.pause_chain {
                for raw in &extracted_mentions {
                    let resolved = self.resolve_mention(raw).map(|m| m.id.clone());
                    skipped.push(SkippedTarget {
                        mention: raw.clone(),
                        resolved_member_id: resolved,
                        reason: SkipReason::ChainPaused,
                    });
                }
                return RouteDecision {
                    channel_id: self.channel_id.clone(),
                    message_id: msg.message_id.clone(),
                    extracted_mentions,
                    dispatch_targets,
                    skipped,
                    chain_paused: true,
                    pause_reason: Some("pause_chain_enabled".to_string()),
                };
            }

            if msg.chain_depth >= self.policy.max_chain_depth {
                for raw in &extracted_mentions {
                    let resolved = self.resolve_mention(raw).map(|m| m.id.clone());
                    skipped.push(SkippedTarget {
                        mention: raw.clone(),
                        resolved_member_id: resolved,
                        reason: SkipReason::ChainDepthExceeded {
                            depth: msg.chain_depth,
                            max_chain_depth: self.policy.max_chain_depth,
                        },
                    });
                }
                return RouteDecision {
                    channel_id: self.channel_id.clone(),
                    message_id: msg.message_id.clone(),
                    extracted_mentions,
                    dispatch_targets,
                    skipped,
                    chain_paused: true,
                    pause_reason: Some(format!(
                        "max_chain_depth_reached:{}",
                        self.policy.max_chain_depth
                    )),
                };
            }
        }

        let next_chain_depth = if msg.sender_is_agent {
            msg.chain_depth + 1
        } else {
            1
        };

        let mut seen_member_ids = HashSet::new();

        if !extracted_mentions.is_empty() {
            for raw in &extracted_mentions {
                let Some(member) = self.resolve_mention(raw) else {
                    skipped.push(SkippedTarget {
                        mention: raw.clone(),
                        resolved_member_id: None,
                        reason: SkipReason::UnresolvedMention,
                    });
                    continue;
                };

                if !seen_member_ids.insert(member.id.clone()) {
                    continue;
                }

                self.evaluate_candidate(
                    member,
                    msg,
                    raw,
                    format!("mention:@{raw}"),
                    next_chain_depth,
                    &mut dispatch_targets,
                    &mut skipped,
                );
            }
        } else if !msg.sender_is_agent {
            // Human message without explicit @mentions falls back to default responders
            // in deterministic canonical ID order.
            for member in self.members.values() {
                if !member.default_responder {
                    continue;
                }
                if !seen_member_ids.insert(member.id.clone()) {
                    continue;
                }
                self.evaluate_candidate(
                    member,
                    msg,
                    &member.id,
                    "default_responder".to_string(),
                    next_chain_depth,
                    &mut dispatch_targets,
                    &mut skipped,
                );
            }
        }

        RouteDecision {
            channel_id: self.channel_id.clone(),
            message_id: msg.message_id.clone(),
            extracted_mentions,
            dispatch_targets,
            skipped,
            chain_paused: false,
            pause_reason: None,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn evaluate_candidate(
        &self,
        member: &ChannelMember,
        msg: &IncomingMessage,
        mention_label: &str,
        matched_via: String,
        next_chain_depth: usize,
        dispatch_targets: &mut Vec<DispatchTarget>,
        skipped: &mut Vec<SkippedTarget>,
    ) {
        if !self.policy.allow_self_mention && member.id == msg.sender_id {
            skipped.push(SkippedTarget {
                mention: mention_label.to_string(),
                resolved_member_id: Some(member.id.clone()),
                reason: SkipReason::SelfMentionDisallowed,
            });
            return;
        }

        if msg.sender_is_agent
            && msg
                .chain_visited_agents
                .iter()
                .any(|visited| visited == &member.id)
        {
            skipped.push(SkippedTarget {
                mention: mention_label.to_string(),
                resolved_member_id: Some(member.id.clone()),
                reason: SkipReason::CycleDetected {
                    agent_id: member.id.clone(),
                },
            });
            return;
        }

        let (can_reply, can_execute_tools) = match member.access_mode {
            AccessMode::Muted => {
                skipped.push(SkippedTarget {
                    mention: mention_label.to_string(),
                    resolved_member_id: Some(member.id.clone()),
                    reason: SkipReason::Muted,
                });
                return;
            }
            AccessMode::ReadOnly => {
                skipped.push(SkippedTarget {
                    mention: mention_label.to_string(),
                    resolved_member_id: Some(member.id.clone()),
                    reason: SkipReason::ReadOnlyAccess,
                });
                return;
            }
            AccessMode::ReplyOnly => (true, false),
            AccessMode::FullAccess => (true, true),
        };

        if dispatch_targets.len() >= self.policy.max_targets_per_message {
            skipped.push(SkippedTarget {
                mention: mention_label.to_string(),
                resolved_member_id: Some(member.id.clone()),
                reason: SkipReason::TargetCapReached {
                    max_targets: self.policy.max_targets_per_message,
                },
            });
            return;
        }

        dispatch_targets.push(DispatchTarget {
            member_id: member.id.clone(),
            member_kind: member.kind,
            access_mode: member.access_mode,
            can_reply,
            can_execute_tools,
            matched_via,
            next_chain_depth,
        });
    }
}

/// Extracts `@mention` targets from `body` in appearance order while ignoring
/// fenced code blocks (`` ``` `` / `~~~`) and inline backtick code spans.
pub fn extract_mentions(body: &str) -> Vec<ExtractedMention> {
    let fenced_ranges = find_fenced_code_ranges(body);
    let bytes = body.as_bytes();
    let len = bytes.len();
    let mut mentions = Vec::new();
    let mut fence_idx = 0usize;
    let mut i = 0usize;

    while i < len {
        // Advance past any fenced code blocks whose end is behind `i`.
        while fence_idx < fenced_ranges.len() && fenced_ranges[fence_idx].1 <= i {
            fence_idx += 1;
        }
        // If `i` sits inside a fenced code block, skip directly to its end.
        if fence_idx < fenced_ranges.len()
            && i >= fenced_ranges[fence_idx].0
            && i < fenced_ranges[fence_idx].1
        {
            i = fenced_ranges[fence_idx].1;
            continue;
        }

        let next_fence_start = fenced_ranges
            .get(fence_idx)
            .map(|(start, _)| *start)
            .unwrap_or(len);

        // Skip inline backtick code spans (e.g. `@ignored` or ``@ignored``).
        if bytes[i] == b'`' {
            let mut tick_len = 0usize;
            while i + tick_len < next_fence_start && bytes[i + tick_len] == b'`' {
                tick_len += 1;
            }
            if let Some(close_end) =
                find_closing_backticks(bytes, i + tick_len, next_fence_start, tick_len)
            {
                i = close_end;
            } else {
                // Unclosed backtick run: treat as literal text so trailing mentions still work.
                i += tick_len;
            }
            continue;
        }

        // Parse `@mention` outside code.
        if bytes[i] == b'@' {
            let valid_before = i == 0 || is_mention_boundary_before(bytes[i - 1]);
            if valid_before && i + 1 < next_fence_start && is_mention_start(bytes[i + 1]) {
                let token_start = i + 1;
                let mut j = token_start;
                while j < next_fence_start && is_mention_char(bytes[j]) {
                    j += 1;
                }
                let mut trimmed_end = j;
                while trimmed_end > token_start
                    && matches!(bytes[trimmed_end - 1], b'.' | b':')
                {
                    trimmed_end -= 1;
                }
                if trimmed_end > token_start {
                    mentions.push(ExtractedMention {
                        raw: body[token_start..trimmed_end].to_string(),
                        start_byte: i,
                        end_byte: trimmed_end,
                    });
                }
                i = j;
                continue;
            }
        }

        i += 1;
    }

    mentions
}

fn find_fenced_code_ranges(body: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut open_fence: Option<(u8, usize, usize)> = None; // (char, len, start_byte)
    let mut offset = 0usize;

    for segment in body.split_inclusive('\n') {
        let seg_start = offset;
        let seg_end = offset + segment.len();
        offset = seg_end;

        let line = segment.trim_end_matches(['\r', '\n']);
        let trimmed_start = line.trim_start_matches([' ', '\t']);

        if let Some((fence_ch, fence_len, block_start)) = open_fence {
            if is_closing_fence(trimmed_start, fence_ch, fence_len) {
                ranges.push((block_start, seg_end));
                open_fence = None;
            }
        } else if let Some((fence_ch, fence_len)) = detect_opening_fence(trimmed_start) {
            open_fence = Some((fence_ch, fence_len, seg_start));
        }
    }

    // Unclosed fenced block extends to EOF.
    if let Some((_, _, block_start)) = open_fence {
        ranges.push((block_start, body.len()));
    }

    ranges
}

fn detect_opening_fence(trimmed_start: &str) -> Option<(u8, usize)> {
    let bytes = trimmed_start.as_bytes();
    let first = *bytes.first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = bytes.iter().take_while(|&&b| b == first).count();
    if count < 3 {
        return None;
    }
    // CommonMark: backtick fence info string cannot contain backticks.
    if first == b'`' && bytes[count..].contains(&b'`') {
        return None;
    }
    Some((first, count))
}

fn is_closing_fence(trimmed_start: &str, fence_ch: u8, min_len: usize) -> bool {
    let bytes = trimmed_start.as_bytes();
    let count = bytes.iter().take_while(|&&b| b == fence_ch).count();
    if count < min_len {
        return false;
    }
    bytes[count..].iter().all(|b| matches!(b, b' ' | b'\t'))
}

fn find_closing_backticks(
    bytes: &[u8],
    from: usize,
    limit: usize,
    tick_len: usize,
) -> Option<usize> {
    let mut k = from;
    while k < limit {
        if bytes[k] == b'`' {
            let mut run = 0usize;
            while k + run < limit && bytes[k + run] == b'`' {
                run += 1;
            }
            if run == tick_len {
                return Some(k + run);
            }
            k += run;
        } else {
            k += 1;
        }
    }
    None
}

fn is_mention_boundary_before(b: u8) -> bool {
    !(b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-' | b'/' | b':'))
}

fn is_mention_start(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn is_mention_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b':' | b'.')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn personal_agent(slug: &str, aliases: &[&str], access_mode: AccessMode) -> ChannelMember {
        ChannelMember {
            id: format!("personal:{slug}"),
            kind: MemberKind::PersonalOxeAgent,
            display_name: slug.to_string(),
            aliases: aliases.iter().map(|s| s.to_string()).collect(),
            access_mode,
            default_responder: false,
        }
    }

    fn workspace_agent(
        id: &str,
        display_name: &str,
        aliases: &[&str],
        access_mode: AccessMode,
        default_responder: bool,
    ) -> ChannelMember {
        ChannelMember {
            id: id.to_string(),
            kind: MemberKind::WorkspaceAgent,
            display_name: display_name.to_string(),
            aliases: aliases.iter().map(|s| s.to_string()).collect(),
            access_mode,
            default_responder,
        }
    }

    fn human_msg(id: &str, body: &str) -> IncomingMessage {
        IncomingMessage {
            message_id: id.to_string(),
            channel_id: "chan-eng".to_string(),
            sender_id: "user:dudu".to_string(),
            sender_is_agent: false,
            body: body.to_string(),
            chain_depth: 0,
            chain_visited_agents: Vec::new(),
        }
    }

    #[test]
    fn extracts_mentions_and_ignores_code_blocks_inline_backticks_and_emails() {
        let body = "\
Hey @personal:architect, please check `@ignored_inline` and ``@also_ignored``!
Email dev@oxespace.io should not trigger.
```rust
// @inside_fenced_backticks
let x = \"@personal:reviewer\";
```
~~~bash
echo @inside_tildes
~~~
Now ping @reviewer. and (@qa:lead): thanks!";

        let mentions = extract_mentions(body);
        let raw: Vec<&str> = mentions.iter().map(|m| m.raw.as_str()).collect();
        assert_eq!(raw, vec!["personal:architect", "reviewer", "qa:lead"]);
    }

    #[test]
    fn resolves_personal_slug_canonical_ids_aliases_and_display_names() {
        let mut router = ChannelRouter::new("chan-eng", ChainPolicy::default());
        router.add_member(personal_agent("architect", &["arch"], AccessMode::FullAccess));
        router.add_member(workspace_agent(
            "agent-sec",
            "Security Auditor",
            &["sec"],
            AccessMode::ReplyOnly,
            false,
        ));

        assert_eq!(
            router.resolve_mention("personal:architect").map(|m| m.id.as_str()),
            Some("personal:architect")
        );
        assert_eq!(
            router.resolve_mention("architect").map(|m| m.id.as_str()),
            Some("personal:architect")
        );
        assert_eq!(
            router.resolve_mention("ARCH").map(|m| m.id.as_str()),
            Some("personal:architect")
        );
        assert_eq!(
            router.resolve_mention("sec").map(|m| m.id.as_str()),
            Some("agent-sec")
        );
        assert_eq!(
            router
                .resolve_mention("security-auditor")
                .map(|m| m.id.as_str()),
            Some("agent-sec")
        );
    }

    #[test]
    fn enforces_access_modes_and_preserves_deterministic_order() {
        let mut router = ChannelRouter::new("chan-eng", ChainPolicy::default());
        router.add_member(personal_agent("full", &[], AccessMode::FullAccess));
        router.add_member(personal_agent("reply", &[], AccessMode::ReplyOnly));
        router.add_member(personal_agent("reader", &[], AccessMode::ReadOnly));
        router.add_member(personal_agent("silent", &[], AccessMode::Muted));

        let decision = router.route(&human_msg(
            "m1",
            "@reply @reader @personal:full @silent @unknown @reply",
        ));

        assert!(!decision.chain_paused);
        assert_eq!(decision.dispatch_targets.len(), 2);

        // Mention order preserved and duplicate @reply deduplicated.
        assert_eq!(decision.dispatch_targets[0].member_id, "personal:reply");
        assert!(decision.dispatch_targets[0].can_reply);
        assert!(!decision.dispatch_targets[0].can_execute_tools);

        assert_eq!(decision.dispatch_targets[1].member_id, "personal:full");
        assert!(decision.dispatch_targets[1].can_reply);
        assert!(decision.dispatch_targets[1].can_execute_tools);

        assert_eq!(decision.skipped.len(), 3);
        assert_eq!(decision.skipped[0].reason, SkipReason::ReadOnlyAccess);
        assert_eq!(decision.skipped[1].reason, SkipReason::Muted);
        assert_eq!(decision.skipped[2].reason, SkipReason::UnresolvedMention);
    }

    #[test]
    fn enforces_pause_chain_depth_limit_and_cycle_prevention() {
        let policy = ChainPolicy {
            max_chain_depth: 2,
            pause_chain: false,
            allow_self_mention: false,
            max_targets_per_message: 4,
        };
        let mut router = ChannelRouter::new("chan-eng", policy);
        router.add_member(personal_agent("a", &[], AccessMode::FullAccess));
        router.add_member(personal_agent("b", &[], AccessMode::FullAccess));
        router.add_member(personal_agent("c", &[], AccessMode::FullAccess));

        // Hop 1: agent a mentions agent b (allowed), agent a (self-disallowed), and visited agent c (cycle).
        let hop1 = IncomingMessage {
            message_id: "m2".to_string(),
            channel_id: "chan-eng".to_string(),
            sender_id: "personal:a".to_string(),
            sender_is_agent: true,
            body: "@b @a @c".to_string(),
            chain_depth: 1,
            chain_visited_agents: vec!["personal:c".to_string()],
        };
        let d1 = router.route(&hop1);
        assert!(!d1.chain_paused);
        assert_eq!(d1.dispatch_targets.len(), 1);
        assert_eq!(d1.dispatch_targets[0].member_id, "personal:b");
        assert_eq!(d1.dispatch_targets[0].next_chain_depth, 2);
        assert_eq!(d1.skipped.len(), 2);
        assert_eq!(d1.skipped[0].reason, SkipReason::SelfMentionDisallowed);
        assert_eq!(
            d1.skipped[1].reason,
            SkipReason::CycleDetected {
                agent_id: "personal:c".to_string()
            }
        );

        // Hop 2: reaches max_chain_depth (2) -> chain paused, zero dispatches.
        let hop2 = IncomingMessage {
            chain_depth: 2,
            chain_visited_agents: vec![],
            body: "@b".to_string(),
            ..hop1.clone()
        };
        let d2 = router.route(&hop2);
        assert!(d2.chain_paused);
        assert!(d2.dispatch_targets.is_empty());
        assert_eq!(
            d2.skipped[0].reason,
            SkipReason::ChainDepthExceeded {
                depth: 2,
                max_chain_depth: 2
            }
        );

        // Explicit pause_chain blocks even depth-1 agent messages, while human messages still route.
        router.set_pause_chain(true);
        let d_paused = router.route(&hop1);
        assert!(d_paused.chain_paused);
        assert_eq!(d_paused.pause_reason.as_deref(), Some("pause_chain_enabled"));
        assert!(d_paused.dispatch_targets.is_empty());

        let d_human = router.route(&human_msg("m3", "@b"));
        assert!(!d_human.chain_paused);
        assert_eq!(d_human.dispatch_targets.len(), 1);
        assert_eq!(d_human.dispatch_targets[0].member_id, "personal:b");
    }

    #[test]
    fn falls_back_to_default_responders_only_for_unmentioned_human_messages() {
        let mut router = ChannelRouter::new("chan-eng", ChainPolicy::default());
        router.add_member(workspace_agent(
            "agent-b",
            "Beta",
            &[],
            AccessMode::FullAccess,
            true,
        ));
        router.add_member(workspace_agent(
            "agent-a",
            "Alpha",
            &[],
            AccessMode::ReplyOnly,
            true,
        ));

        let d_human = router.route(&human_msg("m4", "Anyone around to review?"));
        let ids: Vec<&str> = d_human
            .dispatch_targets
            .iter()
            .map(|t| t.member_id.as_str())
            .collect();
        // Deterministic canonical ID ordering: agent-a before agent-b.
        assert_eq!(ids, vec!["agent-a", "agent-b"]);

        // Agent message without mentions does NOT trigger default responders.
        let agent_no_mention = IncomingMessage {
            message_id: "m5".to_string(),
            channel_id: "chan-eng".to_string(),
            sender_id: "agent-a".to_string(),
            sender_is_agent: true,
            body: "Status update without mentions.".to_string(),
            chain_depth: 1,
            chain_visited_agents: vec![],
        };
        let d_agent = router.route(&agent_no_mention);
        assert!(d_agent.dispatch_targets.is_empty());
    }
}
