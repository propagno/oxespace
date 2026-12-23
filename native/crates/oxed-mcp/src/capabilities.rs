//! MCP protocol version & capability negotiator, server lifecycle finite-state
//! machine with quarantine enforcement, and per-tool permission matrix (`oxed-mcp`).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// Maximum number of lifecycle transition records retained per server FSM.
const MAX_TRANSITION_HISTORY: usize = 64;

/// Errors returned by capability negotiation, lifecycle FSM transitions,
/// and quarantine/permission enforcement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum CapabilityError {
    InvalidProtocolVersion {
        raw: String,
    },
    IncompatibleProtocolVersion {
        client_versions: Vec<ProtocolVersion>,
        server_versions: Vec<ProtocolVersion>,
    },
    InvalidTransition {
        server_id: String,
        from: ServerStatus,
        to: ServerStatus,
        reason: String,
    },
    ServerQuarantined {
        server_id: String,
        reason: String,
    },
    ServerNotReady {
        server_id: String,
        status: ServerStatus,
    },
}

impl fmt::Display for CapabilityError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidProtocolVersion { raw } => {
                write!(f, "invalid MCP protocol version '{raw}' (expected YYYY-MM-DD)")
            }
            Self::IncompatibleProtocolVersion {
                client_versions,
                server_versions,
            } => {
                write!(
                    f,
                    "no mutually supported MCP protocol version (client={client_versions:?}, server={server_versions:?})"
                )
            }
            Self::InvalidTransition {
                server_id,
                from,
                to,
                reason,
            } => {
                write!(
                    f,
                    "invalid lifecycle transition for server '{server_id}': {from:?} -> {to:?} ({reason})"
                )
            }
            Self::ServerQuarantined { server_id, reason } => {
                write!(
                    f,
                    "MCP server '{server_id}' is quarantined and blocked from tool execution: {reason}"
                )
            }
            Self::ServerNotReady { server_id, status } => {
                write!(
                    f,
                    "MCP server '{server_id}' is not ready for tool execution (status={status:?})"
                )
            }
        }
    }
}

impl std::error::Error for CapabilityError {}

/// Date-stamped MCP protocol version (`YYYY-MM-DD`) ordered chronologically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ProtocolVersion {
    pub year: u16,
    pub month: u8,
    pub day: u8,
}

impl ProtocolVersion {
    /// Initial MCP specification release (`2024-11-05`).
    pub const V2024_11_05: Self = Self {
        year: 2024,
        month: 11,
        day: 5,
    };

    /// MCP Streamable HTTP & completions release (`2025-03-26`).
    pub const V2025_03_26: Self = Self {
        year: 2025,
        month: 3,
        day: 26,
    };

    /// MCP elicitation & structured tool output release (`2025-06-18`).
    pub const V2025_06_18: Self = Self {
        year: 2025,
        month: 6,
        day: 18,
    };

    /// Latest protocol version known to `oxed-mcp`.
    pub const LATEST: Self = Self::V2025_06_18;

    /// Parses a `YYYY-MM-DD` MCP protocol version string.
    pub fn parse(raw: &str) -> Result<Self, CapabilityError> {
        let parts: Vec<&str> = raw.trim().split('-').collect();
        if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
            return Err(CapabilityError::InvalidProtocolVersion {
                raw: raw.to_string(),
            });
        }
        let year: u16 = parts[0]
            .parse()
            .map_err(|_| CapabilityError::InvalidProtocolVersion {
                raw: raw.to_string(),
            })?;
        let month: u8 = parts[1]
            .parse()
            .map_err(|_| CapabilityError::InvalidProtocolVersion {
                raw: raw.to_string(),
            })?;
        let day: u8 = parts[2]
            .parse()
            .map_err(|_| CapabilityError::InvalidProtocolVersion {
                raw: raw.to_string(),
            })?;
        if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
            return Err(CapabilityError::InvalidProtocolVersion {
                raw: raw.to_string(),
            });
        }
        Ok(Self { year, month, day })
    }

    /// Formats the protocol version as `YYYY-MM-DD`.
    pub fn as_str(&self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    /// Returns all known MCP protocol versions in descending preference order.
    pub fn all_known() -> Vec<Self> {
        vec![Self::V2025_06_18, Self::V2025_03_26, Self::V2024_11_05]
    }
}

impl fmt::Display for ProtocolVersion {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }
}

/// Capabilities advertised by the MCP client during `initialize`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClientCapabilities {
    pub supported_versions: Vec<ProtocolVersion>,
    pub roots: bool,
    pub roots_list_changed: bool,
    pub sampling: bool,
    pub elicitation: bool,
    pub experimental: BTreeSet<String>,
}

impl Default for ClientCapabilities {
    fn default() -> Self {
        Self {
            supported_versions: ProtocolVersion::all_known(),
            roots: true,
            roots_list_changed: true,
            sampling: false,
            elicitation: true,
            experimental: BTreeSet::new(),
        }
    }
}

/// Capabilities advertised by an MCP server in its `initialize` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerCapabilities {
    pub supported_versions: Vec<ProtocolVersion>,
    pub tools: bool,
    pub tools_list_changed: bool,
    pub resources: bool,
    pub resources_subscribe: bool,
    pub resources_list_changed: bool,
    pub prompts: bool,
    pub prompts_list_changed: bool,
    pub logging: bool,
    pub completions: bool,
    pub experimental: BTreeSet<String>,
}

impl Default for ServerCapabilities {
    fn default() -> Self {
        Self {
            supported_versions: ProtocolVersion::all_known(),
            tools: true,
            tools_list_changed: false,
            resources: false,
            resources_subscribe: false,
            resources_list_changed: false,
            prompts: false,
            prompts_list_changed: false,
            logging: false,
            completions: false,
            experimental: BTreeSet::new(),
        }
    }
}

/// Effective feature flags agreed upon for a negotiated MCP session.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct NegotiatedFeatures {
    pub tools: bool,
    pub tools_list_changed: bool,
    pub resources: bool,
    pub resources_subscribe: bool,
    pub resources_list_changed: bool,
    pub prompts: bool,
    pub prompts_list_changed: bool,
    pub logging: bool,
    pub completions: bool,
    pub roots: bool,
    pub roots_list_changed: bool,
    pub sampling: bool,
    pub elicitation: bool,
    pub experimental: BTreeSet<String>,
}

/// Result of negotiating MCP protocol version and capabilities between client and server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NegotiatedSession {
    pub protocol_version: ProtocolVersion,
    /// `true` if the negotiated version is older than the client's highest preferred version.
    pub downgraded: bool,
    pub features: NegotiatedFeatures,
    /// Non-fatal diagnostics (e.g. version downgrade or version-gated features disabled).
    pub warnings: Vec<String>,
}

/// Negotiates the highest mutually supported MCP protocol version and computes
/// the effective feature set gated by protocol version compatibility.
pub fn negotiate_capabilities(
    client: &ClientCapabilities,
    server: &ServerCapabilities,
) -> Result<NegotiatedSession, CapabilityError> {
    let client_set: BTreeSet<ProtocolVersion> = client.supported_versions.iter().copied().collect();
    let server_set: BTreeSet<ProtocolVersion> = server.supported_versions.iter().copied().collect();

    let Some(&protocol_version) = client_set.intersection(&server_set).max() else {
        return Err(CapabilityError::IncompatibleProtocolVersion {
            client_versions: client_set.into_iter().collect(),
            server_versions: server_set.into_iter().collect(),
        });
    };

    let client_preferred = client_set.iter().copied().max().unwrap_or(protocol_version);
    let downgraded = protocol_version < client_preferred;
    let mut warnings = Vec::new();

    if downgraded {
        warnings.push(format!(
            "protocol version downgraded from {client_preferred} to {protocol_version}"
        ));
    }

    let completions = server.completions && protocol_version >= ProtocolVersion::V2025_03_26;
    if server.completions && !completions {
        warnings.push(format!(
            "server advertised 'completions', disabled under protocol {protocol_version}"
        ));
    }

    let elicitation = client.elicitation && protocol_version >= ProtocolVersion::V2025_06_18;
    if client.elicitation && !elicitation {
        warnings.push(format!(
            "client advertised 'elicitation', disabled under protocol {protocol_version}"
        ));
    }

    let experimental = client
        .experimental
        .intersection(&server.experimental)
        .cloned()
        .collect();

    let features = NegotiatedFeatures {
        tools: server.tools,
        tools_list_changed: server.tools && server.tools_list_changed,
        resources: server.resources,
        resources_subscribe: server.resources && server.resources_subscribe,
        resources_list_changed: server.resources && server.resources_list_changed,
        prompts: server.prompts,
        prompts_list_changed: server.prompts && server.prompts_list_changed,
        logging: server.logging,
        completions,
        roots: client.roots,
        roots_list_changed: client.roots && client.roots_list_changed,
        sampling: client.sampling,
        elicitation,
        experimental,
    };

    Ok(NegotiatedSession {
        protocol_version,
        downgraded,
        features,
        warnings,
    })
}

/// Lifecycle state of a managed MCP server connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ServerStatus {
    Disconnected,
    Initializing,
    Ready,
    Degraded,
    Quarantined,
}

/// Audit record of a single server lifecycle transition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LifecycleTransition {
    pub from: ServerStatus,
    pub to: ServerStatus,
    pub reason: String,
    pub at_ms: u64,
}

/// Deterministic finite-state machine governing an MCP server's lifecycle,
/// error-driven degradation, and quarantine enforcement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerLifecycleFsm {
    server_id: String,
    status: ServerStatus,
    negotiated: Option<NegotiatedSession>,
    degraded_reason: Option<String>,
    quarantine_reason: Option<String>,
    consecutive_errors: u32,
    degrade_threshold: u32,
    quarantine_threshold: u32,
    last_transition_ms: u64,
    history: Vec<LifecycleTransition>,
}

impl ServerLifecycleFsm {
    /// Creates a new server FSM starting in `ServerStatus::Disconnected`.
    pub fn new(server_id: impl Into<String>) -> Self {
        Self {
            server_id: server_id.into(),
            status: ServerStatus::Disconnected,
            negotiated: None,
            degraded_reason: None,
            quarantine_reason: None,
            consecutive_errors: 0,
            degrade_threshold: 3,
            quarantine_threshold: 5,
            last_transition_ms: 0,
            history: Vec::new(),
        }
    }

    /// Configures consecutive-error thresholds for automatic `Degraded` and `Quarantined` escalation.
    pub fn with_error_thresholds(mut self, degrade_threshold: u32, quarantine_threshold: u32) -> Self {
        let degrade = degrade_threshold.max(1);
        let quarantine = quarantine_threshold.max(degrade + 1);
        self.degrade_threshold = degrade;
        self.quarantine_threshold = quarantine;
        self
    }

    pub fn server_id(&self) -> &str {
        &self.server_id
    }

    pub fn status(&self) -> ServerStatus {
        self.status
    }

    pub fn negotiated(&self) -> Option<&NegotiatedSession> {
        self.negotiated.as_ref()
    }

    pub fn quarantine_reason(&self) -> Option<&str> {
        self.quarantine_reason.as_deref()
    }

    pub fn degraded_reason(&self) -> Option<&str> {
        self.degraded_reason.as_deref()
    }

    pub fn consecutive_errors(&self) -> u32 {
        self.consecutive_errors
    }

    pub fn is_quarantined(&self) -> bool {
        self.status == ServerStatus::Quarantined
    }

    pub fn history(&self) -> &[LifecycleTransition] {
        &self.history
    }

    pub fn last_transition_ms(&self) -> u64 {
        self.last_transition_ms
    }

    /// Transitions `Disconnected -> Initializing`.
    /// Refused if the server is `Quarantined` (must call `release_quarantine` first).
    pub fn begin_initialize(&mut self, now_ms: u64) -> Result<(), CapabilityError> {
        match self.status {
            ServerStatus::Disconnected => {
                self.record_transition(ServerStatus::Initializing, "initialize started", now_ms);
                Ok(())
            }
            ServerStatus::Quarantined => Err(CapabilityError::ServerQuarantined {
                server_id: self.server_id.clone(),
                reason: self
                    .quarantine_reason
                    .clone()
                    .unwrap_or_else(|| "quarantined".to_string()),
            }),
            other => Err(CapabilityError::InvalidTransition {
                server_id: self.server_id.clone(),
                from: other,
                to: ServerStatus::Initializing,
                reason: "server must be Disconnected to begin initialization".to_string(),
            }),
        }
    }

    /// Transitions `Initializing -> Ready` with the negotiated session.
    pub fn complete_initialize(
        &mut self,
        session: NegotiatedSession,
        now_ms: u64,
    ) -> Result<(), CapabilityError> {
        if self.status != ServerStatus::Initializing {
            return Err(CapabilityError::InvalidTransition {
                server_id: self.server_id.clone(),
                from: self.status,
                to: ServerStatus::Ready,
                reason: "server must be Initializing to complete initialization".to_string(),
            });
        }
        self.negotiated = Some(session);
        self.consecutive_errors = 0;
        self.degraded_reason = None;
        self.record_transition(ServerStatus::Ready, "initialize succeeded", now_ms);
        Ok(())
    }

    /// Transitions `Initializing -> Disconnected` when the handshake fails.
    pub fn fail_initialize(
        &mut self,
        reason: impl Into<String>,
        now_ms: u64,
    ) -> Result<(), CapabilityError> {
        if self.status != ServerStatus::Initializing {
            return Err(CapabilityError::InvalidTransition {
                server_id: self.server_id.clone(),
                from: self.status,
                to: ServerStatus::Disconnected,
                reason: "server must be Initializing to fail initialization".to_string(),
            });
        }
        self.negotiated = None;
        self.record_transition(ServerStatus::Disconnected, reason.into(), now_ms);
        Ok(())
    }

    /// Transitions `Ready -> Degraded`.
    pub fn mark_degraded(
        &mut self,
        reason: impl Into<String>,
        now_ms: u64,
    ) -> Result<(), CapabilityError> {
        let reason = reason.into();
        match self.status {
            ServerStatus::Ready => {
                self.degraded_reason = Some(reason.clone());
                self.record_transition(ServerStatus::Degraded, reason, now_ms);
                Ok(())
            }
            ServerStatus::Degraded => {
                self.degraded_reason = Some(reason);
                Ok(())
            }
            other => Err(CapabilityError::InvalidTransition {
                server_id: self.server_id.clone(),
                from: other,
                to: ServerStatus::Degraded,
                reason: "only Ready servers can transition to Degraded".to_string(),
            }),
        }
    }

    /// Transitions `Degraded -> Ready`. Cannot bypass `Quarantined`.
    pub fn recover(&mut self, now_ms: u64) -> Result<(), CapabilityError> {
        match self.status {
            ServerStatus::Degraded => {
                self.consecutive_errors = 0;
                self.degraded_reason = None;
                self.record_transition(ServerStatus::Ready, "recovered from degraded state", now_ms);
                Ok(())
            }
            ServerStatus::Quarantined => Err(CapabilityError::ServerQuarantined {
                server_id: self.server_id.clone(),
                reason: self
                    .quarantine_reason
                    .clone()
                    .unwrap_or_else(|| "quarantined".to_string()),
            }),
            other => Err(CapabilityError::InvalidTransition {
                server_id: self.server_id.clone(),
                from: other,
                to: ServerStatus::Ready,
                reason: "only Degraded servers can recover to Ready".to_string(),
            }),
        }
    }

    /// Transitions `Ready | Degraded | Initializing -> Disconnected`.
    /// Cannot clear `Quarantined` (use `release_quarantine`).
    pub fn disconnect(
        &mut self,
        reason: impl Into<String>,
        now_ms: u64,
    ) -> Result<(), CapabilityError> {
        match self.status {
            ServerStatus::Ready | ServerStatus::Degraded | ServerStatus::Initializing => {
                self.negotiated = None;
                self.degraded_reason = None;
                self.consecutive_errors = 0;
                self.record_transition(ServerStatus::Disconnected, reason.into(), now_ms);
                Ok(())
            }
            ServerStatus::Disconnected => Ok(()),
            ServerStatus::Quarantined => Err(CapabilityError::ServerQuarantined {
                server_id: self.server_id.clone(),
                reason: self
                    .quarantine_reason
                    .clone()
                    .unwrap_or_else(|| "quarantined".to_string()),
            }),
        }
    }

    /// Transitions any non-quarantined state into `Quarantined`, immediately blocking tool calls.
    pub fn quarantine(&mut self, reason: impl Into<String>, now_ms: u64) {
        let reason = reason.into();
        self.negotiated = None;
        self.quarantine_reason = Some(reason.clone());
        if self.status != ServerStatus::Quarantined {
            self.record_transition(ServerStatus::Quarantined, reason, now_ms);
        }
    }

    /// Explicitly releases a `Quarantined` server back to `Disconnected` so it may
    /// re-initialize after operator review.
    pub fn release_quarantine(
        &mut self,
        operator_reason: impl Into<String>,
        now_ms: u64,
    ) -> Result<(), CapabilityError> {
        if self.status != ServerStatus::Quarantined {
            return Err(CapabilityError::InvalidTransition {
                server_id: self.server_id.clone(),
                from: self.status,
                to: ServerStatus::Disconnected,
                reason: "server is not quarantined".to_string(),
            });
        }
        self.quarantine_reason = None;
        self.degraded_reason = None;
        self.consecutive_errors = 0;
        self.record_transition(ServerStatus::Disconnected, operator_reason.into(), now_ms);
        Ok(())
    }

    /// Records a runtime error and escalates `Ready -> Degraded -> Quarantined`
    /// once configured consecutive-error thresholds are reached.
    pub fn record_error(&mut self, reason: impl Into<String>, now_ms: u64) -> ServerStatus {
        let reason = reason.into();
        if self.status == ServerStatus::Quarantined {
            return ServerStatus::Quarantined;
        }
        self.consecutive_errors = self.consecutive_errors.saturating_add(1);
        if self.consecutive_errors >= self.quarantine_threshold {
            self.quarantine(
                format!(
                    "auto-quarantined after {} consecutive errors: {reason}",
                    self.consecutive_errors
                ),
                now_ms,
            );
        } else if self.consecutive_errors >= self.degrade_threshold
            && self.status == ServerStatus::Ready
        {
            self.degraded_reason = Some(reason.clone());
            self.record_transition(
                ServerStatus::Degraded,
                format!(
                    "degraded after {} consecutive errors: {reason}",
                    self.consecutive_errors
                ),
                now_ms,
            );
        }
        self.status
    }

    /// Records a successful call, resetting consecutive errors and auto-recovering
    /// `Degraded -> Ready` (never auto-recovers from `Quarantined`).
    pub fn record_success(&mut self, now_ms: u64) -> ServerStatus {
        if self.status == ServerStatus::Quarantined {
            return ServerStatus::Quarantined;
        }
        self.consecutive_errors = 0;
        if self.status == ServerStatus::Degraded {
            self.degraded_reason = None;
            self.record_transition(ServerStatus::Ready, "healthy call recovered server", now_ms);
        }
        self.status
    }

    /// Enforces lifecycle and quarantine gates before allowing a tool call.
    pub fn can_execute_tools(&self) -> Result<(), CapabilityError> {
        match self.status {
            ServerStatus::Ready | ServerStatus::Degraded => Ok(()),
            ServerStatus::Quarantined => Err(CapabilityError::ServerQuarantined {
                server_id: self.server_id.clone(),
                reason: self
                    .quarantine_reason
                    .clone()
                    .unwrap_or_else(|| "quarantined".to_string()),
            }),
            other => Err(CapabilityError::ServerNotReady {
                server_id: self.server_id.clone(),
                status: other,
            }),
        }
    }

    fn record_transition(&mut self, to: ServerStatus, reason: impl Into<String>, now_ms: u64) {
        let from = self.status;
        self.status = to;
        self.last_transition_ms = now_ms;
        if self.history.len() >= MAX_TRANSITION_HISTORY {
            self.history.remove(0);
        }
        self.history.push(LifecycleTransition {
            from,
            to,
            reason: reason.into(),
            at_ms: now_ms,
        });
    }
}

/// Effective permission verdict for an MCP tool call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PermissionDecision {
    Allow,
    Ask,
    Deny,
}

impl PermissionDecision {
    /// Restrictiveness rank (`Deny > Ask > Allow`) used to break ties safely.
    fn restrictiveness(self) -> u8 {
        match self {
            Self::Allow => 0,
            Self::Ask => 1,
            Self::Deny => 2,
        }
    }
}

/// Rule entry in a `ToolPermissionMatrix`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct ToolPermissionRule {
    server_pattern: String,
    tool_pattern: String,
    decision: PermissionDecision,
}

/// Policy matrix evaluating per-tool permissions (`Allow | Ask | Deny`) with
/// server-scoped overrides, wildcard patterns, and quarantine enforcement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolPermissionMatrix {
    default_decision: PermissionDecision,
    server_defaults: BTreeMap<String, PermissionDecision>,
    rules: Vec<ToolPermissionRule>,
}

impl Default for ToolPermissionMatrix {
    fn default() -> Self {
        Self::new(PermissionDecision::Ask)
    }
}

impl ToolPermissionMatrix {
    /// Creates a new matrix with the given fallback decision.
    pub fn new(default_decision: PermissionDecision) -> Self {
        Self {
            default_decision,
            server_defaults: BTreeMap::new(),
            rules: Vec::new(),
        }
    }

    /// Sets a default decision for all tools belonging to `server_id`.
    pub fn set_server_default(
        &mut self,
        server_id: impl Into<String>,
        decision: PermissionDecision,
    ) {
        self.server_defaults.insert(server_id.into(), decision);
    }

    /// Adds a tool permission rule. Supports `*` and `?` wildcards in both
    /// `server_pattern` and `tool_pattern` (e.g. `("github", "delete_*") -> Deny`).
    pub fn add_rule(
        &mut self,
        server_pattern: impl Into<String>,
        tool_pattern: impl Into<String>,
        decision: PermissionDecision,
    ) {
        self.rules.push(ToolPermissionRule {
            server_pattern: server_pattern.into(),
            tool_pattern: tool_pattern.into(),
            decision,
        });
    }

    /// Evaluates the effective permission for `(server_id, tool_name)`.
    ///
    /// Precedence:
    /// 1. Most specific matching `(server_pattern, tool_pattern)` rule
    ///    (exact server > wildcard server; exact tool > longer literal glob).
    ///    On equal specificity, the more restrictive decision (`Deny > Ask > Allow`) wins.
    /// 2. Server-level default (`set_server_default`).
    /// 3. Matrix-level fallback (`default_decision`).
    pub fn evaluate(&self, server_id: &str, tool_name: &str) -> PermissionDecision {
        let mut best: Option<((u8, usize, u8, usize), PermissionDecision)> = None;

        for rule in &self.rules {
            if glob_matches(&rule.server_pattern, server_id)
                && glob_matches(&rule.tool_pattern, tool_name)
            {
                let spec = rule_specificity(&rule.server_pattern, &rule.tool_pattern);
                let replace = match best {
                    None => true,
                    Some((best_spec, best_decision)) => {
                        spec > best_spec
                            || (spec == best_spec
                                && rule.decision.restrictiveness()
                                    > best_decision.restrictiveness())
                    }
                };
                if replace {
                    best = Some((spec, rule.decision));
                }
            }
        }

        if let Some((_, decision)) = best {
            return decision;
        }

        if let Some(&server_default) = self.server_defaults.get(server_id) {
            return server_default;
        }

        self.default_decision
    }

    /// Evaluates permission for `tool_name` while enforcing the server's lifecycle
    /// and quarantine state first. Quarantined or unready servers are always blocked.
    pub fn evaluate_with_lifecycle(
        &self,
        lifecycle: &ServerLifecycleFsm,
        tool_name: &str,
    ) -> Result<PermissionDecision, CapabilityError> {
        lifecycle.can_execute_tools()?;
        Ok(self.evaluate(lifecycle.server_id(), tool_name))
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn rule_specificity(server_pattern: &str, tool_pattern: &str) -> (u8, usize, u8, usize) {
    let server_exact = u8::from(!server_pattern.contains('*') && !server_pattern.contains('?'));
    let server_literals = server_pattern
        .chars()
        .filter(|&c| c != '*' && c != '?')
        .count();
    let tool_exact = u8::from(!tool_pattern.contains('*') && !tool_pattern.contains('?'));
    let tool_literals = tool_pattern
        .chars()
        .filter(|&c| c != '*' && c != '?')
        .count();
    (server_exact, server_literals, tool_exact, tool_literals)
}

fn glob_matches(pattern: &str, text: &str) -> bool {
    let pat: Vec<char> = pattern.chars().collect();
    let txt: Vec<char> = text.chars().collect();

    let (mut p, mut t) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while t < txt.len() {
        if p < pat.len() && (pat[p] == '?' || pat[p] == txt[t]) {
            p += 1;
            t += 1;
        } else if p < pat.len() && pat[p] == '*' {
            star_idx = Some(p);
            match_idx = t;
            p += 1;
        } else if let Some(si) = star_idx {
            p = si + 1;
            match_idx += 1;
            t = match_idx;
        } else {
            return false;
        }
    }

    while p < pat.len() && pat[p] == '*' {
        p += 1;
    }

    p == pat.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_orders_protocol_versions() {
        let v1 = ProtocolVersion::parse("2024-11-05").unwrap();
        let v2 = ProtocolVersion::parse("2025-03-26").unwrap();
        let v3 = ProtocolVersion::parse("2025-06-18").unwrap();
        assert_eq!(v1, ProtocolVersion::V2024_11_05);
        assert_eq!(v2, ProtocolVersion::V2025_03_26);
        assert_eq!(v3, ProtocolVersion::V2025_06_18);
        assert!(v1 < v2 && v2 < v3);
        assert_eq!(v3.as_str(), "2025-06-18");

        assert!(ProtocolVersion::parse("2025-13-01").is_err());
        assert!(ProtocolVersion::parse("not-a-date").is_err());
    }

    #[test]
    fn negotiates_version_downgrade_and_gates_versioned_features() {
        let mut client = ClientCapabilities::default();
        client.experimental.insert("oxe.streaming".to_string());
        client.experimental.insert("oxe.client_only".to_string());

        let mut server = ServerCapabilities {
            supported_versions: vec![ProtocolVersion::V2024_11_05],
            tools: true,
            tools_list_changed: true,
            resources: true,
            resources_subscribe: true,
            completions: true, // requires >= 2025-03-26
            ..Default::default()
        };
        server.experimental.insert("oxe.streaming".to_string());

        let session = negotiate_capabilities(&client, &server).expect("negotiation succeeds");
        assert_eq!(session.protocol_version, ProtocolVersion::V2024_11_05);
        assert!(session.downgraded);
        assert!(session.features.tools);
        assert!(session.features.resources_subscribe);
        // Gated off by downgrade to 2024-11-05
        assert!(!session.features.completions);
        assert!(!session.features.elicitation);
        assert_eq!(
            session.features.experimental,
            BTreeSet::from(["oxe.streaming".to_string()])
        );
        assert!(session.warnings.len() >= 3);
    }

    #[test]
    fn rejects_incompatible_protocol_versions() {
        let client = ClientCapabilities {
            supported_versions: vec![ProtocolVersion::V2025_06_18],
            ..Default::default()
        };
        let server = ServerCapabilities {
            supported_versions: vec![ProtocolVersion::V2024_11_05],
            ..Default::default()
        };

        let err = negotiate_capabilities(&client, &server).unwrap_err();
        assert!(matches!(
            err,
            CapabilityError::IncompatibleProtocolVersion { .. }
        ));
    }

    #[test]
    fn lifecycle_fsm_transitions_and_error_escalation() {
        let mut fsm = ServerLifecycleFsm::new("github").with_error_thresholds(2, 4);
        assert_eq!(fsm.status(), ServerStatus::Disconnected);
        assert!(fsm.can_execute_tools().is_err());

        fsm.begin_initialize(100).unwrap();
        assert_eq!(fsm.status(), ServerStatus::Initializing);

        let session =
            negotiate_capabilities(&ClientCapabilities::default(), &ServerCapabilities::default())
                .unwrap();
        fsm.complete_initialize(session, 200).unwrap();
        assert_eq!(fsm.status(), ServerStatus::Ready);
        assert!(fsm.can_execute_tools().is_ok());

        // 1st error keeps Ready; 2nd error escalates to Degraded
        assert_eq!(fsm.record_error("timeout", 300), ServerStatus::Ready);
        assert_eq!(fsm.record_error("timeout", 400), ServerStatus::Degraded);
        assert!(fsm.can_execute_tools().is_ok());

        // Success recovers Degraded -> Ready
        assert_eq!(fsm.record_success(500), ServerStatus::Ready);
        assert_eq!(fsm.consecutive_errors(), 0);

        // 4 consecutive errors auto-quarantine the server
        fsm.record_error("e1", 600);
        fsm.record_error("e2", 610);
        fsm.record_error("e3", 620);
        assert_eq!(fsm.record_error("e4", 630), ServerStatus::Quarantined);
        assert!(fsm.is_quarantined());

        // Success or normal recover/initialize MUST NOT bypass quarantine
        assert_eq!(fsm.record_success(700), ServerStatus::Quarantined);
        assert!(matches!(
            fsm.recover(710),
            Err(CapabilityError::ServerQuarantined { .. })
        ));
        assert!(matches!(
            fsm.begin_initialize(720),
            Err(CapabilityError::ServerQuarantined { .. })
        ));
        assert!(matches!(
            fsm.can_execute_tools(),
            Err(CapabilityError::ServerQuarantined { .. })
        ));

        // Explicit operator release transitions Quarantined -> Disconnected
        fsm.release_quarantine("operator audited server", 800)
            .unwrap();
        assert_eq!(fsm.status(), ServerStatus::Disconnected);
        fsm.begin_initialize(810).unwrap();
        assert_eq!(fsm.status(), ServerStatus::Initializing);
    }

    #[test]
    fn permission_matrix_evaluates_specificity_and_quarantine_blocking() {
        let mut matrix = ToolPermissionMatrix::new(PermissionDecision::Ask);
        matrix.set_server_default("local-fs", PermissionDecision::Allow);
        matrix.add_rule("*", "delete_*", PermissionDecision::Deny);
        matrix.add_rule("local-fs", "read_*", PermissionDecision::Allow);
        matrix.add_rule("local-fs", "write_*", PermissionDecision::Ask);
        matrix.add_rule("local-fs", "write_tmp", PermissionDecision::Allow);
        // Tie-breaker: Deny beats Allow at identical specificity
        matrix.add_rule("db", "query_*", PermissionDecision::Allow);
        matrix.add_rule("db", "query_*", PermissionDecision::Deny);

        assert_eq!(
            matrix.evaluate("local-fs", "read_file"),
            PermissionDecision::Allow
        );
        assert_eq!(
            matrix.evaluate("local-fs", "write_config"),
            PermissionDecision::Ask
        );
        assert_eq!(
            matrix.evaluate("local-fs", "write_tmp"),
            PermissionDecision::Allow
        );
        assert_eq!(
            matrix.evaluate("local-fs", "delete_all"),
            PermissionDecision::Deny
        );
        assert_eq!(
            matrix.evaluate("local-fs", "stat_file"),
            PermissionDecision::Allow
        );
        assert_eq!(
            matrix.evaluate("unknown-srv", "list_items"),
            PermissionDecision::Ask
        );
        assert_eq!(
            matrix.evaluate("db", "query_users"),
            PermissionDecision::Deny
        );

        // Quarantine enforcement overrides even an explicit Allow rule
        let mut fsm = ServerLifecycleFsm::new("local-fs");
        fsm.begin_initialize(10).unwrap();
        let session =
            negotiate_capabilities(&ClientCapabilities::default(), &ServerCapabilities::default())
                .unwrap();
        fsm.complete_initialize(session, 20).unwrap();
        assert_eq!(
            matrix.evaluate_with_lifecycle(&fsm, "read_file"),
            Ok(PermissionDecision::Allow)
        );

        fsm.quarantine("suspicious response signature", 30);
        assert!(matches!(
            matrix.evaluate_with_lifecycle(&fsm, "read_file"),
            Err(CapabilityError::ServerQuarantined { .. })
        ));
    }
}
