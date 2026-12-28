//! Opt-in spans for the authenticated shutdown reply. No logging or disk I/O
//! on the daemon. The last drop here need not be the final owner of a PTY.
use serde_json::{json, Value};
use std::time::Instant;

pub(super) struct Timing {
    start: Instant,
    stop_ms: u64,
}

impl Timing {
    pub(super) fn before_release(&mut self) {
        self.stop_ms = self.start.elapsed().as_millis() as u64;
    }
}

pub(super) fn response(trace: bool, stop: impl FnOnce(Option<&mut Timing>) -> usize) -> Value {
    let mut timing = trace.then(|| Timing {
        start: Instant::now(),
        stop_ms: 0,
    });
    let terminated = stop(timing.as_mut());
    let mut reply = json!({ "terminated": terminated });
    if let Some(timing) = timing {
        let elapsed = timing.start.elapsed().as_millis() as u64;
        reply["shutdownTiming"] = json!({
            "stopMs": timing.stop_ms,
            "releaseMs": elapsed.saturating_sub(timing.stop_ms),
        });
    }
    reply
}

// ClosePseudoConsole may wait on each console host. Bound the temporary
// workers to 15 plus the caller even for much larger workspaces.
#[cfg(windows)]
pub(super) fn release_lanes(count: usize) -> usize {
    if count < 4 {
        1
    } else {
        count.min(16)
    }
}

// TerminateJobObject can also block. Use the same bounded workers for both
// stages, but hold every master until *all* stops have completed. A successful
// reply must still wait for the last local drop, including on a failed spawn.
#[cfg(windows)]
pub(super) fn stop_and_release<T: Send>(
    lanes: usize,
    active: Vec<T>,
    stop: impl Fn(&T) + Sync,
    before_release: impl FnOnce(&[T]),
) {
    use std::sync::{mpsc, Mutex};
    if lanes <= 1 {
        for item in &active {
            stop(item);
        }
        before_release(&active);
        return;
    }

    let count = active.len();
    let pending = Mutex::new(active);
    let stopped = Mutex::new(Vec::with_capacity(count));
    // Every item fits even when the caller has to perform every stop.
    let (tx, rx) = mpsc::sync_channel(count);
    let terminate = |tx: mpsc::SyncSender<T>| loop {
        let item = pending.lock().unwrap().pop();
        let Some(item) = item else { break };
        stop(&item);
        // The receiver lives until the last sender has finished.
        let _ = tx.send(item);
    };
    let release = || loop {
        let item = stopped.lock().unwrap().pop();
        let Some(item) = item else { break };
        drop(item);
    };
    std::thread::scope(|scope| {
        let start = pending.lock().unwrap();
        let mut items = stopped.lock().unwrap();
        for _ in 1..lanes {
            let tx = tx.clone();
            let terminate = &terminate;
            let release = &release;
            let _ = std::thread::Builder::new().spawn_scoped(scope, move || {
                terminate(tx);
                release();
            });
        }
        // Create workers before competing with shell teardown. Failed starts
        // drop their sender and never count towards a fixed barrier.
        drop(start);
        terminate(tx);
        items.extend(rx);
        before_release(&items);
        drop(items);
        release();
    });
}

#[cfg(all(test, windows))]
mod probe;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_reply_stays_exact_and_diagnostic_reply_has_only_counts_and_durations() {
        let plain = response(false, |timing| {
            assert!(timing.is_none());
            16
        });
        assert_eq!(plain, json!({ "terminated": 16 }));
        let traced = response(true, |timing| {
            timing.unwrap().before_release();
            4
        });
        assert_eq!(traced["terminated"], 4);
        let spans = traced["shutdownTiming"].as_object().unwrap();
        assert_eq!(spans.len(), 2);
        assert!(spans["stopMs"].is_u64() && spans["releaseMs"].is_u64());
    }
}
