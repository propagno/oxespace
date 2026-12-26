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

// Creating threads after TerminateJobObject competes with exit of the shell
// processes. Prepare the helpers first. No worker can take a master before
// every session has been stopped. A slow close never blocks the queue lock.
#[cfg(windows)]
pub(super) fn release<T: Send>(lanes: usize, stop: impl FnOnce() -> Vec<T>) {
    if lanes <= 1 {
        drop(stop());
        return;
    }
    let pending = std::sync::Mutex::new(Vec::new());
    let drain = || loop {
        let item = pending.lock().unwrap().pop();
        match item {
            Some(item) => drop(item),
            None => break,
        }
    };
    std::thread::scope(|scope| {
        let mut items = pending.lock().unwrap();
        let (starting, ready) = std::sync::mpsc::channel::<()>();
        for _ in 1..lanes {
            // If a thread cannot start the caller still drains every item.
            let starting = starting.clone();
            let drain = &drain;
            let _ = std::thread::Builder::new().spawn_scoped(scope, move || {
                drop(starting);
                drain();
            });
        }
        // Wait for startup, including failed spawns, without a fixed barrier.
        drop(starting);
        let _ = ready.recv();
        *items = stop();
        drop(items);
        drain();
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
