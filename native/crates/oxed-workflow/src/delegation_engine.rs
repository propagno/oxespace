//! Pure-Rust delegation task tree and lifecycle state machine (`DelegationGraph`).
//!
//! Tracks hierarchical sub-agent delegations with deterministic depth and concurrency caps,
//! explicit lifecycle transitions, heartbeat/checkpoint recording, stale-timeout detection,
//! cascade subtree cancellation, and rollup summaries.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::fmt;

/// Lifecycle state of a delegated task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DelegationStatus {
    Queued,
    Running,
    Blocked,
    Completed,
    Failed,
    Cancelled,
}

impl DelegationStatus {
    /// Returns `true` if no further state transitions are permitted.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            DelegationStatus::Completed | DelegationStatus::Failed | DelegationStatus::Cancelled
        )
    }

    /// Returns `true` if the task currently consumes an active concurrency slot.
    pub fn is_active(self) -> bool {
        matches!(self, DelegationStatus::Running)
    }
}

/// Hard caps governing a `DelegationGraph`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationLimits {
    /// Maximum allowed nesting depth (root tasks are at depth `0`).
    pub max_depth: usize,
    /// Maximum number of tasks simultaneously in `DelegationStatus::Running`.
    pub max_concurrent: usize,
}

impl Default for DelegationLimits {
    fn default() -> Self {
        Self {
            max_depth: 4,
            max_concurrent: 8,
        }
    }
}

/// A progress checkpoint recorded by a running delegated task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationCheckpoint {
    pub timestamp_ms: u64,
    pub label: String,
    pub progress_pct: Option<u8>,
    pub detail: Option<String>,
}

/// A node in the delegation task tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationTask {
    pub id: String,
    pub parent_id: Option<String>,
    pub depth: usize,
    pub title: String,
    pub target_agent: String,
    pub status: DelegationStatus,
    pub created_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub last_heartbeat_ms: Option<u64>,
    pub finished_at_ms: Option<u64>,
    pub result_summary: Option<String>,
    pub error_reason: Option<String>,
    pub checkpoints: Vec<DelegationCheckpoint>,
}

/// Parameters required to spawn a new root or child delegation task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub target_agent: String,
    pub created_at_ms: u64,
    /// When `true`, spawns directly in `Running` (subject to `max_concurrent`);
    /// otherwise spawns in `Queued`.
    pub start_immediately: bool,
}

/// Errors returned by `DelegationGraph` operations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DelegationError {
    EmptyTaskId,
    DuplicateTaskId {
        id: String,
    },
    ParentNotFound {
        parent_id: String,
    },
    ParentTerminal {
        parent_id: String,
        status: DelegationStatus,
    },
    MaxDepthExceeded {
        depth: usize,
        max_depth: usize,
    },
    MaxConcurrencyReached {
        active: usize,
        max_concurrent: usize,
    },
    TaskNotFound {
        id: String,
    },
    InvalidTransition {
        id: String,
        from: DelegationStatus,
        to: DelegationStatus,
    },
    TaskNotRunning {
        id: String,
        status: DelegationStatus,
    },
}

impl fmt::Display for DelegationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DelegationError::EmptyTaskId => write!(f, "delegation task id must not be empty"),
            DelegationError::DuplicateTaskId { id } => {
                write!(f, "delegation task '{id}' already exists")
            }
            DelegationError::ParentNotFound { parent_id } => {
                write!(f, "parent task '{parent_id}' not found")
            }
            DelegationError::ParentTerminal { parent_id, status } => {
                write!(
                    f,
                    "cannot spawn child under terminal parent '{parent_id}' ({status:?})"
                )
            }
            DelegationError::MaxDepthExceeded { depth, max_depth } => {
                write!(
                    f,
                    "delegation depth {depth} exceeds max_depth {max_depth}"
                )
            }
            DelegationError::MaxConcurrencyReached {
                active,
                max_concurrent,
            } => {
                write!(
                    f,
                    "active delegations ({active}) reached max_concurrent ({max_concurrent})"
                )
            }
            DelegationError::TaskNotFound { id } => {
                write!(f, "delegation task '{id}' not found")
            }
            DelegationError::InvalidTransition { id, from, to } => {
                write!(
                    f,
                    "invalid delegation transition for '{id}': {from:?} -> {to:?}"
                )
            }
            DelegationError::TaskNotRunning { id, status } => {
                write!(
                    f,
                    "delegation task '{id}' is not running (current status: {status:?})"
                )
            }
        }
    }
}

impl std::error::Error for DelegationError {}

/// A running task flagged as stale by `DelegationGraph::detect_timed_out`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedOutTask {
    pub task_id: String,
    pub depth: usize,
    pub last_activity_ms: u64,
    pub elapsed_ms: u64,
}

/// Outcome of a `DelegationGraph::cancel_subtree` call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelSubtreeResult {
    pub root_id: String,
    pub cancelled_ids: Vec<String>,
    pub already_terminal_ids: Vec<String>,
}

/// Deterministic rollup summary of the entire delegation graph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationSummary {
    pub total_tasks: usize,
    pub queued: usize,
    pub running: usize,
    pub blocked: usize,
    pub completed: usize,
    pub failed: usize,
    pub cancelled: usize,
    pub max_depth_reached: usize,
    pub max_depth_limit: usize,
    pub max_concurrent_limit: usize,
    pub active_slots_remaining: usize,
    pub all_terminal: bool,
    pub root_ids: Vec<String>,
    pub running_ids: Vec<String>,
    pub failed_ids: Vec<String>,
}

/// Pure-Rust delegation task tree and lifecycle state machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationGraph {
    limits: DelegationLimits,
    tasks: BTreeMap<String, DelegationTask>,
    children: BTreeMap<String, Vec<String>>,
}

impl DelegationGraph {
    /// Creates an empty delegation graph with the specified limits.
    pub fn new(limits: DelegationLimits) -> Self {
        Self {
            limits,
            tasks: BTreeMap::new(),
            children: BTreeMap::new(),
        }
    }

    /// Convenience constructor specifying `max_depth` and `max_concurrent`.
    pub fn with_caps(max_depth: usize, max_concurrent: usize) -> Self {
        Self::new(DelegationLimits {
            max_depth,
            max_concurrent,
        })
    }

    /// Returns the configured limits.
    pub fn limits(&self) -> DelegationLimits {
        self.limits
    }

    /// Returns the number of currently `Running` tasks.
    pub fn active_count(&self) -> usize {
        self.tasks
            .values()
            .filter(|t| t.status.is_active())
            .count()
    }

    /// Looks up a task by ID.
    pub fn get(&self, id: &str) -> Option<&DelegationTask> {
        self.tasks.get(id)
    }

    /// Returns all tasks in deterministic ID order.
    pub fn tasks(&self) -> &BTreeMap<String, DelegationTask> {
        &self.tasks
    }

    /// Returns direct children of `parent_id` in deterministic ID order.
    pub fn children_of(&self, parent_id: &str) -> Vec<&DelegationTask> {
        self.children
            .get(parent_id)
            .map(|ids| ids.iter().filter_map(|id| self.tasks.get(id)).collect())
            .unwrap_or_default()
    }

    /// Returns all transitive descendant IDs of `root_id` (excluding `root_id`),
    /// sorted deterministically.
    pub fn descendants_of(&self, root_id: &str) -> Vec<String> {
        if !self.tasks.contains_key(root_id) {
            return Vec::new();
        }
        let mut queue = VecDeque::new();
        let mut descendants = Vec::new();
        if let Some(direct) = self.children.get(root_id) {
            for child in direct {
                queue.push_back(child.clone());
            }
        }
        while let Some(curr) = queue.pop_front() {
            if let Some(direct) = self.children.get(&curr) {
                for child in direct {
                    queue.push_back(child.clone());
                }
            }
            descendants.push(curr);
        }
        descendants.sort();
        descendants
    }

    /// Spawns a new root or child delegation task, enforcing depth and concurrency caps.
    pub fn spawn(&mut self, req: SpawnRequest) -> Result<&DelegationTask, DelegationError> {
        let id = req.id.trim();
        if id.is_empty() {
            return Err(DelegationError::EmptyTaskId);
        }
        if self.tasks.contains_key(id) {
            return Err(DelegationError::DuplicateTaskId { id: id.to_string() });
        }

        let depth = match &req.parent_id {
            Some(pid) => {
                let parent = self
                    .tasks
                    .get(pid)
                    .ok_or_else(|| DelegationError::ParentNotFound {
                        parent_id: pid.clone(),
                    })?;
                if parent.status.is_terminal() {
                    return Err(DelegationError::ParentTerminal {
                        parent_id: pid.clone(),
                        status: parent.status,
                    });
                }
                parent.depth + 1
            }
            None => 0,
        };

        if depth > self.limits.max_depth {
            return Err(DelegationError::MaxDepthExceeded {
                depth,
                max_depth: self.limits.max_depth,
            });
        }

        let (status, started_at_ms, last_heartbeat_ms) = if req.start_immediately {
            let active = self.active_count();
            if active >= self.limits.max_concurrent {
                return Err(DelegationError::MaxConcurrencyReached {
                    active,
                    max_concurrent: self.limits.max_concurrent,
                });
            }
            (
                DelegationStatus::Running,
                Some(req.created_at_ms),
                Some(req.created_at_ms),
            )
        } else {
            (DelegationStatus::Queued, None, None)
        };

        let task_id = id.to_string();
        let task = DelegationTask {
            id: task_id.clone(),
            parent_id: req.parent_id.clone(),
            depth,
            title: req.title,
            target_agent: req.target_agent,
            status,
            created_at_ms: req.created_at_ms,
            started_at_ms,
            last_heartbeat_ms,
            finished_at_ms: None,
            result_summary: None,
            error_reason: None,
            checkpoints: Vec::new(),
        };

        if let Some(pid) = req.parent_id {
            let entry = self.children.entry(pid).or_default();
            entry.push(task_id.clone());
            entry.sort();
        }
        self.tasks.insert(task_id.clone(), task);

        Ok(self
            .tasks
            .get(&task_id)
            .expect("inserted task must be present"))
    }

    /// Transitions a task to a new lifecycle status, validating the transition matrix
    /// and enforcing `max_concurrent` when entering `Running`.
    pub fn transition(
        &mut self,
        id: &str,
        to: DelegationStatus,
        now_ms: u64,
        note: Option<String>,
    ) -> Result<&DelegationTask, DelegationError> {
        let from = self
            .tasks
            .get(id)
            .ok_or_else(|| DelegationError::TaskNotFound { id: id.to_string() })?
            .status;

        if !is_valid_transition(from, to) {
            return Err(DelegationError::InvalidTransition {
                id: id.to_string(),
                from,
                to,
            });
        }

        if to == DelegationStatus::Running {
            let active = self.active_count();
            if active >= self.limits.max_concurrent {
                return Err(DelegationError::MaxConcurrencyReached {
                    active,
                    max_concurrent: self.limits.max_concurrent,
                });
            }
        }

        let task = self
            .tasks
            .get_mut(id)
            .expect("task existence verified above");
        task.status = to;

        match to {
            DelegationStatus::Running => {
                if task.started_at_ms.is_none() {
                    task.started_at_ms = Some(now_ms);
                }
                task.last_heartbeat_ms = Some(
                    task.last_heartbeat_ms
                        .map_or(now_ms, |prev| prev.max(now_ms)),
                );
                task.error_reason = None;
            }
            DelegationStatus::Blocked => {
                if note.is_some() {
                    task.error_reason = note;
                }
            }
            DelegationStatus::Queued => {
                task.error_reason = None;
            }
            DelegationStatus::Completed => {
                task.finished_at_ms = Some(now_ms);
                task.result_summary = note;
                task.error_reason = None;
            }
            DelegationStatus::Failed | DelegationStatus::Cancelled => {
                task.finished_at_ms = Some(now_ms);
                task.error_reason = note;
            }
        }

        Ok(self.tasks.get(id).expect("task must remain present"))
    }

    /// Transitions a `Queued` or `Blocked` task to `Running`.
    pub fn start_task(
        &mut self,
        id: &str,
        now_ms: u64,
    ) -> Result<&DelegationTask, DelegationError> {
        self.transition(id, DelegationStatus::Running, now_ms, None)
    }

    /// Transitions a `Queued` or `Running` task to `Blocked`.
    pub fn block_task(
        &mut self,
        id: &str,
        now_ms: u64,
        reason: Option<String>,
    ) -> Result<&DelegationTask, DelegationError> {
        self.transition(id, DelegationStatus::Blocked, now_ms, reason)
    }

    /// Transitions a `Running` task to `Completed`.
    pub fn complete_task(
        &mut self,
        id: &str,
        now_ms: u64,
        summary: Option<String>,
    ) -> Result<&DelegationTask, DelegationError> {
        self.transition(id, DelegationStatus::Completed, now_ms, summary)
    }

    /// Transitions a `Running` or `Blocked` task to `Failed`.
    pub fn fail_task(
        &mut self,
        id: &str,
        now_ms: u64,
        reason: Option<String>,
    ) -> Result<&DelegationTask, DelegationError> {
        self.transition(id, DelegationStatus::Failed, now_ms, reason)
    }

    /// Records a liveness heartbeat for a currently `Running` task.
    pub fn record_heartbeat(&mut self, id: &str, now_ms: u64) -> Result<u64, DelegationError> {
        let task = self
            .tasks
            .get_mut(id)
            .ok_or_else(|| DelegationError::TaskNotFound { id: id.to_string() })?;
        if task.status != DelegationStatus::Running {
            return Err(DelegationError::TaskNotRunning {
                id: id.to_string(),
                status: task.status,
            });
        }
        let updated = task
            .last_heartbeat_ms
            .map_or(now_ms, |prev| prev.max(now_ms));
        task.last_heartbeat_ms = Some(updated);
        Ok(updated)
    }

    /// Records a progress checkpoint (and refreshes the heartbeat) for a `Running` task.
    pub fn record_checkpoint(
        &mut self,
        id: &str,
        label: impl Into<String>,
        progress_pct: Option<u8>,
        detail: Option<String>,
        now_ms: u64,
    ) -> Result<&DelegationCheckpoint, DelegationError> {
        let task = self
            .tasks
            .get_mut(id)
            .ok_or_else(|| DelegationError::TaskNotFound { id: id.to_string() })?;
        if task.status != DelegationStatus::Running {
            return Err(DelegationError::TaskNotRunning {
                id: id.to_string(),
                status: task.status,
            });
        }
        let updated = task
            .last_heartbeat_ms
            .map_or(now_ms, |prev| prev.max(now_ms));
        task.last_heartbeat_ms = Some(updated);
        task.checkpoints.push(DelegationCheckpoint {
            timestamp_ms: now_ms,
            label: label.into(),
            progress_pct: progress_pct.map(|p| p.min(100)),
            detail,
        });
        Ok(task
            .checkpoints
            .last()
            .expect("checkpoint was just pushed"))
    }

    /// Detects all `Running` tasks whose last heartbeat (or start timestamp) is older than
    /// or equal to `timeout_ms` relative to `now_ms`.
    ///
    /// Returns results sorted deterministically by `task_id`.
    pub fn detect_timed_out(&self, now_ms: u64, timeout_ms: u64) -> Vec<TimedOutTask> {
        let mut stale = Vec::new();
        for task in self.tasks.values() {
            if task.status != DelegationStatus::Running {
                continue;
            }
            let last_activity_ms = task
                .last_heartbeat_ms
                .or(task.started_at_ms)
                .unwrap_or(task.created_at_ms);
            if now_ms < last_activity_ms {
                continue;
            }
            let elapsed_ms = now_ms - last_activity_ms;
            if elapsed_ms >= timeout_ms {
                stale.push(TimedOutTask {
                    task_id: task.id.clone(),
                    depth: task.depth,
                    last_activity_ms,
                    elapsed_ms,
                });
            }
        }
        stale
    }

    /// Cancels `root_id` and all non-terminal transitive descendants in a single cascade.
    ///
    /// Already-terminal tasks in the subtree are preserved untouched and reported in
    /// `already_terminal_ids`.
    pub fn cancel_subtree(
        &mut self,
        root_id: &str,
        now_ms: u64,
        reason: Option<String>,
    ) -> Result<CancelSubtreeResult, DelegationError> {
        if !self.tasks.contains_key(root_id) {
            return Err(DelegationError::TaskNotFound {
                id: root_id.to_string(),
            });
        }

        let mut to_visit = VecDeque::new();
        to_visit.push_back(root_id.to_string());

        let mut cancelled_ids = Vec::new();
        let mut already_terminal_ids = Vec::new();

        while let Some(curr_id) = to_visit.pop_front() {
            if let Some(direct) = self.children.get(&curr_id) {
                for child_id in direct {
                    to_visit.push_back(child_id.clone());
                }
            }

            if let Some(task) = self.tasks.get_mut(&curr_id) {
                if task.status.is_terminal() {
                    already_terminal_ids.push(curr_id);
                } else {
                    task.status = DelegationStatus::Cancelled;
                    task.finished_at_ms = Some(now_ms);
                    task.error_reason = if curr_id == root_id {
                        reason.clone().or_else(|| Some("cancelled".to_string()))
                    } else {
                        reason
                            .clone()
                            .or_else(|| Some(format!("cascade_cancelled_by:{root_id}")))
                    };
                    cancelled_ids.push(curr_id);
                }
            }
        }

        cancelled_ids.sort();
        already_terminal_ids.sort();

        Ok(CancelSubtreeResult {
            root_id: root_id.to_string(),
            cancelled_ids,
            already_terminal_ids,
        })
    }

    /// Produces a deterministic rollup summary of the delegation graph.
    pub fn summary(&self) -> DelegationSummary {
        let mut queued = 0;
        let mut running = 0;
        let mut blocked = 0;
        let mut completed = 0;
        let mut failed = 0;
        let mut cancelled = 0;
        let mut max_depth_reached = 0;
        let mut root_ids = Vec::new();
        let mut running_ids = Vec::new();
        let mut failed_ids = Vec::new();

        for task in self.tasks.values() {
            if task.depth > max_depth_reached {
                max_depth_reached = task.depth;
            }
            if task.parent_id.is_none() {
                root_ids.push(task.id.clone());
            }
            match task.status {
                DelegationStatus::Queued => queued += 1,
                DelegationStatus::Running => {
                    running += 1;
                    running_ids.push(task.id.clone());
                }
                DelegationStatus::Blocked => blocked += 1,
                DelegationStatus::Completed => completed += 1,
                DelegationStatus::Failed => {
                    failed += 1;
                    failed_ids.push(task.id.clone());
                }
                DelegationStatus::Cancelled => cancelled += 1,
            }
        }

        let total_tasks = self.tasks.len();
        let all_terminal = total_tasks > 0 && queued == 0 && running == 0 && blocked == 0;

        DelegationSummary {
            total_tasks,
            queued,
            running,
            blocked,
            completed,
            failed,
            cancelled,
            max_depth_reached,
            max_depth_limit: self.limits.max_depth,
            max_concurrent_limit: self.limits.max_concurrent,
            active_slots_remaining: self.limits.max_concurrent.saturating_sub(running),
            all_terminal,
            root_ids,
            running_ids,
            failed_ids,
        }
    }
}

fn is_valid_transition(from: DelegationStatus, to: DelegationStatus) -> bool {
    if from == to {
        return false;
    }
    match from {
        DelegationStatus::Queued => matches!(
            to,
            DelegationStatus::Running | DelegationStatus::Blocked | DelegationStatus::Cancelled
        ),
        DelegationStatus::Running => matches!(
            to,
            DelegationStatus::Blocked
                | DelegationStatus::Completed
                | DelegationStatus::Failed
                | DelegationStatus::Cancelled
        ),
        DelegationStatus::Blocked => matches!(
            to,
            DelegationStatus::Queued
                | DelegationStatus::Running
                | DelegationStatus::Failed
                | DelegationStatus::Cancelled
        ),
        DelegationStatus::Completed | DelegationStatus::Failed | DelegationStatus::Cancelled => {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(id: &str, parent: Option<&str>, created_at_ms: u64, start: bool) -> SpawnRequest {
        SpawnRequest {
            id: id.to_string(),
            parent_id: parent.map(str::to_string),
            title: format!("Task {id}"),
            target_agent: "worker".to_string(),
            created_at_ms,
            start_immediately: start,
        }
    }

    #[test]
    fn enforces_max_depth_cap() {
        let mut graph = DelegationGraph::with_caps(2, 10);

        let root = graph.spawn(req("root", None, 100, true)).unwrap();
        assert_eq!(root.depth, 0);

        let child = graph.spawn(req("child", Some("root"), 110, true)).unwrap();
        assert_eq!(child.depth, 1);

        let grand = graph
            .spawn(req("grand", Some("child"), 120, false))
            .unwrap();
        assert_eq!(grand.depth, 2);

        let err = graph
            .spawn(req("too-deep", Some("grand"), 130, false))
            .unwrap_err();
        assert_eq!(
            err,
            DelegationError::MaxDepthExceeded {
                depth: 3,
                max_depth: 2
            }
        );
    }

    #[test]
    fn enforces_max_concurrency_on_spawn_and_start() {
        let mut graph = DelegationGraph::with_caps(3, 2);

        graph.spawn(req("t1", None, 100, true)).unwrap();
        graph.spawn(req("t2", None, 101, true)).unwrap();

        // Immediate start fails when at cap.
        let err = graph.spawn(req("t3", None, 102, true)).unwrap_err();
        assert_eq!(
            err,
            DelegationError::MaxConcurrencyReached {
                active: 2,
                max_concurrent: 2
            }
        );

        // Queued spawn succeeds, but starting it fails until a slot frees up.
        graph.spawn(req("t3", None, 103, false)).unwrap();
        assert_eq!(
            graph.start_task("t3", 104).unwrap_err(),
            DelegationError::MaxConcurrencyReached {
                active: 2,
                max_concurrent: 2
            }
        );

        // Completing t1 frees a slot so t3 can start.
        graph
            .complete_task("t1", 110, Some("done".to_string()))
            .unwrap();
        let started = graph.start_task("t3", 111).unwrap();
        assert_eq!(started.status, DelegationStatus::Running);
        assert_eq!(graph.active_count(), 2);
    }

    #[test]
    fn rejects_invalid_and_terminal_transitions() {
        let mut graph = DelegationGraph::with_caps(3, 4);
        graph.spawn(req("t1", None, 100, false)).unwrap();

        // Cannot jump straight from Queued to Completed.
        assert_eq!(
            graph.complete_task("t1", 110, None).unwrap_err(),
            DelegationError::InvalidTransition {
                id: "t1".to_string(),
                from: DelegationStatus::Queued,
                to: DelegationStatus::Completed,
            }
        );

        graph.start_task("t1", 120).unwrap();
        graph.block_task("t1", 130, Some("waiting".to_string())).unwrap();
        graph.start_task("t1", 140).unwrap();
        graph.complete_task("t1", 150, Some("ok".to_string())).unwrap();

        // Terminal task cannot transition again or spawn children.
        assert_eq!(
            graph.fail_task("t1", 160, None).unwrap_err(),
            DelegationError::InvalidTransition {
                id: "t1".to_string(),
                from: DelegationStatus::Completed,
                to: DelegationStatus::Failed,
            }
        );
        assert_eq!(
            graph.spawn(req("c1", Some("t1"), 170, false)).unwrap_err(),
            DelegationError::ParentTerminal {
                parent_id: "t1".to_string(),
                status: DelegationStatus::Completed,
            }
        );
    }

    #[test]
    fn records_heartbeats_checkpoints_and_detects_timeouts() {
        let mut graph = DelegationGraph::with_caps(3, 4);
        graph.spawn(req("t1", None, 1_000, true)).unwrap();
        graph.spawn(req("t2", None, 1_000, true)).unwrap();
        graph.spawn(req("t3", None, 1_000, false)).unwrap();

        // Queued task cannot record heartbeat.
        assert_eq!(
            graph.record_heartbeat("t3", 1_500).unwrap_err(),
            DelegationError::TaskNotRunning {
                id: "t3".to_string(),
                status: DelegationStatus::Queued,
            }
        );

        // Refresh t1 via heartbeat, t2 via checkpoint.
        assert_eq!(graph.record_heartbeat("t1", 2_500).unwrap(), 2_500);
        let cp = graph
            .record_checkpoint("t2", "halfway", Some(150), Some("clamped".to_string()), 4_000)
            .unwrap();
        assert_eq!(cp.progress_pct, Some(100));

        // At now=5_000 with timeout=2_000: t1 elapsed=2_500 (stale), t2 elapsed=1_000 (fresh),
        // t3 is Queued (not considered timed out).
        let stale = graph.detect_timed_out(5_000, 2_000);
        assert_eq!(
            stale,
            vec![TimedOutTask {
                task_id: "t1".to_string(),
                depth: 0,
                last_activity_ms: 2_500,
                elapsed_ms: 2_500,
            }]
        );
    }

    #[test]
    fn cascade_cancels_non_terminal_descendants_and_preserves_terminal() {
        let mut graph = DelegationGraph::with_caps(4, 8);
        graph.spawn(req("root", None, 100, true)).unwrap();
        graph.spawn(req("c1", Some("root"), 110, true)).unwrap();
        graph.spawn(req("c2", Some("root"), 115, false)).unwrap();
        graph.spawn(req("g1", Some("c1"), 120, true)).unwrap();
        graph.spawn(req("g2", Some("c1"), 125, true)).unwrap();
        graph.spawn(req("other", None, 130, true)).unwrap();

        // Mark g2 completed before cancelling root.
        graph
            .complete_task("g2", 140, Some("already done".to_string()))
            .unwrap();

        let res = graph
            .cancel_subtree("root", 200, Some("user_abort".to_string()))
            .unwrap();

        assert_eq!(res.root_id, "root");
        assert_eq!(res.cancelled_ids, vec!["c1", "c2", "g1", "root"]);
        assert_eq!(res.already_terminal_ids, vec!["g2"]);

        // Completed descendant stays Completed; unrelated root stays Running.
        assert_eq!(graph.get("g2").unwrap().status, DelegationStatus::Completed);
        assert_eq!(graph.get("other").unwrap().status, DelegationStatus::Running);
        assert_eq!(graph.get("g1").unwrap().status, DelegationStatus::Cancelled);
        assert_eq!(graph.active_count(), 1);
    }

    #[test]
    fn produces_deterministic_rollup_summary() {
        let mut graph = DelegationGraph::with_caps(3, 4);
        graph.spawn(req("r2", None, 100, true)).unwrap();
        graph.spawn(req("r1", None, 100, true)).unwrap();
        graph.spawn(req("c1", Some("r1"), 110, false)).unwrap();
        graph.spawn(req("c2", Some("r2"), 120, true)).unwrap();

        graph.fail_task("c2", 150, Some("boom".to_string())).unwrap();
        graph.block_task("c1", 160, Some("dep".to_string())).unwrap();

        let summary = graph.summary();
        assert_eq!(summary.total_tasks, 4);
        assert_eq!(summary.queued, 0);
        assert_eq!(summary.running, 2);
        assert_eq!(summary.blocked, 1);
        assert_eq!(summary.completed, 0);
        assert_eq!(summary.failed, 1);
        assert_eq!(summary.cancelled, 0);
        assert_eq!(summary.max_depth_reached, 1);
        assert_eq!(summary.active_slots_remaining, 2);
        assert!(!summary.all_terminal);
        assert_eq!(summary.root_ids, vec!["r1", "r2"]);
        assert_eq!(summary.running_ids, vec!["r1", "r2"]);
        assert_eq!(summary.failed_ids, vec!["c2"]);
    }
}
