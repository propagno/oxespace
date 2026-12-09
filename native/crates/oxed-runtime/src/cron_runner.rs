//! Deterministic multi-schedule Cron due-evaluator (`CronRunnerEngine`) with
//! late-grace window evaluation, `max_concurrent` queueing, and active-run tracking.

use crate::cron_eval::evaluate_cron;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

/// Configured cron schedule tracked by [`CronRunnerEngine`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CronSchedule {
    pub id: String,
    pub expression: String,
    pub enabled: bool,
    /// Maximum delay (ms) after a scheduled fire time during which a missed run is still due.
    pub late_grace_ms: u64,
    /// Last scheduled timestamp (ms) that was dispatched or enqueued for this schedule.
    pub last_run_ms: Option<u64>,
}

/// Currently executing cron run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveRun {
    pub run_id: String,
    pub schedule_id: String,
    pub scheduled_for_ms: u64,
    pub started_at_ms: u64,
}

/// Due cron run waiting for an execution slot under `max_concurrent`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedRun {
    pub schedule_id: String,
    pub scheduled_for_ms: u64,
    pub enqueued_at_ms: u64,
}

/// Deterministic result of a single [`CronRunnerEngine::tick`] evaluation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TickReport {
    pub now_ms: u64,
    pub started: Vec<ActiveRun>,
    pub queued: Vec<QueuedRun>,
    pub skipped_invalid: Vec<(String, String)>,
}

/// Deterministic multi-schedule due-evaluator with concurrency limits and queueing.
#[derive(Debug, Clone)]
pub struct CronRunnerEngine {
    max_concurrent: usize,
    schedules: BTreeMap<String, CronSchedule>,
    active_runs: BTreeMap<String, ActiveRun>,
    queue: VecDeque<QueuedRun>,
    next_run_seq: u64,
}

impl CronRunnerEngine {
    /// Creates a new engine enforcing `max_concurrent` (clamped to at least 1).
    pub fn new(max_concurrent: usize) -> Self {
        Self {
            max_concurrent: max_concurrent.max(1),
            schedules: BTreeMap::new(),
            active_runs: BTreeMap::new(),
            queue: VecDeque::new(),
            next_run_seq: 1,
        }
    }

    /// Returns the configured maximum concurrency limit.
    pub fn max_concurrent(&self) -> usize {
        self.max_concurrent
    }

    /// Registers or updates a cron schedule by its `id`.
    pub fn upsert_schedule(&mut self, schedule: CronSchedule) {
        self.schedules.insert(schedule.id.clone(), schedule);
    }

    /// Removes a cron schedule by `schedule_id`.
    pub fn remove_schedule(&mut self, schedule_id: &str) -> Option<CronSchedule> {
        self.schedules.remove(schedule_id)
    }

    /// Returns a reference to all currently active runs in deterministic `run_id` order.
    pub fn active_runs(&self) -> Vec<&ActiveRun> {
        self.active_runs.values().collect()
    }

    /// Returns a reference to all queued runs in FIFO order.
    pub fn queued_runs(&self) -> Vec<&QueuedRun> {
        self.queue.iter().collect()
    }

    /// Returns true if `schedule_id` currently has an active run.
    pub fn is_schedule_active(&self, schedule_id: &str) -> bool {
        self.active_runs
            .values()
            .any(|run| run.schedule_id == schedule_id)
    }

    /// Returns true if `schedule_id` is currently waiting in the queue.
    pub fn is_schedule_queued(&self, schedule_id: &str) -> bool {
        self.queue.iter().any(|item| item.schedule_id == schedule_id)
    }

    /// Computes whether `schedule` has a due firing within `[now_ms - late_grace_ms, now_ms]`
    /// that is strictly newer than `schedule.last_run_ms`.
    ///
    /// When multiple occurrences fall within the grace window, returns the latest due timestamp.
    pub fn evaluate_due_at(
        &self,
        schedule: &CronSchedule,
        now_ms: u64,
    ) -> Result<Option<u64>, String> {
        if !schedule.enabled {
            return Ok(None);
        }

        let window_start = now_ms.saturating_sub(schedule.late_grace_ms);
        let lower_bound = match schedule.last_run_ms {
            Some(last) => window_start.max(last.saturating_add(1)),
            None => window_start,
        };
        if lower_bound > now_ms {
            return Ok(None);
        }

        // `evaluate_cron` starts scanning at `(from_ms / 60_000) + 1`, so step back 1 minute
        // to make `lower_bound` inclusive when it aligns on a whole minute.
        let mut cursor_ms = lower_bound.saturating_sub(60_000);
        let mut latest_due: Option<u64> = None;

        loop {
            let eval = evaluate_cron(&schedule.expression, cursor_ms, 20);
            if !eval.valid {
                return Err(eval
                    .error
                    .unwrap_or_else(|| "Invalid cron expression".to_string()));
            }
            if eval.next_runs_ms.is_empty() {
                break;
            }

            let mut reached_future = false;
            let mut last_seen = cursor_ms;
            for run_ms in eval.next_runs_ms {
                last_seen = run_ms;
                if run_ms > now_ms {
                    reached_future = true;
                    break;
                }
                if run_ms >= lower_bound {
                    latest_due = Some(run_ms);
                }
            }

            if reached_future || last_seen <= cursor_ms {
                break;
            }
            cursor_ms = last_seen;
        }

        Ok(latest_due)
    }

    fn start_run(
        &mut self,
        schedule_id: String,
        scheduled_for_ms: u64,
        started_at_ms: u64,
    ) -> ActiveRun {
        let seq = self.next_run_seq;
        self.next_run_seq += 1;
        let run_id = format!("run-{seq:06}-{schedule_id}");
        let active = ActiveRun {
            run_id: run_id.clone(),
            schedule_id,
            scheduled_for_ms,
            started_at_ms,
        };
        self.active_runs.insert(run_id, active.clone());
        active
    }

    /// Promotes queued runs into active execution slots up to `max_concurrent`.
    pub fn drain_queue(&mut self, now_ms: u64) -> Vec<ActiveRun> {
        let mut started = Vec::new();
        let mut deferred = VecDeque::new();

        while let Some(queued) = self.queue.pop_front() {
            if self.active_runs.len() >= self.max_concurrent {
                deferred.push_back(queued);
                continue;
            }
            if self.is_schedule_active(&queued.schedule_id) {
                deferred.push_back(queued);
                continue;
            }
            let active = self.start_run(queued.schedule_id, queued.scheduled_for_ms, now_ms);
            started.push(active);
        }

        self.queue = deferred;
        started
    }

    /// Marks an active run as completed and frees its concurrency slot.
    pub fn complete_run(&mut self, run_id: &str) -> Option<ActiveRun> {
        self.active_runs.remove(run_id)
    }

    /// Evaluates all schedules at `now_ms`, starts due runs up to `max_concurrent`,
    /// and queues overflow runs deterministically.
    pub fn tick(&mut self, now_ms: u64) -> TickReport {
        let mut started = self.drain_queue(now_ms);
        let mut queued = Vec::new();
        let mut skipped_invalid = Vec::new();

        let mut due_candidates: Vec<(String, u64)> = Vec::new();
        for (id, schedule) in &self.schedules {
            if !schedule.enabled || self.is_schedule_active(id) || self.is_schedule_queued(id) {
                continue;
            }
            match self.evaluate_due_at(schedule, now_ms) {
                Ok(Some(scheduled_for_ms)) => {
                    due_candidates.push((id.clone(), scheduled_for_ms));
                }
                Ok(None) => {}
                Err(err) => {
                    skipped_invalid.push((id.clone(), err));
                }
            }
        }

        for (schedule_id, scheduled_for_ms) in due_candidates {
            if let Some(sched) = self.schedules.get_mut(&schedule_id) {
                sched.last_run_ms = Some(scheduled_for_ms);
            }
            if self.active_runs.len() < self.max_concurrent {
                let active = self.start_run(schedule_id, scheduled_for_ms, now_ms);
                started.push(active);
            } else {
                let item = QueuedRun {
                    schedule_id,
                    scheduled_for_ms,
                    enqueued_at_ms: now_ms,
                };
                self.queue.push_back(item.clone());
                queued.push(item);
            }
        }

        TickReport {
            now_ms,
            started,
            queued,
            skipped_invalid,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 2026-01-01T00:00:00Z = 1_767_225_600_000 ms
    const BASE_MS: u64 = 1_767_225_600_000;

    fn make_schedule(id: &str, expr: &str, late_grace_ms: u64) -> CronSchedule {
        CronSchedule {
            id: id.to_string(),
            expression: expr.to_string(),
            enabled: true,
            late_grace_ms,
            last_run_ms: None,
        }
    }

    #[test]
    fn evaluates_due_within_late_grace_window() {
        let mut engine = CronRunnerEngine::new(2);
        engine.upsert_schedule(make_schedule("s1", "*/5 * * * *", 60_000));

        // 00:05:30Z is 30s after the 00:05:00Z fire time -> within 60s grace window.
        let now = BASE_MS + 5 * 60_000 + 30_000;
        let report = engine.tick(now);
        assert_eq!(report.started.len(), 1);
        assert_eq!(report.started[0].schedule_id, "s1");
        assert_eq!(report.started[0].scheduled_for_ms, BASE_MS + 5 * 60_000);
        assert!(report.queued.is_empty());

        // Completing and ticking again at 00:05:45Z must NOT re-trigger the 00:05:00Z slot.
        engine.complete_run(&report.started[0].run_id);
        let second = engine.tick(BASE_MS + 5 * 60_000 + 45_000);
        assert!(second.started.is_empty());
        assert!(second.queued.is_empty());

        // Outside grace window: 00:06:30Z for a schedule with 30s grace.
        let mut strict_engine = CronRunnerEngine::new(2);
        strict_engine.upsert_schedule(make_schedule("s2", "*/5 * * * *", 30_000));
        let missed = strict_engine.tick(BASE_MS + 6 * 60_000 + 30_000);
        assert!(missed.started.is_empty());
    }

    #[test]
    fn enforces_max_concurrent_and_drains_queue_on_completion() {
        let mut engine = CronRunnerEngine::new(2);
        engine.upsert_schedule(make_schedule("a-job", "*/5 * * * *", 60_000));
        engine.upsert_schedule(make_schedule("b-job", "*/5 * * * *", 60_000));
        engine.upsert_schedule(make_schedule("c-job", "*/5 * * * *", 60_000));

        let fire_time = BASE_MS + 5 * 60_000;
        let first = engine.tick(fire_time);
        assert_eq!(first.started.len(), 2);
        assert_eq!(first.started[0].schedule_id, "a-job");
        assert_eq!(first.started[1].schedule_id, "b-job");
        assert_eq!(first.queued.len(), 1);
        assert_eq!(first.queued[0].schedule_id, "c-job");
        assert_eq!(engine.active_runs().len(), 2);
        assert_eq!(engine.queued_runs().len(), 1);

        // Complete a-job -> next tick promotes c-job from queue.
        let done = engine.complete_run(&first.started[0].run_id);
        assert!(done.is_some());
        assert_eq!(engine.active_runs().len(), 1);

        let promoted = engine.tick(fire_time + 5_000);
        assert_eq!(promoted.started.len(), 1);
        assert_eq!(promoted.started[0].schedule_id, "c-job");
        assert_eq!(promoted.started[0].started_at_ms, fire_time + 5_000);
        assert!(engine.queued_runs().is_empty());
        assert_eq!(engine.active_runs().len(), 2);
    }

    #[test]
    fn reports_invalid_expressions_and_skips_disabled_schedules() {
        let mut engine = CronRunnerEngine::new(2);
        engine.upsert_schedule(make_schedule("bad", "not a cron", 60_000));
        let mut disabled = make_schedule("off", "* * * * *", 60_000);
        disabled.enabled = false;
        engine.upsert_schedule(disabled);

        let report = engine.tick(BASE_MS + 60_000);
        assert!(report.started.is_empty());
        assert!(report.queued.is_empty());
        assert_eq!(report.skipped_invalid.len(), 1);
        assert_eq!(report.skipped_invalid[0].0, "bad");
    }
}
