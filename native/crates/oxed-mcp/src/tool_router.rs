//! Multi-server MCP tool namespace router, circuit breaker, concurrency governor,
//! and per-server health/latency telemetry (`oxed-mcp`).

use crate::registry::McpToolDescriptor;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;

/// Canonical separator between server identifier and tool name (`server__tool`).
pub const CANONICAL_SEPARATOR: &str = "__";

/// Maximum number of recent latency samples retained per server for percentile estimation.
const MAX_LATENCY_SAMPLES: usize = 256;

/// Builds a canonical namespaced tool name (`{server_id}__{tool_name}`).
pub fn canonical_tool_name(server_id: &str, tool_name: &str) -> String {
    format!("{server_id}{CANONICAL_SEPARATOR}{tool_name}")
}

/// Splits a canonical `server__tool` identifier into `(server_id, tool_name)`.
pub fn parse_canonical_name(name: &str) -> Option<(&str, &str)> {
    let (server, tool) = name.split_once(CANONICAL_SEPARATOR)?;
    if server.is_empty() || tool.is_empty() {
        return None;
    }
    Some((server, tool))
}

/// Configuration for a server's circuit breaker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CircuitBreakerConfig {
    /// Number of consecutive failures required to trip the circuit from `Closed` to `Open`.
    pub failure_threshold: u32,
    /// Initial backoff duration (ms) when the circuit opens for the first time.
    pub base_backoff_ms: u64,
    /// Upper bound on exponential backoff duration (ms).
    pub max_backoff_ms: u64,
    /// Maximum concurrent probe calls permitted while in `HalfOpen`.
    pub half_open_max_probes: u32,
}

impl Default for CircuitBreakerConfig {
    fn default() -> Self {
        Self {
            failure_threshold: 3,
            base_backoff_ms: 1_000,
            max_backoff_ms: 60_000,
            half_open_max_probes: 1,
        }
    }
}

/// Circuit breaker state for an MCP server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CircuitState {
    Closed,
    Open { retry_after_ms: u64 },
    HalfOpen,
}

#[derive(Debug, Clone)]
struct CircuitBreaker {
    config: CircuitBreakerConfig,
    state: CircuitState,
    consecutive_failures: u32,
    open_trips: u32,
    half_open_in_flight: u32,
}

impl CircuitBreaker {
    fn new(config: CircuitBreakerConfig) -> Self {
        Self {
            config,
            state: CircuitState::Closed,
            consecutive_failures: 0,
            open_trips: 0,
            half_open_in_flight: 0,
        }
    }

    fn effective_state(&self, now_ms: u64) -> CircuitState {
        match self.state {
            CircuitState::Open { retry_after_ms } if now_ms >= retry_after_ms => {
                CircuitState::HalfOpen
            }
            other => other,
        }
    }

    fn try_acquire(&mut self, server_id: &str, now_ms: u64) -> Result<bool, RouteError> {
        match self.state {
            CircuitState::Closed => Ok(false),
            CircuitState::Open { retry_after_ms } => {
                if now_ms >= retry_after_ms {
                    self.state = CircuitState::HalfOpen;
                    self.half_open_in_flight = 1;
                    Ok(true)
                } else {
                    Err(RouteError::CircuitOpen {
                        server_id: server_id.to_string(),
                        retry_after_ms,
                    })
                }
            }
            CircuitState::HalfOpen => {
                let cap = self.config.half_open_max_probes.max(1);
                if self.half_open_in_flight < cap {
                    self.half_open_in_flight += 1;
                    Ok(true)
                } else {
                    Err(RouteError::CircuitHalfOpenBusy {
                        server_id: server_id.to_string(),
                    })
                }
            }
        }
    }

    fn release_half_open_probe(&mut self) {
        self.half_open_in_flight = self.half_open_in_flight.saturating_sub(1);
    }

    fn record_success(&mut self) {
        self.state = CircuitState::Closed;
        self.consecutive_failures = 0;
        self.open_trips = 0;
        self.half_open_in_flight = 0;
    }

    fn record_failure(&mut self, now_ms: u64) {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        match self.state {
            CircuitState::HalfOpen => {
                self.trip_open(now_ms);
            }
            CircuitState::Closed => {
                let threshold = self.config.failure_threshold.max(1);
                if self.consecutive_failures >= threshold {
                    self.trip_open(now_ms);
                }
            }
            CircuitState::Open { .. } => {
                self.trip_open(now_ms);
            }
        }
    }

    fn trip_open(&mut self, now_ms: u64) {
        self.open_trips = self.open_trips.saturating_add(1);
        let exp = self.open_trips.saturating_sub(1).min(30);
        let multiplier = 1u64 << exp;
        let backoff = self
            .config
            .base_backoff_ms
            .saturating_mul(multiplier)
            .min(self.config.max_backoff_ms.max(self.config.base_backoff_ms));
        self.state = CircuitState::Open {
            retry_after_ms: now_ms.saturating_add(backoff),
        };
        self.half_open_in_flight = 0;
    }
}

/// Registration descriptor for an MCP server managed by [`McpToolRouter`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerRegistration {
    pub server_id: String,
    pub capabilities: HashSet<String>,
    /// Maximum concurrent in-flight tool calls allowed on this server (`0` means unlimited).
    pub max_concurrent: usize,
    pub circuit_breaker: CircuitBreakerConfig,
    pub enabled: bool,
}

impl ServerRegistration {
    pub fn new(server_id: impl Into<String>) -> Self {
        Self {
            server_id: server_id.into(),
            capabilities: HashSet::new(),
            max_concurrent: 8,
            circuit_breaker: CircuitBreakerConfig::default(),
            enabled: true,
        }
    }
}

/// A tool registered under a specific server with its canonical `server__tool` name.
#[derive(Debug, Clone)]
pub struct RoutedTool {
    pub server_id: String,
    pub tool_name: String,
    pub canonical_name: String,
    pub descriptor: McpToolDescriptor,
    pub required_capabilities: HashSet<String>,
}

/// Filtering policy applied when listing or resolving tools.
#[derive(Debug, Clone, Default)]
pub struct ToolFilter {
    /// Every capability in this set must be advertised by the owning server.
    pub required_capabilities: HashSet<String>,
    /// If `Some`, only tools whose canonical name, raw tool name, or server ID is in the set pass.
    pub allowlist: Option<HashSet<String>>,
    /// Tools whose canonical name, raw tool name, or server ID is in this set are excluded.
    pub denylist: HashSet<String>,
    /// Whether `list_tools` should include tools on servers whose circuit is currently `Open`.
    pub include_open_circuits: bool,
}

impl ToolFilter {
    fn matches(&self, tool: &RoutedTool, server_caps: &HashSet<String>) -> Result<(), String> {
        if !self.required_capabilities.is_subset(server_caps) {
            return Err("server missing required filter capabilities".to_string());
        }
        if !tool.required_capabilities.is_subset(server_caps) {
            return Err("server missing tool required capabilities".to_string());
        }
        if self.denylist.contains(&tool.canonical_name)
            || self.denylist.contains(&tool.tool_name)
            || self.denylist.contains(&tool.server_id)
        {
            return Err("tool is excluded by denylist".to_string());
        }
        if let Some(allow) = &self.allowlist {
            let allowed = allow.contains(&tool.canonical_name)
                || allow.contains(&tool.tool_name)
                || allow.contains(&tool.server_id);
            if !allowed {
                return Err("tool is not present in allowlist".to_string());
            }
        }
        Ok(())
    }
}

/// Result of resolving a requested tool name to a concrete server and tool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedRoute {
    pub server_id: String,
    pub tool_name: String,
    pub canonical_name: String,
}

/// Permit representing an active in-flight call slot on a target server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallPermit {
    pub server_id: String,
    pub tool_name: String,
    pub canonical_name: String,
    pub started_at_ms: u64,
    pub is_half_open_probe: bool,
}

/// Routing, policy, circuit breaker, or concurrency error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum RouteError {
    ToolNotFound {
        name: String,
    },
    AmbiguousToolName {
        name: String,
        candidates: Vec<String>,
    },
    ServerNotFound {
        server_id: String,
    },
    ServerDisabled {
        server_id: String,
    },
    FilteredOut {
        name: String,
        reason: String,
    },
    CircuitOpen {
        server_id: String,
        retry_after_ms: u64,
    },
    CircuitHalfOpenBusy {
        server_id: String,
    },
    ConcurrencyLimitReached {
        server_id: String,
        max_concurrent: usize,
    },
}

impl fmt::Display for RouteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ToolNotFound { name } => write!(f, "tool '{name}' not found"),
            Self::AmbiguousToolName { name, candidates } => write!(
                f,
                "tool name '{name}' is ambiguous; use canonical name: {}",
                candidates.join(", ")
            ),
            Self::ServerNotFound { server_id } => write!(f, "server '{server_id}' not found"),
            Self::ServerDisabled { server_id } => write!(f, "server '{server_id}' is disabled"),
            Self::FilteredOut { name, reason } => {
                write!(f, "tool '{name}' filtered out: {reason}")
            }
            Self::CircuitOpen {
                server_id,
                retry_after_ms,
            } => write!(
                f,
                "circuit open for server '{server_id}' until {retry_after_ms}ms"
            ),
            Self::CircuitHalfOpenBusy { server_id } => {
                write!(f, "half-open probe limit reached for server '{server_id}'")
            }
            Self::ConcurrencyLimitReached {
                server_id,
                max_concurrent,
            } => write!(
                f,
                "concurrency limit ({max_concurrent}) reached for server '{server_id}'"
            ),
        }
    }
}

impl std::error::Error for RouteError {}

/// Point-in-time health, circuit, concurrency, and latency telemetry for a server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ServerHealthSnapshot {
    pub server_id: String,
    pub enabled: bool,
    pub circuit_state: CircuitState,
    pub consecutive_failures: u32,
    pub in_flight: usize,
    pub max_concurrent: usize,
    pub registered_tools: usize,
    pub total_calls: u64,
    pub successful_calls: u64,
    pub failed_calls: u64,
    pub error_rate: f64,
    pub avg_latency_ms: f64,
    pub p50_latency_ms: Option<u64>,
    pub p95_latency_ms: Option<u64>,
    pub max_latency_ms: Option<u64>,
}

#[derive(Debug, Default)]
struct ServerTelemetry {
    total_calls: u64,
    successful_calls: u64,
    failed_calls: u64,
    total_latency_ms: u128,
    max_latency_ms: Option<u64>,
    recent_latencies: VecDeque<u64>,
}

impl ServerTelemetry {
    fn record(&mut self, succeeded: bool, latency_ms: u64) {
        self.total_calls = self.total_calls.saturating_add(1);
        if succeeded {
            self.successful_calls = self.successful_calls.saturating_add(1);
        } else {
            self.failed_calls = self.failed_calls.saturating_add(1);
        }
        self.total_latency_ms = self.total_latency_ms.saturating_add(u128::from(latency_ms));
        self.max_latency_ms = Some(
            self.max_latency_ms
                .map_or(latency_ms, |prev| prev.max(latency_ms)),
        );
        if self.recent_latencies.len() >= MAX_LATENCY_SAMPLES {
            self.recent_latencies.pop_front();
        }
        self.recent_latencies.push_back(latency_ms);
    }

    fn percentiles(&self) -> (Option<u64>, Option<u64>) {
        if self.recent_latencies.is_empty() {
            return (None, None);
        }
        let mut sorted: Vec<u64> = self.recent_latencies.iter().copied().collect();
        sorted.sort_unstable();
        let p50 = percentile_from_sorted(&sorted, 50);
        let p95 = percentile_from_sorted(&sorted, 95);
        (Some(p50), Some(p95))
    }
}

fn percentile_from_sorted(sorted: &[u64], pct: usize) -> u64 {
    let n = sorted.len();
    // Nearest-rank percentile, 1-indexed clamped to [0, n - 1]
    let rank = (n * pct).div_ceil(100);
    let idx = rank.saturating_sub(1).min(n - 1);
    sorted[idx]
}

#[derive(Debug)]
struct ServerEntry {
    registration: ServerRegistration,
    breaker: CircuitBreaker,
    in_flight: usize,
    telemetry: ServerTelemetry,
    tool_canonical_names: HashSet<String>,
}

/// Multi-server MCP tool namespace router with circuit breaking, concurrency caps,
/// capability/allowlist/denylist filtering, and health telemetry.
#[derive(Debug, Default)]
pub struct McpToolRouter {
    servers: HashMap<String, ServerEntry>,
    /// Canonical `server__tool` -> [`RoutedTool`].
    tools_by_canonical: HashMap<String, RoutedTool>,
    /// Raw `tool_name` -> set of canonical names across servers.
    canonical_by_raw: HashMap<String, HashSet<String>>,
}

impl McpToolRouter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers or updates an MCP server's configuration.
    /// Existing tools and telemetry are preserved when updating an already-registered server.
    pub fn register_server(&mut self, registration: ServerRegistration) {
        let server_id = registration.server_id.clone();
        if let Some(existing) = self.servers.get_mut(&server_id) {
            existing.breaker.config = registration.circuit_breaker;
            existing.registration = registration;
        } else {
            let breaker = CircuitBreaker::new(registration.circuit_breaker);
            self.servers.insert(
                server_id,
                ServerEntry {
                    registration,
                    breaker,
                    in_flight: 0,
                    telemetry: ServerTelemetry::default(),
                    tool_canonical_names: HashSet::new(),
                },
            );
        }
    }

    /// Unregisters a server and removes all of its tools from the routing table.
    pub fn unregister_server(&mut self, server_id: &str) -> bool {
        let Some(entry) = self.servers.remove(server_id) else {
            return false;
        };
        for canonical in entry.tool_canonical_names {
            if let Some(tool) = self.tools_by_canonical.remove(&canonical) {
                if let Some(set) = self.canonical_by_raw.get_mut(&tool.tool_name) {
                    set.remove(&canonical);
                    if set.is_empty() {
                        self.canonical_by_raw.remove(&tool.tool_name);
                    }
                }
            }
        }
        true
    }

    /// Enables or disables a registered server.
    pub fn set_server_enabled(&mut self, server_id: &str, enabled: bool) -> bool {
        let Some(entry) = self.servers.get_mut(server_id) else {
            return false;
        };
        entry.registration.enabled = enabled;
        true
    }

    /// Registers a tool under an existing server, returning its canonical `server__tool` name.
    pub fn register_tool(
        &mut self,
        server_id: &str,
        descriptor: McpToolDescriptor,
        required_capabilities: HashSet<String>,
    ) -> Result<String, RouteError> {
        let Some(server) = self.servers.get_mut(server_id) else {
            return Err(RouteError::ServerNotFound {
                server_id: server_id.to_string(),
            });
        };

        let tool_name = descriptor.name.clone();
        let canonical = canonical_tool_name(server_id, &tool_name);
        let routed = RoutedTool {
            server_id: server_id.to_string(),
            tool_name: tool_name.clone(),
            canonical_name: canonical.clone(),
            descriptor,
            required_capabilities,
        };

        server.tool_canonical_names.insert(canonical.clone());
        self.tools_by_canonical.insert(canonical.clone(), routed);
        self.canonical_by_raw
            .entry(tool_name)
            .or_default()
            .insert(canonical.clone());

        Ok(canonical)
    }

    /// Registers multiple tools under an existing server.
    pub fn register_tools(
        &mut self,
        server_id: &str,
        descriptors: impl IntoIterator<Item = McpToolDescriptor>,
    ) -> Result<Vec<String>, RouteError> {
        if !self.servers.contains_key(server_id) {
            return Err(RouteError::ServerNotFound {
                server_id: server_id.to_string(),
            });
        }
        let mut canonicals = Vec::new();
        for desc in descriptors {
            canonicals.push(self.register_tool(server_id, desc, HashSet::new())?);
        }
        Ok(canonicals)
    }

    /// Resolves either a canonical `server__tool` name or an unambiguous raw `tool` name.
    pub fn resolve(
        &self,
        requested_name: &str,
        filter: Option<&ToolFilter>,
    ) -> Result<ResolvedRoute, RouteError> {
        // 1. Direct canonical match (`server__tool`)
        if let Some(tool) = self.tools_by_canonical.get(requested_name) {
            let server = self.servers.get(&tool.server_id).ok_or_else(|| {
                RouteError::ServerNotFound {
                    server_id: tool.server_id.clone(),
                }
            })?;
            if !server.registration.enabled {
                return Err(RouteError::ServerDisabled {
                    server_id: tool.server_id.clone(),
                });
            }
            if let Some(f) = filter {
                if let Err(reason) = f.matches(tool, &server.registration.capabilities) {
                    return Err(RouteError::FilteredOut {
                        name: requested_name.to_string(),
                        reason,
                    });
                }
            }
            return Ok(ResolvedRoute {
                server_id: tool.server_id.clone(),
                tool_name: tool.tool_name.clone(),
                canonical_name: tool.canonical_name.clone(),
            });
        }

        // 2. Raw tool name lookup across all servers
        let Some(canonical_set) = self.canonical_by_raw.get(requested_name) else {
            return Err(RouteError::ToolNotFound {
                name: requested_name.to_string(),
            });
        };

        let mut matching = Vec::new();
        let mut last_filter_reason: Option<String> = None;
        let mut saw_disabled_server: Option<String> = None;

        for canonical in canonical_set {
            let Some(tool) = self.tools_by_canonical.get(canonical) else {
                continue;
            };
            let Some(server) = self.servers.get(&tool.server_id) else {
                continue;
            };
            if !server.registration.enabled {
                saw_disabled_server = Some(tool.server_id.clone());
                continue;
            }
            if let Some(f) = filter {
                if let Err(reason) = f.matches(tool, &server.registration.capabilities) {
                    last_filter_reason = Some(reason);
                    continue;
                }
            }
            matching.push(tool);
        }

        match matching.len() {
            0 => {
                if let Some(reason) = last_filter_reason {
                    Err(RouteError::FilteredOut {
                        name: requested_name.to_string(),
                        reason,
                    })
                } else if let Some(server_id) = saw_disabled_server {
                    Err(RouteError::ServerDisabled { server_id })
                } else {
                    Err(RouteError::ToolNotFound {
                        name: requested_name.to_string(),
                    })
                }
            }
            1 => {
                let tool = matching[0];
                Ok(ResolvedRoute {
                    server_id: tool.server_id.clone(),
                    tool_name: tool.tool_name.clone(),
                    canonical_name: tool.canonical_name.clone(),
                })
            }
            _ => {
                let mut candidates: Vec<String> =
                    matching.iter().map(|t| t.canonical_name.clone()).collect();
                candidates.sort();
                Err(RouteError::AmbiguousToolName {
                    name: requested_name.to_string(),
                    candidates,
                })
            }
        }
    }

    /// Returns a reference to a registered tool by its canonical `server__tool` name.
    pub fn get_tool(&self, canonical_name: &str) -> Option<&RoutedTool> {
        self.tools_by_canonical.get(canonical_name)
    }

    /// Lists all tools matching the optional filter and circuit visibility policy,
    /// sorted deterministically by canonical name.
    pub fn list_tools(&self, filter: Option<&ToolFilter>, now_ms: u64) -> Vec<&RoutedTool> {
        let include_open = filter.is_some_and(|f| f.include_open_circuits);
        let mut results: Vec<&RoutedTool> = self
            .tools_by_canonical
            .values()
            .filter(|tool| {
                let Some(server) = self.servers.get(&tool.server_id) else {
                    return false;
                };
                if !server.registration.enabled {
                    return false;
                }
                if !include_open
                    && matches!(
                        server.breaker.effective_state(now_ms),
                        CircuitState::Open { .. }
                    )
                {
                    return false;
                }
                if let Some(f) = filter {
                    f.matches(tool, &server.registration.capabilities).is_ok()
                } else {
                    true
                }
            })
            .collect();
        results.sort_by(|a, b| a.canonical_name.cmp(&b.canonical_name));
        results
    }

    /// Returns all raw tool names that collide across two or more servers,
    /// along with their sorted canonical names.
    pub fn list_ambiguous_names(&self) -> Vec<(String, Vec<String>)> {
        let mut collisions = Vec::new();
        for (raw, canonicals) in &self.canonical_by_raw {
            if canonicals.len() > 1 {
                let mut sorted: Vec<String> = canonicals.iter().cloned().collect();
                sorted.sort();
                collisions.push((raw.clone(), sorted));
            }
        }
        collisions.sort_by(|a, b| a.0.cmp(&b.0));
        collisions
    }

    /// Resolves a tool, validates the server's circuit breaker and concurrency cap,
    /// and acquires an in-flight [`CallPermit`].
    pub fn acquire_call(
        &mut self,
        requested_name: &str,
        filter: Option<&ToolFilter>,
        now_ms: u64,
    ) -> Result<CallPermit, RouteError> {
        let resolved = self.resolve(requested_name, filter)?;
        let server = self.servers.get_mut(&resolved.server_id).ok_or_else(|| {
            RouteError::ServerNotFound {
                server_id: resolved.server_id.clone(),
            }
        })?;

        let is_half_open_probe = server.breaker.try_acquire(&resolved.server_id, now_ms)?;

        let max_concurrent = server.registration.max_concurrent;
        if max_concurrent > 0 && server.in_flight >= max_concurrent {
            if is_half_open_probe {
                server.breaker.release_half_open_probe();
            }
            return Err(RouteError::ConcurrencyLimitReached {
                server_id: resolved.server_id,
                max_concurrent,
            });
        }

        server.in_flight += 1;
        Ok(CallPermit {
            server_id: resolved.server_id,
            tool_name: resolved.tool_name,
            canonical_name: resolved.canonical_name,
            started_at_ms: now_ms,
            is_half_open_probe,
        })
    }

    /// Completes an in-flight call permit, releasing its concurrency slot,
    /// updating latency telemetry, and advancing the server's circuit breaker.
    pub fn complete_call(&mut self, permit: CallPermit, succeeded: bool, completed_at_ms: u64) {
        let Some(server) = self.servers.get_mut(&permit.server_id) else {
            return;
        };
        server.in_flight = server.in_flight.saturating_sub(1);
        if permit.is_half_open_probe {
            server.breaker.release_half_open_probe();
        }
        let latency_ms = completed_at_ms.saturating_sub(permit.started_at_ms);
        server.telemetry.record(succeeded, latency_ms);
        if succeeded {
            server.breaker.record_success();
        } else {
            server.breaker.record_failure(completed_at_ms);
        }
    }

    /// Cancels an in-flight call permit without recording a success or failure.
    pub fn cancel_call(&mut self, permit: CallPermit) {
        let Some(server) = self.servers.get_mut(&permit.server_id) else {
            return;
        };
        server.in_flight = server.in_flight.saturating_sub(1);
        if permit.is_half_open_probe {
            server.breaker.release_half_open_probe();
        }
    }

    /// Computes a point-in-time [`ServerHealthSnapshot`] for a single server.
    pub fn health_snapshot(&self, server_id: &str, now_ms: u64) -> Option<ServerHealthSnapshot> {
        let server = self.servers.get(server_id)?;
        Some(build_health_snapshot(server, now_ms))
    }

    /// Computes [`ServerHealthSnapshot`]s for all registered servers, sorted by `server_id`.
    pub fn all_health_snapshots(&self, now_ms: u64) -> Vec<ServerHealthSnapshot> {
        let mut snapshots: Vec<ServerHealthSnapshot> = self
            .servers
            .values()
            .map(|server| build_health_snapshot(server, now_ms))
            .collect();
        snapshots.sort_by(|a, b| a.server_id.cmp(&b.server_id));
        snapshots
    }
}

fn build_health_snapshot(server: &ServerEntry, now_ms: u64) -> ServerHealthSnapshot {
    let total = server.telemetry.total_calls;
    let error_rate = if total == 0 {
        0.0
    } else {
        server.telemetry.failed_calls as f64 / total as f64
    };
    let avg_latency_ms = if total == 0 {
        0.0
    } else {
        server.telemetry.total_latency_ms as f64 / total as f64
    };
    let (p50_latency_ms, p95_latency_ms) = server.telemetry.percentiles();

    ServerHealthSnapshot {
        server_id: server.registration.server_id.clone(),
        enabled: server.registration.enabled,
        circuit_state: server.breaker.effective_state(now_ms),
        consecutive_failures: server.breaker.consecutive_failures,
        in_flight: server.in_flight,
        max_concurrent: server.registration.max_concurrent,
        registered_tools: server.tool_canonical_names.len(),
        total_calls: total,
        successful_calls: server.telemetry.successful_calls,
        failed_calls: server.telemetry.failed_calls,
        error_rate,
        avg_latency_ms,
        p50_latency_ms,
        p95_latency_ms,
        max_latency_ms: server.telemetry.max_latency_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_tool(name: &str) -> McpToolDescriptor {
        McpToolDescriptor {
            name: name.to_string(),
            description: format!("Tool {name}"),
            input_schema: json!({ "type": "object" }),
        }
    }

    #[test]
    fn resolves_unambiguous_and_disambiguates_collisions_via_canonical_namespace() {
        let mut router = McpToolRouter::new();
        router.register_server(ServerRegistration::new("github"));
        router.register_server(ServerRegistration::new("gitlab"));

        router
            .register_tools("github", [sample_tool("search"), sample_tool("create_pr")])
            .unwrap();
        router
            .register_tools("gitlab", [sample_tool("search"), sample_tool("create_mr")])
            .unwrap();

        // Unique raw name resolves directly
        let pr = router.resolve("create_pr", None).unwrap();
        assert_eq!(pr.server_id, "github");
        assert_eq!(pr.canonical_name, "github__create_pr");

        // Colliding raw name returns AmbiguousToolName with sorted candidates
        let err = router.resolve("search", None).unwrap_err();
        assert_eq!(
            err,
            RouteError::AmbiguousToolName {
                name: "search".to_string(),
                candidates: vec!["github__search".to_string(), "gitlab__search".to_string()],
            }
        );

        // Canonical server__tool resolves unambiguously
        let gh_search = router.resolve("github__search", None).unwrap();
        assert_eq!(gh_search.server_id, "github");
        assert_eq!(gh_search.tool_name, "search");
        assert_eq!(parse_canonical_name(&gh_search.canonical_name), Some(("github", "search")));

        // Collision listing reports the exact ambiguous name
        let collisions = router.list_ambiguous_names();
        assert_eq!(
            collisions,
            vec![(
                "search".to_string(),
                vec!["github__search".to_string(), "gitlab__search".to_string()]
            )]
        );
    }

    #[test]
    fn filters_by_capabilities_allowlist_and_denylist() {
        let mut router = McpToolRouter::new();

        let mut db_server = ServerRegistration::new("db");
        db_server.capabilities.insert("sql:read".to_string());
        router.register_server(db_server);

        let mut admin_server = ServerRegistration::new("admin");
        admin_server.capabilities.insert("sql:read".to_string());
        admin_server.capabilities.insert("sql:write".to_string());
        router.register_server(admin_server);

        router
            .register_tools("db", [sample_tool("query"), sample_tool("explain")])
            .unwrap();
        router
            .register_tools("admin", [sample_tool("query"), sample_tool("drop_table")])
            .unwrap();

        // Capability filter narrows colliding "query" to only "admin"
        let write_filter = ToolFilter {
            required_capabilities: HashSet::from(["sql:write".to_string()]),
            ..Default::default()
        };
        let resolved = router.resolve("query", Some(&write_filter)).unwrap();
        assert_eq!(resolved.canonical_name, "admin__query");

        // Denylist blocks drop_table
        let deny_filter = ToolFilter {
            denylist: HashSet::from(["drop_table".to_string()]),
            ..Default::default()
        };
        assert!(matches!(
            router.resolve("admin__drop_table", Some(&deny_filter)),
            Err(RouteError::FilteredOut { .. })
        ));

        // Allowlist permits only db__explain
        let allow_filter = ToolFilter {
            allowlist: Some(HashSet::from(["db__explain".to_string()])),
            ..Default::default()
        };
        let listed = router.list_tools(Some(&allow_filter), 0);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].canonical_name, "db__explain");
    }

    #[test]
    fn circuit_breaker_transitions_closed_open_half_open_closed_with_exponential_backoff() {
        let mut router = McpToolRouter::new();
        let mut srv = ServerRegistration::new("flaky");
        srv.circuit_breaker = CircuitBreakerConfig {
            failure_threshold: 2,
            base_backoff_ms: 1_000,
            max_backoff_ms: 8_000,
            half_open_max_probes: 1,
        };
        router.register_server(srv);
        router
            .register_tool("flaky", sample_tool("ping"), HashSet::new())
            .unwrap();

        // Closed -> 1st failure stays Closed
        let p1 = router.acquire_call("ping", None, 100).unwrap();
        router.complete_call(p1, false, 150);
        assert_eq!(
            router.health_snapshot("flaky", 150).unwrap().circuit_state,
            CircuitState::Closed
        );

        // 2nd failure trips Open with 1_000ms backoff (retry_after = 1200)
        let p2 = router.acquire_call("ping", None, 160).unwrap();
        router.complete_call(p2, false, 200);
        assert_eq!(
            router.health_snapshot("flaky", 200).unwrap().circuit_state,
            CircuitState::Open {
                retry_after_ms: 1_200
            }
        );

        // Before retry_after_ms -> rejected with CircuitOpen
        assert_eq!(
            router.acquire_call("ping", None, 1_199).unwrap_err(),
            RouteError::CircuitOpen {
                server_id: "flaky".to_string(),
                retry_after_ms: 1_200,
            }
        );

        // At retry_after_ms -> transitions to HalfOpen and allows 1 probe
        let probe = router.acquire_call("ping", None, 1_200).unwrap();
        assert!(probe.is_half_open_probe);
        // Second concurrent probe is rejected while first probe is in flight
        assert_eq!(
            router.acquire_call("ping", None, 1_210).unwrap_err(),
            RouteError::CircuitHalfOpenBusy {
                server_id: "flaky".to_string(),
            }
        );

        // Probe failure re-opens with doubled backoff (2_000ms -> retry_after = 3_250)
        router.complete_call(probe, false, 1_250);
        assert_eq!(
            router
                .health_snapshot("flaky", 1_250)
                .unwrap()
                .circuit_state,
            CircuitState::Open {
                retry_after_ms: 3_250
            }
        );

        // After second backoff -> HalfOpen probe succeeds -> transitions back to Closed
        let probe2 = router.acquire_call("ping", None, 3_250).unwrap();
        assert!(probe2.is_half_open_probe);
        router.complete_call(probe2, true, 3_300);

        let snap = router.health_snapshot("flaky", 3_300).unwrap();
        assert_eq!(snap.circuit_state, CircuitState::Closed);
        assert_eq!(snap.consecutive_failures, 0);
        assert_eq!(snap.total_calls, 4);
        assert_eq!(snap.successful_calls, 1);
        assert_eq!(snap.failed_calls, 3);
    }

    #[test]
    fn enforces_concurrency_limits_and_computes_health_telemetry() {
        let mut router = McpToolRouter::new();
        let mut srv = ServerRegistration::new("worker");
        srv.max_concurrent = 2;
        router.register_server(srv);
        router
            .register_tool("worker", sample_tool("run"), HashSet::new())
            .unwrap();

        let c1 = router.acquire_call("run", None, 1_000).unwrap();
        let c2 = router.acquire_call("run", None, 1_010).unwrap();

        // 3rd concurrent call hits cap
        assert_eq!(
            router.acquire_call("run", None, 1_020).unwrap_err(),
            RouteError::ConcurrencyLimitReached {
                server_id: "worker".to_string(),
                max_concurrent: 2,
            }
        );

        // Complete both calls with known latencies (20ms and 80ms)
        router.complete_call(c1, true, 1_020);
        router.complete_call(c2, true, 1_090);

        // Capacity freed; acquire and cancel a 3rd call (should not affect telemetry)
        let c3 = router.acquire_call("run", None, 1_100).unwrap();
        router.cancel_call(c3);

        let snap = router.health_snapshot("worker", 1_100).unwrap();
        assert_eq!(snap.in_flight, 0);
        assert_eq!(snap.total_calls, 2);
        assert_eq!(snap.successful_calls, 2);
        assert_eq!(snap.error_rate, 0.0);
        assert!((snap.avg_latency_ms - 50.0).abs() < f64::EPSILON);
        assert_eq!(snap.p50_latency_ms, Some(20));
        assert_eq!(snap.p95_latency_ms, Some(80));
        assert_eq!(snap.max_latency_ms, Some(80));
    }
}
