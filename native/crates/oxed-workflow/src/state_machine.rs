//! Deterministic workflow execution state machine with cascade-blocking and retry tracking.

use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskRunStatus {
    Pending,
    Running,
    Completed,
    Failed,
    Blocked,
    Cancelled,
}

#[derive(Debug)]
pub struct WorkflowRunState {
    deps: HashMap<String, Vec<String>>,
    status: HashMap<String, TaskRunStatus>,
    attempts: HashMap<String, u32>,
    max_retries: u32,
}

impl WorkflowRunState {
    pub fn new(task_deps: HashMap<String, Vec<String>>, max_retries: u32) -> Self {
        let status = task_deps
            .keys()
            .map(|k| (k.clone(), TaskRunStatus::Pending))
            .collect();
        let attempts = task_deps.keys().map(|k| (k.clone(), 0)).collect();
        Self {
            deps: task_deps,
            status,
            attempts,
            max_retries,
        }
    }

    pub fn ready_tasks(&self) -> Vec<String> {
        let mut ready = Vec::new();
        for (id, st) in &self.status {
            if *st != TaskRunStatus::Pending {
                continue;
            }
            let all_done = self
                .deps
                .get(id)
                .map(|ds| {
                    ds.iter()
                        .all(|d| self.status.get(d) == Some(&TaskRunStatus::Completed))
                })
                .unwrap_or(true);
            if all_done {
                ready.push(id.clone());
            }
        }
        ready.sort();
        ready
    }

    pub fn mark_running(&mut self, id: &str) -> Result<u32, &'static str> {
        match self.status.get_mut(id) {
            Some(st) if *st == TaskRunStatus::Pending => {
                *st = TaskRunStatus::Running;
                let count = self.attempts.entry(id.to_string()).or_insert(0);
                *count += 1;
                Ok(*count)
            }
            _ => Err("task_not_pending"),
        }
    }

    pub fn mark_completed(&mut self, id: &str) {
        if let Some(st) = self.status.get_mut(id) {
            *st = TaskRunStatus::Completed;
        }
    }

    /// Marks a task failed; if retries remain, resets to `Pending`, else marks `Failed`
    /// and cascade-blocks all transitive dependents.
    pub fn mark_failed(&mut self, id: &str) -> TaskRunStatus {
        let tries = *self.attempts.get(id).unwrap_or(&0);
        if tries <= self.max_retries {
            if let Some(st) = self.status.get_mut(id) {
                *st = TaskRunStatus::Pending;
                return TaskRunStatus::Pending;
            }
        }
        if let Some(st) = self.status.get_mut(id) {
            *st = TaskRunStatus::Failed;
        }
        self.cascade_block(id);
        TaskRunStatus::Failed
    }

    pub fn status_of(&self, id: &str) -> Option<TaskRunStatus> {
        self.status.get(id).copied()
    }

    fn cascade_block(&mut self, failed_id: &str) {
        let mut queue = vec![failed_id.to_string()];
        let mut visited = HashSet::new();
        while let Some(curr) = queue.pop() {
            if !visited.insert(curr.clone()) {
                continue;
            }
            for (task_id, ds) in &self.deps {
                if ds.iter().any(|d| d == &curr) {
                    if self.status.get(task_id) == Some(&TaskRunStatus::Pending) {
                        self.status.insert(task_id.clone(), TaskRunStatus::Blocked);
                        queue.push(task_id.clone());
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
    fn retries_once_then_cascade_blocks_dependents() {
        let mut deps = HashMap::new();
        deps.insert("T1".to_string(), vec![]);
        deps.insert("T2".to_string(), vec!["T1".to_string()]);
        deps.insert("T3".to_string(), vec!["T2".to_string()]);

        let mut wf = WorkflowRunState::new(deps, 1);
        assert_eq!(wf.ready_tasks(), vec!["T1"]);
        assert_eq!(wf.mark_running("T1"), Ok(1));
        assert_eq!(wf.mark_failed("T1"), TaskRunStatus::Pending); // retry 1 allowed
        assert_eq!(wf.mark_running("T1"), Ok(2));
        assert_eq!(wf.mark_failed("T1"), TaskRunStatus::Failed); // exhausted -> cascade block
        assert_eq!(wf.status_of("T2"), Some(TaskRunStatus::Blocked));
        assert_eq!(wf.status_of("T3"), Some(TaskRunStatus::Blocked));
    }
}
