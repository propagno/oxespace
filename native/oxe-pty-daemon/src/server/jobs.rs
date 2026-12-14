use super::{send_response, PtyDaemonResponse};
use crate::outbound::Outbound;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tokio::sync::Semaphore;

/// Limit admission before spawning. Waiting on the execution semaphore never
/// occupies a blocking worker or stalls the connection's PTY/control reader.
pub(super) struct Jobs {
    admitted: Arc<Semaphore>,
    running: Arc<Semaphore>,
    parallelism: u32,
    pressured: AtomicBool,
}

impl Jobs {
    pub(super) fn new(parallelism: u32, capacity: usize) -> Self {
        Self {
            admitted: Arc::new(Semaphore::new(capacity)),
            running: Arc::new(Semaphore::new(parallelism as usize)),
            parallelism,
            pressured: AtomicBool::new(false),
        }
    }

    /// Use existing monitor samples. Hysteresis avoids oscillation around 10%.
    /// Only subsequent reads change weight, never interrupt in-flight work.
    pub(super) fn update_pressure(&self, available: u64, total: u64) {
        if total == 0 {
            return;
        }
        let percent = available.saturating_mul(100) / total;
        if percent <= 10 || percent >= 15 {
            self.pressured.store(percent <= 10, Ordering::Relaxed);
        }
    }

    pub(super) fn submit(
        &self,
        id: u64,
        tx: &Outbound,
        work: impl FnOnce() -> PtyDaemonResponse + Send + 'static,
    ) {
        let Ok(admission) = self.admitted.clone().try_acquire_owned() else {
            send_response(tx, PtyDaemonResponse::err(id, "native_read_busy"));
            return;
        };
        let weight = if self.pressured.load(Ordering::Relaxed) {
            self.parallelism
        } else {
            1
        };
        let running = self.running.clone();
        let tx = tx.clone();
        tokio::spawn(async move {
            let Ok(slot) = (tokio::select! {
                _ = tx.closed() => return,
                slot = running.acquire_many_owned(weight) => slot,
            }) else {
                return;
            };
            let reply = tx.clone();
            let task = tokio::task::spawn_blocking(move || {
                let _permits = (admission, slot);
                if !reply.is_closed() {
                    send_response(&reply, work());
                }
            });
            if task.await.is_err() {
                send_response(&tx, PtyDaemonResponse::err(id, "native_read_failed"));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::{timeout, Duration};

    #[tokio::test]
    async fn pressure_serializes_then_recovers_and_overflow_reports_its_id() {
        let jobs = Jobs::new(2, 2);
        let held = jobs.running.try_acquire().unwrap();
        let (tx, mut rx) = crate::outbound::channel();
        jobs.update_pressure(10, 100);
        jobs.update_pressure(12, 100);
        jobs.update_pressure(0, 0);
        assert!(jobs.pressured.load(Ordering::Relaxed));
        for id in 1..=3 {
            jobs.submit(id, &tx, move || PtyDaemonResponse::ok(id, true));
        }
        let busy: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(busy["id"], 3);
        assert_eq!(busy["error"], "native_read_busy");
        tokio::task::yield_now().await;
        assert!(rx.is_empty());
        drop(held);
        timeout(Duration::from_secs(3), async {
            let mut ids = Vec::new();
            for _ in 0..2 {
                let msg: serde_json::Value =
                    serde_json::from_slice(&rx.recv().await.unwrap()).unwrap();
                ids.push(msg["id"].as_u64().unwrap());
            }
            ids.sort_unstable();
            assert_eq!(ids, [1, 2]);
        })
        .await
        .unwrap();
        jobs.update_pressure(15, 100);
        assert!(!jobs.pressured.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn abandoned_waiter_releases_admission_without_running() {
        let jobs = Jobs::new(1, 1);
        let _held = jobs.running.try_acquire().unwrap();
        let (tx, rx) = crate::outbound::channel();
        let ran = Arc::new(AtomicBool::new(false));
        let flag = ran.clone();
        jobs.submit(1, &tx, move || {
            flag.store(true, Ordering::Relaxed);
            PtyDaemonResponse::ok(1, true)
        });
        drop(rx);
        let _released = timeout(Duration::from_secs(2), jobs.admitted.acquire())
            .await
            .unwrap()
            .unwrap();
        assert!(!ran.load(Ordering::Relaxed));
    }
}
