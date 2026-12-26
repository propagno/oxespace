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

// ClosePseudoConsole may block on each console host. Keep small shutdowns
// unchanged. Beyond two consoles per lane, allow up to seven helpers plus
// the caller, only for the duration of this drain.
#[cfg(windows)]
pub(super) fn release_lanes(count: usize) -> usize {
    if count > 8 {
        8
    } else {
        4
    }
}

// Join every drop before acknowledging shutdown.
#[cfg(windows)]
pub(super) fn release<T: Send>(mut remaining: Vec<T>, lanes: usize) {
    if remaining.len() < 4 {
        return;
    }
    std::thread::scope(|scope| {
        let size = remaining.len().div_ceil(lanes);
        while remaining.len() > size {
            let batch = remaining.split_off(remaining.len() - size);
            // On spawn failure the closure drops its batch locally.
            let _ = std::thread::Builder::new().spawn_scoped(scope, move || drop(batch));
        }
        drop(remaining);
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
