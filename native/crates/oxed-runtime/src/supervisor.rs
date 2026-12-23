//! Pure-Rust background job & dev-server supervisor state machine (`ProcessSupervisor`).
//!
//! Manages service definitions with:
//! - Restart policies (`Never`, `OnFailure`, `Always`)
//! - Exponential backoff with deterministic integer cap
//! - Sliding-window crash-loop detection (`CrashLoopBackOff`)
//! - Readiness probe evaluation (stdout pattern, expected exit code, HTTP status)
//! - Deterministic dependency-ordered startup and graceful shutdown planning

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt;

fn default_graceful_timeout_ms() -> u64 {
    5_000
}

/// Restart behavior when a supervised process exits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestartPolicy {
    /// Never restart after exit.
    Never,
    /// Restart only when the process exits with a non-zero code or signal (`None`).
    OnFailure,
    /// Always restart regardless of exit code unless explicitly stopped.
    Always,
}

/// Deterministic exponential backoff and crash-loop window configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackoffPolicy {
    /// Initial restart delay in milliseconds (used for attempt 1).
    pub initial_delay_ms: u64,
    /// Maximum restart delay cap in milliseconds.
    pub max_delay_ms: u64,
    /// Exponential growth multiplier per consecutive failure (clamped to `>= 1`).
    pub multiplier: u32,
    /// Number of restarts within `window_ms` that triggers `CrashLoopBackOff`.
    /// Set to `0` to disable crash-loop detection.
    pub max_restarts_in_window: usize,
    /// Sliding window duration in milliseconds for crash-loop detection.
    pub window_ms: u64,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            initial_delay_ms: 500,
            max_delay_ms: 30_000,
            multiplier: 2,
            max_restarts_in_window: 5,
            window_ms: 60_000,
        }
    }
}

impl BackoffPolicy {
    /// Computes the deterministic capped backoff delay for a 1-based failure attempt.
    /// Returns `0` for `attempt == 0`.
    pub fn delay_for_attempt(&self, attempt: u32) -> u64 {
        if attempt == 0 {
            return 0;
        }
        let mult = u64::from(self.multiplier.max(1));
        let mut delay = self.initial_delay_ms.min(self.max_delay_ms);
        for _ in 1..attempt {
            delay = delay.saturating_mul(mult).min(self.max_delay_ms);
            if delay >= self.max_delay_ms {
                break;
            }
        }
        delay
    }
}

/// Readiness probe specification evaluated while a service is starting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReadinessProbe {
    /// Marks the service ready once stdout/stderr emits a line containing `pattern`.
    StdoutContains {
        pattern: String,
        #[serde(default)]
        case_insensitive: bool,
    },
    /// Marks a one-shot or check command ready when it exits with `expected_code`.
    ExpectedExit { expected_code: i32 },
    /// Marks a server ready when an HTTP probe to `path` responds in `[min_status, max_status]`.
    HttpStatus {
        path: String,
        min_status: u16,
        max_status: u16,
    },
}

/// Runtime observation fed into readiness probe evaluation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProbeObservation {
    StdoutLine { line: String },
    ExitCode { code: i32 },
    HttpResponse { path: String, status: u16 },
}

/// Result of evaluating a [`ReadinessProbe`] against a [`ProbeObservation`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ProbeEvaluation {
    Ready,
    Pending,
    Failed { reason: String },
}

/// Evaluates a single [`ReadinessProbe`] against a [`ProbeObservation`].
pub fn evaluate_readiness_probe(
    probe: &ReadinessProbe,
    observation: &ProbeObservation,
) -> ProbeEvaluation {
    match (probe, observation) {
        (
            ReadinessProbe::StdoutContains {
                pattern,
                case_insensitive,
            },
            ProbeObservation::StdoutLine { line },
        ) => {
            let matched = if *case_insensitive {
                line.to_ascii_lowercase()
                    .contains(&pattern.to_ascii_lowercase())
            } else {
                line.contains(pattern.as_str())
            };
            if matched {
                ProbeEvaluation::Ready
            } else {
                ProbeEvaluation::Pending
            }
        }
        (
            ReadinessProbe::ExpectedExit { expected_code },
            ProbeObservation::ExitCode { code },
        ) => {
            if code == expected_code {
                ProbeEvaluation::Ready
            } else {
                ProbeEvaluation::Failed {
                    reason: format!("expected exit code {expected_code}, got {code}"),
                }
            }
        }
        (
            ReadinessProbe::HttpStatus {
                path,
                min_status,
                max_status,
            },
            ProbeObservation::HttpResponse {
                path: obs_path,
                status,
            },
        ) => {
            if obs_path != path {
                return ProbeEvaluation::Pending;
            }
            if status >= min_status && status <= max_status {
                ProbeEvaluation::Ready
            } else {
                ProbeEvaluation::Failed {
                    reason: format!(
                        "HTTP probe {path} returned {status}, expected {min_status}..={max_status}"
                    ),
                }
            }
        }
        _ => ProbeEvaluation::Pending,
    }
}

/// Declarative definition of a supervised background job or dev server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServiceSpec {
    pub id: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// IDs of services that this service depends on (must start before, stop after).
    #[serde(default)]
    pub depends_on: Vec<String>,
    pub restart_policy: RestartPolicy,
    #[serde(default)]
    pub backoff: BackoffPolicy,
    #[serde(default)]
    pub readiness_probe: Option<ReadinessProbe>,
    #[serde(default = "default_graceful_timeout_ms")]
    pub graceful_shutdown_timeout_ms: u64,
}

/// Lifecycle phase of a supervised service.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServicePhase {
    Stopped,
    Starting,
    Ready,
    BackOff,
    CrashLoopBackOff,
    Stopping,
    Failed,
}

/// Mutable runtime state tracked per supervised service.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServiceState {
    pub id: String,
    pub phase: ServicePhase,
    pub pid: Option<u32>,
    pub restart_count: u32,
    pub consecutive_failures: u32,
    pub last_exit_code: Option<i32>,
    pub started_at_ms: Option<u64>,
    pub ready_at_ms: Option<u64>,
    pub next_restart_at_ms: Option<u64>,
    pub recent_restart_timestamps_ms: VecDeque<u64>,
}

impl ServiceState {
    fn new(id: String) -> Self {
        Self {
            id,
            phase: ServicePhase::Stopped,
            pid: None,
            restart_count: 0,
            consecutive_failures: 0,
            last_exit_code: None,
            started_at_ms: None,
            ready_at_ms: None,
            next_restart_at_ms: None,
            recent_restart_timestamps_ms: VecDeque::new(),
        }
    }
}

/// Directive emitted by [`ProcessSupervisor`] transitions for the caller/runtime to execute.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SupervisorAction {
    Spawn {
        service_id: String,
        attempt: u32,
    },
    ScheduleRestart {
        service_id: String,
        attempt: u32,
        restart_at_ms: u64,
        delay_ms: u64,
    },
    EnterCrashLoop {
        service_id: String,
        restarts_in_window: usize,
        window_ms: u64,
    },
    MarkReady {
        service_id: String,
    },
    StopCompleted {
        service_id: String,
    },
    StayStopped {
        service_id: String,
        exit_code: Option<i32>,
    },
}

/// Errors produced by [`ProcessSupervisor`] operations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SupervisorError {
    EmptyServiceId,
    DuplicateService(String),
    UnknownService(String),
    SelfDependency(String),
    DependencyCycle(Vec<String>),
    InvalidTransition {
        service_id: String,
        from: ServicePhase,
        action: String,
    },
}

impl fmt::Display for SupervisorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyServiceId => write!(f, "service id must not be empty"),
            Self::DuplicateService(id) => write!(f, "service '{id}' is already registered"),
            Self::UnknownService(id) => write!(f, "unknown service '{id}'"),
            Self::SelfDependency(id) => write!(f, "service '{id}' cannot depend on itself"),
            Self::DependencyCycle(nodes) => {
                write!(f, "dependency cycle involving services: {}", nodes.join(", "))
            }
            Self::InvalidTransition {
                service_id,
                from,
                action,
            } => write!(
                f,
                "invalid transition '{action}' for service '{service_id}' in phase {from:?}"
            ),
        }
    }
}

impl std::error::Error for SupervisorError {}

/// Pure-Rust deterministic supervisor state machine for background jobs and dev servers.
#[derive(Debug, Clone, Default)]
pub struct ProcessSupervisor {
    specs: BTreeMap<String, ServiceSpec>,
    states: BTreeMap<String, ServiceState>,
}

impl ProcessSupervisor {
    /// Creates an empty supervisor.
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a new service specification.
    pub fn register(&mut self, spec: ServiceSpec) -> Result<(), SupervisorError> {
        if spec.id.trim().is_empty() {
            return Err(SupervisorError::EmptyServiceId);
        }
        if self.specs.contains_key(&spec.id) {
            return Err(SupervisorError::DuplicateService(spec.id));
        }
        if spec.depends_on.iter().any(|dep| dep == &spec.id) {
            return Err(SupervisorError::SelfDependency(spec.id));
        }
        let id = spec.id.clone();
        self.specs.insert(id.clone(), spec);
        self.states.insert(id.clone(), ServiceState::new(id));
        Ok(())
    }

    /// Removes a service definition and its runtime state.
    pub fn unregister(&mut self, service_id: &str) -> Result<ServiceSpec, SupervisorError> {
        let spec = self
            .specs
            .remove(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;
        self.states.remove(service_id);
        Ok(spec)
    }

    /// Returns the registered spec for `service_id`, if present.
    pub fn spec(&self, service_id: &str) -> Option<&ServiceSpec> {
        self.specs.get(service_id)
    }

    /// Returns the current runtime state for `service_id`, if present.
    pub fn state(&self, service_id: &str) -> Option<&ServiceState> {
        self.states.get(service_id)
    }

    /// Returns all service states in deterministic lexicographical ID order.
    pub fn all_states(&self) -> Vec<&ServiceState> {
        self.states.values().collect()
    }

    /// Requests starting a service, transitioning it to [`ServicePhase::Starting`].
    pub fn request_start(
        &mut self,
        service_id: &str,
        now_ms: u64,
    ) -> Result<SupervisorAction, SupervisorError> {
        let state = self
            .states
            .get_mut(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;

        match state.phase {
            ServicePhase::Stopped
            | ServicePhase::Failed
            | ServicePhase::BackOff
            | ServicePhase::CrashLoopBackOff => {
                if state.phase == ServicePhase::CrashLoopBackOff {
                    state.recent_restart_timestamps_ms.clear();
                    state.consecutive_failures = 0;
                }
                state.phase = ServicePhase::Starting;
                state.started_at_ms = Some(now_ms);
                state.ready_at_ms = None;
                state.next_restart_at_ms = None;
                Ok(SupervisorAction::Spawn {
                    service_id: service_id.to_string(),
                    attempt: state.consecutive_failures,
                })
            }
            from => Err(SupervisorError::InvalidTransition {
                service_id: service_id.to_string(),
                from,
                action: "request_start".to_string(),
            }),
        }
    }

    /// Records that the OS process has spawned with `pid`.
    /// Services without a readiness probe transition immediately to [`ServicePhase::Ready`].
    pub fn mark_spawned(
        &mut self,
        service_id: &str,
        pid: u32,
        now_ms: u64,
    ) -> Result<ServicePhase, SupervisorError> {
        let has_probe = self
            .specs
            .get(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?
            .readiness_probe
            .is_some();

        let state = self
            .states
            .get_mut(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;

        if state.phase != ServicePhase::Starting {
            return Err(SupervisorError::InvalidTransition {
                service_id: service_id.to_string(),
                from: state.phase,
                action: "mark_spawned".to_string(),
            });
        }

        state.pid = Some(pid);
        state.started_at_ms = Some(now_ms);
        if !has_probe {
            state.phase = ServicePhase::Ready;
            state.ready_at_ms = Some(now_ms);
        }
        Ok(state.phase)
    }

    /// Evaluates a readiness probe observation for `service_id` and transitions `Starting -> Ready` on success.
    pub fn record_probe(
        &mut self,
        service_id: &str,
        observation: &ProbeObservation,
        now_ms: u64,
    ) -> Result<ProbeEvaluation, SupervisorError> {
        let probe = self
            .specs
            .get(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?
            .readiness_probe
            .clone();

        let state = self
            .states
            .get_mut(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;

        let eval = match probe {
            Some(ref p) => evaluate_readiness_probe(p, observation),
            None => ProbeEvaluation::Ready,
        };

        if eval == ProbeEvaluation::Ready && state.phase == ServicePhase::Starting {
            state.phase = ServicePhase::Ready;
            state.ready_at_ms = Some(now_ms);
            state.consecutive_failures = 0;
        }

        Ok(eval)
    }

    /// Requests a graceful stop of `service_id`.
    /// Running services move to [`ServicePhase::Stopping`]; services waiting in backoff stop immediately.
    pub fn request_stop(&mut self, service_id: &str) -> Result<ServicePhase, SupervisorError> {
        let state = self
            .states
            .get_mut(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;

        match state.phase {
            ServicePhase::Starting | ServicePhase::Ready => {
                state.phase = ServicePhase::Stopping;
                state.next_restart_at_ms = None;
                Ok(state.phase)
            }
            ServicePhase::BackOff | ServicePhase::CrashLoopBackOff => {
                state.phase = ServicePhase::Stopped;
                state.pid = None;
                state.next_restart_at_ms = None;
                Ok(state.phase)
            }
            ServicePhase::Stopped | ServicePhase::Stopping | ServicePhase::Failed => {
                Ok(state.phase)
            }
        }
    }

    /// Records process termination and computes the next supervisor action according to
    /// `restart_policy`, `backoff`, and sliding-window crash-loop thresholds.
    pub fn record_exit(
        &mut self,
        service_id: &str,
        exit_code: Option<i32>,
        now_ms: u64,
    ) -> Result<SupervisorAction, SupervisorError> {
        let spec = self
            .specs
            .get(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?
            .clone();

        let state = self
            .states
            .get_mut(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;

        state.pid = None;
        state.last_exit_code = exit_code;

        if state.phase == ServicePhase::Stopping {
            state.phase = ServicePhase::Stopped;
            state.next_restart_at_ms = None;
            return Ok(SupervisorAction::StopCompleted {
                service_id: service_id.to_string(),
            });
        }

        if let (
            ServicePhase::Starting,
            Some(ReadinessProbe::ExpectedExit { expected_code }),
            Some(code),
        ) = (state.phase, &spec.readiness_probe, exit_code)
        {
            if code == *expected_code {
                state.ready_at_ms = Some(now_ms);
            }
        }

        let is_success = exit_code == Some(0);
        let should_restart = match spec.restart_policy {
            RestartPolicy::Never => false,
            RestartPolicy::OnFailure => !is_success,
            RestartPolicy::Always => true,
        };

        if !should_restart {
            state.phase = if is_success {
                ServicePhase::Stopped
            } else {
                ServicePhase::Failed
            };
            state.next_restart_at_ms = None;
            return Ok(SupervisorAction::StayStopped {
                service_id: service_id.to_string(),
                exit_code,
            });
        }

        let window_start = now_ms.saturating_sub(spec.backoff.window_ms);
        while let Some(&ts) = state.recent_restart_timestamps_ms.front() {
            if ts < window_start {
                state.recent_restart_timestamps_ms.pop_front();
            } else {
                break;
            }
        }
        state.recent_restart_timestamps_ms.push_back(now_ms);
        state.restart_count = state.restart_count.saturating_add(1);
        state.consecutive_failures = state.consecutive_failures.saturating_add(1);

        let restarts_in_window = state.recent_restart_timestamps_ms.len();
        if spec.backoff.max_restarts_in_window > 0
            && restarts_in_window >= spec.backoff.max_restarts_in_window
        {
            state.phase = ServicePhase::CrashLoopBackOff;
            state.next_restart_at_ms = None;
            return Ok(SupervisorAction::EnterCrashLoop {
                service_id: service_id.to_string(),
                restarts_in_window,
                window_ms: spec.backoff.window_ms,
            });
        }

        let delay_ms = spec.backoff.delay_for_attempt(state.consecutive_failures);
        let restart_at_ms = now_ms.saturating_add(delay_ms);
        state.phase = ServicePhase::BackOff;
        state.next_restart_at_ms = Some(restart_at_ms);

        Ok(SupervisorAction::ScheduleRestart {
            service_id: service_id.to_string(),
            attempt: state.consecutive_failures,
            restart_at_ms,
            delay_ms,
        })
    }

    /// Advances the supervisor clock and emits [`SupervisorAction::Spawn`] for any service
    /// whose backoff timer has matured (`next_restart_at_ms <= now_ms`).
    pub fn tick(&mut self, now_ms: u64) -> Vec<SupervisorAction> {
        let mut actions = Vec::new();
        for (service_id, state) in &mut self.states {
            if state.phase == ServicePhase::BackOff {
                if let Some(due_ms) = state.next_restart_at_ms {
                    if due_ms <= now_ms {
                        state.phase = ServicePhase::Starting;
                        state.started_at_ms = Some(now_ms);
                        state.ready_at_ms = None;
                        state.next_restart_at_ms = None;
                        actions.push(SupervisorAction::Spawn {
                            service_id: service_id.clone(),
                            attempt: state.consecutive_failures,
                        });
                    }
                }
            }
        }
        actions
    }

    /// Clears crash-loop history and returns a `CrashLoopBackOff` or `Failed` service to `Stopped`.
    pub fn reset_crash_loop(&mut self, service_id: &str) -> Result<(), SupervisorError> {
        let state = self
            .states
            .get_mut(service_id)
            .ok_or_else(|| SupervisorError::UnknownService(service_id.to_string()))?;

        match state.phase {
            ServicePhase::CrashLoopBackOff | ServicePhase::Failed | ServicePhase::Stopped => {
                state.phase = ServicePhase::Stopped;
                state.consecutive_failures = 0;
                state.next_restart_at_ms = None;
                state.recent_restart_timestamps_ms.clear();
                Ok(())
            }
            from => Err(SupervisorError::InvalidTransition {
                service_id: service_id.to_string(),
                from,
                action: "reset_crash_loop".to_string(),
            }),
        }
    }

    /// Computes a deterministic dependency-ordered startup sequence where every dependency
    /// appears before the services that depend on it.
    pub fn plan_startup_order(&self) -> Result<Vec<String>, SupervisorError> {
        let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();
        let mut dependents: BTreeMap<String, Vec<String>> = BTreeMap::new();

        for id in self.specs.keys() {
            in_degree.insert(id.clone(), 0);
            dependents.insert(id.clone(), Vec::new());
        }

        for (id, spec) in &self.specs {
            let unique_deps: BTreeSet<&String> = spec.depends_on.iter().collect();
            for dep in unique_deps {
                if !self.specs.contains_key(dep) {
                    return Err(SupervisorError::UnknownService(dep.clone()));
                }
                if let Some(deg) = in_degree.get_mut(id) {
                    *deg += 1;
                }
                if let Some(list) = dependents.get_mut(dep) {
                    list.push(id.clone());
                }
            }
        }

        topological_kahn(in_degree, dependents)
    }

    /// Computes a deterministic dependency-ordered graceful shutdown sequence where dependents
    /// are stopped before the services they depend on.
    pub fn plan_shutdown_order(&self) -> Result<Vec<String>, SupervisorError> {
        let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();
        let mut dependencies: BTreeMap<String, Vec<String>> = BTreeMap::new();

        for id in self.specs.keys() {
            in_degree.insert(id.clone(), 0);
            dependencies.insert(id.clone(), Vec::new());
        }

        for (id, spec) in &self.specs {
            let unique_deps: BTreeSet<&String> = spec.depends_on.iter().collect();
            for dep in unique_deps {
                if !self.specs.contains_key(dep) {
                    return Err(SupervisorError::UnknownService(dep.clone()));
                }
                // `id` must stop before `dep`, so edge is `id -> dep`.
                if let Some(deg) = in_degree.get_mut(dep) {
                    *deg += 1;
                }
                if let Some(list) = dependencies.get_mut(id) {
                    list.push(dep.clone());
                }
            }
        }

        topological_kahn(in_degree, dependencies)
    }
}

fn topological_kahn(
    mut in_degree: BTreeMap<String, usize>,
    adjacency: BTreeMap<String, Vec<String>>,
) -> Result<Vec<String>, SupervisorError> {
    let mut ready: BTreeSet<String> = in_degree
        .iter()
        .filter_map(|(id, &deg)| if deg == 0 { Some(id.clone()) } else { None })
        .collect();

    let mut ordered = Vec::with_capacity(in_degree.len());

    while let Some(node) = ready.pop_first() {
        ordered.push(node.clone());
        if let Some(neighbors) = adjacency.get(&node) {
            for next in neighbors {
                if let Some(deg) = in_degree.get_mut(next) {
                    *deg = deg.saturating_sub(1);
                    if *deg == 0 {
                        ready.insert(next.clone());
                    }
                }
            }
        }
    }

    if ordered.len() != in_degree.len() {
        let cycle_nodes: Vec<String> = in_degree
            .into_iter()
            .filter_map(|(id, deg)| if deg > 0 { Some(id) } else { None })
            .collect();
        return Err(SupervisorError::DependencyCycle(cycle_nodes));
    }

    Ok(ordered)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_spec(id: &str, policy: RestartPolicy, depends_on: &[&str]) -> ServiceSpec {
        ServiceSpec {
            id: id.to_string(),
            command: "node".to_string(),
            args: vec!["server.js".to_string()],
            depends_on: depends_on.iter().map(|s| (*s).to_string()).collect(),
            restart_policy: policy,
            backoff: BackoffPolicy {
                initial_delay_ms: 100,
                max_delay_ms: 800,
                multiplier: 2,
                max_restarts_in_window: 3,
                window_ms: 10_000,
            },
            readiness_probe: None,
            graceful_shutdown_timeout_ms: 5_000,
        }
    }

    #[test]
    fn backoff_exponential_and_capped() {
        let backoff = BackoffPolicy {
            initial_delay_ms: 250,
            max_delay_ms: 1_500,
            multiplier: 2,
            max_restarts_in_window: 5,
            window_ms: 60_000,
        };
        assert_eq!(backoff.delay_for_attempt(0), 0);
        assert_eq!(backoff.delay_for_attempt(1), 250);
        assert_eq!(backoff.delay_for_attempt(2), 500);
        assert_eq!(backoff.delay_for_attempt(3), 1_000);
        assert_eq!(backoff.delay_for_attempt(4), 1_500);
        assert_eq!(backoff.delay_for_attempt(50), 1_500);
    }

    #[test]
    fn restart_policy_never_and_on_failure_and_always() {
        let mut sup = ProcessSupervisor::new();
        sup.register(make_spec("once", RestartPolicy::Never, &[]))
            .unwrap();
        sup.register(make_spec("worker", RestartPolicy::OnFailure, &[]))
            .unwrap();
        sup.register(make_spec("daemon", RestartPolicy::Always, &[]))
            .unwrap();

        // Never: stays failed on non-zero exit
        sup.request_start("once", 100).unwrap();
        sup.mark_spawned("once", 10, 100).unwrap();
        let act = sup.record_exit("once", Some(1), 200).unwrap();
        assert_eq!(
            act,
            SupervisorAction::StayStopped {
                service_id: "once".to_string(),
                exit_code: Some(1),
            }
        );
        assert_eq!(sup.state("once").unwrap().phase, ServicePhase::Failed);

        // OnFailure: stays stopped on exit 0, restarts on exit 2
        sup.request_start("worker", 100).unwrap();
        sup.mark_spawned("worker", 11, 100).unwrap();
        let act_ok = sup.record_exit("worker", Some(0), 200).unwrap();
        assert_eq!(
            act_ok,
            SupervisorAction::StayStopped {
                service_id: "worker".to_string(),
                exit_code: Some(0),
            }
        );
        assert_eq!(sup.state("worker").unwrap().phase, ServicePhase::Stopped);

        sup.request_start("worker", 300).unwrap();
        sup.mark_spawned("worker", 12, 300).unwrap();
        let act_fail = sup.record_exit("worker", Some(2), 400).unwrap();
        assert_eq!(
            act_fail,
            SupervisorAction::ScheduleRestart {
                service_id: "worker".to_string(),
                attempt: 1,
                restart_at_ms: 500,
                delay_ms: 100,
            }
        );
        assert_eq!(sup.state("worker").unwrap().phase, ServicePhase::BackOff);

        // Always: restarts even on exit 0
        sup.request_start("daemon", 100).unwrap();
        sup.mark_spawned("daemon", 13, 100).unwrap();
        let act_always = sup.record_exit("daemon", Some(0), 200).unwrap();
        assert_eq!(
            act_always,
            SupervisorAction::ScheduleRestart {
                service_id: "daemon".to_string(),
                attempt: 1,
                restart_at_ms: 300,
                delay_ms: 100,
            }
        );
    }

    #[test]
    fn crash_loop_detection_and_tick_and_reset() {
        let mut sup = ProcessSupervisor::new();
        sup.register(make_spec("api", RestartPolicy::OnFailure, &[]))
            .unwrap();

        sup.request_start("api", 1_000).unwrap();
        sup.mark_spawned("api", 101, 1_000).unwrap();

        // Crash #1 -> backoff 100ms
        let a1 = sup.record_exit("api", Some(1), 1_100).unwrap();
        assert_eq!(
            a1,
            SupervisorAction::ScheduleRestart {
                service_id: "api".to_string(),
                attempt: 1,
                restart_at_ms: 1_200,
                delay_ms: 100,
            }
        );

        // Tick before due does nothing
        assert!(sup.tick(1_199).is_empty());
        // Tick at due spawns attempt 1
        let spawned = sup.tick(1_200);
        assert_eq!(
            spawned,
            vec![SupervisorAction::Spawn {
                service_id: "api".to_string(),
                attempt: 1,
            }]
        );
        sup.mark_spawned("api", 102, 1_200).unwrap();

        // Crash #2 -> exponential backoff escalates to 200ms
        let a2 = sup.record_exit("api", Some(1), 1_300).unwrap();
        assert_eq!(
            a2,
            SupervisorAction::ScheduleRestart {
                service_id: "api".to_string(),
                attempt: 2,
                restart_at_ms: 1_500,
                delay_ms: 200,
            }
        );
        sup.tick(1_500);
        sup.mark_spawned("api", 103, 1_500).unwrap();

        // Crash #3 within 10_000ms window -> CrashLoopBackOff
        let a3 = sup.record_exit("api", Some(1), 1_600).unwrap();
        assert_eq!(
            a3,
            SupervisorAction::EnterCrashLoop {
                service_id: "api".to_string(),
                restarts_in_window: 3,
                window_ms: 10_000,
            }
        );
        assert_eq!(
            sup.state("api").unwrap().phase,
            ServicePhase::CrashLoopBackOff
        );

        // Tick must not spawn while in CrashLoopBackOff
        assert!(sup.tick(99_999).is_empty());

        // Reset clears crash-loop state
        sup.reset_crash_loop("api").unwrap();
        assert_eq!(sup.state("api").unwrap().phase, ServicePhase::Stopped);
        assert!(sup
            .state("api")
            .unwrap()
            .recent_restart_timestamps_ms
            .is_empty());
    }

    #[test]
    fn readiness_probes_stdout_http_and_exit() {
        let mut sup = ProcessSupervisor::new();

        let mut web = make_spec("web", RestartPolicy::OnFailure, &[]);
        web.readiness_probe = Some(ReadinessProbe::StdoutContains {
            pattern: "listening on".to_string(),
            case_insensitive: true,
        });
        sup.register(web).unwrap();

        sup.request_start("web", 0).unwrap();
        assert_eq!(
            sup.mark_spawned("web", 200, 10).unwrap(),
            ServicePhase::Starting
        );

        let pending = sup
            .record_probe(
                "web",
                &ProbeObservation::StdoutLine {
                    line: "booting modules...".to_string(),
                },
                20,
            )
            .unwrap();
        assert_eq!(pending, ProbeEvaluation::Pending);
        assert_eq!(sup.state("web").unwrap().phase, ServicePhase::Starting);

        let ready = sup
            .record_probe(
                "web",
                &ProbeObservation::StdoutLine {
                    line: "Server LISTENING ON :3000".to_string(),
                },
                30,
            )
            .unwrap();
        assert_eq!(ready, ProbeEvaluation::Ready);
        assert_eq!(sup.state("web").unwrap().phase, ServicePhase::Ready);
        assert_eq!(sup.state("web").unwrap().ready_at_ms, Some(30));

        // HTTP status probe
        let http_probe = ReadinessProbe::HttpStatus {
            path: "/health".to_string(),
            min_status: 200,
            max_status: 299,
        };
        assert_eq!(
            evaluate_readiness_probe(
                &http_probe,
                &ProbeObservation::HttpResponse {
                    path: "/other".to_string(),
                    status: 200,
                }
            ),
            ProbeEvaluation::Pending
        );
        assert_eq!(
            evaluate_readiness_probe(
                &http_probe,
                &ProbeObservation::HttpResponse {
                    path: "/health".to_string(),
                    status: 204,
                }
            ),
            ProbeEvaluation::Ready
        );
        assert!(matches!(
            evaluate_readiness_probe(
                &http_probe,
                &ProbeObservation::HttpResponse {
                    path: "/health".to_string(),
                    status: 503,
                }
            ),
            ProbeEvaluation::Failed { .. }
        ));

        // Expected exit probe
        let exit_probe = ReadinessProbe::ExpectedExit { expected_code: 0 };
        assert_eq!(
            evaluate_readiness_probe(&exit_probe, &ProbeObservation::ExitCode { code: 0 }),
            ProbeEvaluation::Ready
        );
        assert!(matches!(
            evaluate_readiness_probe(&exit_probe, &ProbeObservation::ExitCode { code: 1 }),
            ProbeEvaluation::Failed { .. }
        ));
    }

    #[test]
    fn dependency_ordered_shutdown_and_startup_and_cycle_detection() {
        let mut sup = ProcessSupervisor::new();
        sup.register(make_spec("db", RestartPolicy::Always, &[]))
            .unwrap();
        sup.register(make_spec("cache", RestartPolicy::Always, &[]))
            .unwrap();
        sup.register(make_spec("api", RestartPolicy::Always, &["db", "cache"]))
            .unwrap();
        sup.register(make_spec("worker", RestartPolicy::Always, &["db"]))
            .unwrap();
        sup.register(make_spec("web", RestartPolicy::Always, &["api", "worker"]))
            .unwrap();

        let startup = sup.plan_startup_order().unwrap();
        assert_eq!(startup, vec!["cache", "db", "api", "worker", "web"]);

        let shutdown = sup.plan_shutdown_order().unwrap();
        assert_eq!(shutdown, vec!["web", "api", "cache", "worker", "db"]);

        // Verify graceful stop completes cleanly without restarting even under RestartPolicy::Always
        sup.request_start("web", 100).unwrap();
        sup.mark_spawned("web", 300, 100).unwrap();
        assert_eq!(sup.request_stop("web").unwrap(), ServicePhase::Stopping);
        let stop_action = sup.record_exit("web", Some(143), 200).unwrap();
        assert_eq!(
            stop_action,
            SupervisorAction::StopCompleted {
                service_id: "web".to_string(),
            }
        );
        assert_eq!(sup.state("web").unwrap().phase, ServicePhase::Stopped);

        // Cycle detection
        let mut cyclic = ProcessSupervisor::new();
        cyclic
            .register(make_spec("a", RestartPolicy::Never, &["b"]))
            .unwrap();
        cyclic
            .register(make_spec("b", RestartPolicy::Never, &["a"]))
            .unwrap();
        assert_eq!(
            cyclic.plan_shutdown_order(),
            Err(SupervisorError::DependencyCycle(vec![
                "a".to_string(),
                "b".to_string()
            ]))
        );
    }
}
