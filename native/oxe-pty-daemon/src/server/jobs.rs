use super::{parallel::Parallel, send_response, PtyDaemonResponse};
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
    paths: Option<Arc<Semaphore>>,
    running: Arc<Semaphore>,
    parallelism: u32,
    pressured: Arc<AtomicBool>,
    shared: Option<Arc<Semaphore>>,
    parallel: Arc<Parallel>,
}

impl Jobs {
    pub(super) fn new(parallelism: u32, capacity: usize) -> Self {
        Self {
            admitted: Arc::new(Semaphore::new(capacity)),
            paths: None,
            running: Arc::new(Semaphore::new(parallelism as usize)),
            parallelism,
            pressured: Arc::new(AtomicBool::new(false)),
            shared: None,
            parallel: Arc::default(),
        }
    }

    /// Across all connections, at most three heavy reads run. Neither class
    /// can take the third slot by itself. A backlog of filesystem scans
    /// therefore cannot starve an interactive diff (or vice versa).
    /// Sampling, PTY control and latency-sensitive chat batches stay independent.
    pub(super) fn read_queues() -> (Self, Self) {
        let mut background = Self::new(2, 6);
        let mut interactive = Self::new(2, 3);
        // Restoring 16 panes at once asks for the branch of each checkout.
        // Declining those small reads can fan out into two git CLI calls each.
        interactive.paths = Some(Arc::new(Semaphore::new(24)));
        background.shared = Some(Arc::new(Semaphore::new(3)));
        interactive.shared = background.shared.clone();
        interactive.parallel = background.parallel.clone();
        interactive.pressured = background.pressured.clone();
        (background, interactive)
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
        self.parallel.trim(self.pressured.load(Ordering::Relaxed));
    }

    pub(super) fn submit(
        &self,
        id: u64,
        tx: &Outbound,
        work: impl FnOnce() -> PtyDaemonResponse + Send + 'static,
    ) {
        self.submit_with_busy(&self.admitted, id, tx, "native_read_busy", work)
    }

    // Reserve <= 1.5 MiB of path input across the daemon, without granting
    // extra execution slots. Oversized inputs use the normal bounded queue.
    pub(super) fn submit_paths(
        &self,
        id: u64,
        tx: &Outbound,
        bytes: usize,
        work: impl FnOnce() -> PtyDaemonResponse + Send + 'static,
    ) {
        let admission = self
            .paths
            .as_ref()
            .filter(|_| bytes <= 64 * 1024)
            .unwrap_or(&self.admitted);
        self.submit_with_busy(admission, id, tx, "native_read_busy", work)
    }

    // Only algorithms that call rayon should pay to create a parallel pool.
    pub(super) fn submit_parallel(
        &self,
        id: u64,
        tx: &Outbound,
        busy: &'static str,
        work: impl FnOnce() -> PtyDaemonResponse + Send + 'static,
    ) {
        let parallel = self.parallel.clone();
        let pressured = self.pressured.clone();
        self.submit_with_busy(&self.admitted, id, tx, busy, move || {
            match parallel.acquire(pressured.load(Ordering::Relaxed)) {
                Some(pool) => pool.install(work),
                None => PtyDaemonResponse::err(id, "native_read_failed"),
            }
        });
    }

    fn submit_with_busy(
        &self,
        capacity: &Arc<Semaphore>,
        id: u64,
        tx: &Outbound,
        busy: &'static str,
        work: impl FnOnce() -> PtyDaemonResponse + Send + 'static,
    ) {
        let Ok(admission) = capacity.clone().try_acquire_owned() else {
            send_response(tx, PtyDaemonResponse::err(id, busy));
            return;
        };
        let weight = if self.pressured.load(Ordering::Relaxed) {
            self.parallelism
        } else {
            1
        };
        let running = self.running.clone();
        let shared = self.shared.clone();
        let tx = tx.clone();
        tokio::spawn(async move {
            // Always acquire class before shared capacity. A waiting scan
            // must never occupy the slot reserved for the other class.
            let acquire = async move {
                let class = running.acquire_many_owned(weight).await.ok()?;
                let global = match shared {
                    Some(pool) => Some(pool.acquire_owned().await.ok()?),
                    None => None,
                };
                Some((class, global))
            };
            let Some(slot) = (tokio::select! {
                biased;
                _ = tx.closed() => return,
                slot = acquire => slot,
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
    async fn scans_cannot_consume_interactive_capacity_or_block_control() {
        use crate::server::{
            handle_authenticated_request, DaemonState, PtyDaemonRequest, ServerConfig,
            Subscriptions,
        };

        let state = Arc::new(DaemonState::new(&ServerConfig {
            endpoint: String::new(),
            token: String::new(),
            idle_shutdown_ms: 0,
        }));
        let background = &state.reads;
        let global = background.shared.as_ref().unwrap();
        assert_eq!(global.available_permits(), 3);
        assert!(Arc::ptr_eq(
            global,
            state.interactive.shared.as_ref().unwrap()
        ));
        assert!(Arc::ptr_eq(
            &background.parallel,
            &state.interactive.parallel
        ));
        let (tx, mut rx) = crate::outbound::channel();
        // Simulate two scans already running for other clients. Fill the four
        // remaining places with requests from this one.
        let scans = background.running.try_acquire_many(2).unwrap();
        let _admitted = background.admitted.try_acquire_many(2).unwrap();
        let occupied = global.try_acquire_many(2).unwrap();
        for id in 1..=4 {
            background.submit(id, &tx, move || PtyDaemonResponse::ok(id, true));
        }
        let mut sessions = Subscriptions::new(42);
        let diff = |id| PtyDaemonRequest::DiffText {
            id,
            old_text: "a".into(),
            new_text: "b".into(),
            context_lines: None,
        };
        handle_authenticated_request(diff(5), &tx, &state, &mut sessions);
        let frame = timeout(Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let reply: serde_json::Value = serde_json::from_slice(&frame).unwrap();
        assert_eq!(reply["id"], 5);
        assert_eq!(reply["ok"], true);

        // Occupy the last slot too: the reader must answer control immediately.
        let last = timeout(Duration::from_secs(3), global.acquire())
            .await
            .unwrap()
            .unwrap();
        handle_authenticated_request(diff(6), &tx, &state, &mut sessions);
        handle_authenticated_request(
            PtyDaemonRequest::ListSessions { id: 7 },
            &tx,
            &state,
            &mut sessions,
        );
        let control: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(control["id"], 7);
        assert_eq!(control["ok"], true);
        drop((last, occupied, scans));
        let mut ids = Vec::new();
        for _ in 0..5 {
            let frame = timeout(Duration::from_secs(3), rx.recv())
                .await
                .unwrap()
                .unwrap();
            let reply: serde_json::Value = serde_json::from_slice(&frame).unwrap();
            ids.push(reply["id"].as_u64().unwrap());
        }
        ids.sort_unstable();
        assert_eq!(ids, [1, 2, 3, 4, 6]);
    }

    #[tokio::test]
    async fn pane_restore_reserves_small_branches_without_expanding_heavy_queue() {
        use crate::server::{
            handle_authenticated_request, DaemonState, PtyDaemonRequest, ServerConfig,
            Subscriptions,
        };
        let state = Arc::new(DaemonState::new(&ServerConfig {
            endpoint: String::new(),
            token: String::new(),
            idle_shutdown_ms: 0,
        }));
        let (tx, mut rx) = crate::outbound::channel();
        let mut sessions = Subscriptions::new(1);
        let heavy = state.interactive.admitted.try_acquire_many(3).unwrap();
        let running = state.interactive.running.try_acquire_many(2).unwrap();
        for id in 1..=17 {
            let cwd = if id == 17 {
                "x".repeat(64 * 1024 + 1)
            } else {
                ".".into()
            };
            let request = PtyDaemonRequest::GitBranch {
                id,
                cwd,
                home: None,
            };
            handle_authenticated_request(request, &tx, &state, &mut sessions);
        }
        let rejected: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(rejected["id"], 17);
        assert_eq!(rejected["error"], "native_read_busy");
        assert!(rx.is_empty());
        drop((heavy, running));
        let mut ids = Vec::new();
        for _ in 0..16 {
            let frame = timeout(Duration::from_secs(3), rx.recv())
                .await
                .unwrap()
                .unwrap();
            let reply: serde_json::Value = serde_json::from_slice(&frame).unwrap();
            assert_eq!(reply["ok"], true);
            ids.push(reply["id"].as_u64().unwrap());
        }
        ids.sort_unstable();
        assert_eq!(ids, (1..=16).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn disconnect_returns_class_slot_while_waiting_for_shared_budget() {
        let (reads, interactive) = Jobs::read_queues();
        reads.update_pressure(9, 100);
        assert!(interactive.pressured.load(Ordering::Relaxed));
        let _held = reads.shared.as_ref().unwrap().try_acquire_many(3).unwrap();
        let (tx, rx) = crate::outbound::channel();
        interactive.submit(8, &tx, || panic!("disconnected work ran"));
        timeout(Duration::from_secs(2), async {
            while interactive.running.available_permits() > 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        drop(rx);
        let _released = timeout(Duration::from_secs(2), interactive.admitted.acquire_many(3))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(interactive.running.available_permits(), 2);
        reads.update_pressure(15, 100);
        assert!(!interactive.pressured.load(Ordering::Relaxed));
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

    #[derive(Clone, Copy, Debug)]
    enum ShutdownLoad {
        Idle,
        PendingRead,
        BlockedRead,
    }

    // Keep the client half-open so it can read replies even after shutdown.
    // An accepted job owns an Outbound clone until it finishes or is cancelled.
    // Observe the server signal separately from the authenticated reply. This
    // is not process exit time and does not measure the Windows pipe or ConPTY.
    async fn post_reply_delay(load: ShutdownLoad) -> Duration {
        use crate::protocol::PTY_DAEMON_PROTOCOL_VERSION;
        use crate::server::{handle_connection, DaemonState, ServerConfig};
        use tokio::io::{duplex, AsyncBufReadExt, AsyncWriteExt, BufReader};

        let state = Arc::new(DaemonState::new(&ServerConfig {
            endpoint: String::new(),
            token: "a".repeat(32),
            idle_shutdown_ms: 0,
        }));
        let held = state
            .interactive
            .running
            .acquire_many(state.interactive.parallelism)
            .await
            .unwrap();
        let (client, server) = duplex(4096);
        let task = tokio::spawn(handle_connection(server, state.clone()));
        let mut client = BufReader::new(client);
        let hello = serde_json::json!({
            "type": "hello", "id": 1, "protocolVersion": PTY_DAEMON_PROTOCOL_VERSION,
            "token": state.token,
        });
        client
            .write_all(format!("{hello}\n").as_bytes())
            .await
            .unwrap();
        if !matches!(load, ShutdownLoad::Idle) {
            client
                .write_all(b"{\"type\":\"gitBranch\",\"id\":2,\"cwd\":\"\"}\n")
                .await
                .unwrap();
        }
        client
            .write_all(b"{\"type\":\"shutdown\",\"id\":3}\n")
            .await
            .unwrap();
        client.shutdown().await.unwrap();
        let mut lines = client.lines();
        for id in [1, 3] {
            let line = lines.next_line().await.unwrap().unwrap();
            let reply: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(reply["id"], id);
            assert_eq!(reply["ok"], true);
        }
        let start = std::time::Instant::now();
        if matches!(load, ShutdownLoad::PendingRead) {
            drop(held);
            let line = lines.next_line().await.unwrap().unwrap();
            let reply: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(reply["id"], 2);
            assert_eq!(reply["ok"], true);
        }
        state.shutdown_notify.notified().await;
        let delay = start.elapsed();
        task.await.unwrap();
        assert!(lines.next_line().await.unwrap().is_none());
        assert!(!state.has_active_clients());
        delay
    }

    #[tokio::test]
    async fn shutdown_preserves_an_admitted_read_after_the_ack_and_bounds_a_stuck_sender() {
        for load in [ShutdownLoad::PendingRead, ShutdownLoad::BlockedRead] {
            timeout(Duration::from_secs(3), post_reply_delay(load))
                .await
                .expect("a retained sender blocked daemon shutdown");
        }
    }

    #[tokio::test]
    #[ignore = "manual shutdown timing with synthetic held read permits"]
    async fn measure_post_reply_delay() {
        for load in [
            ShutdownLoad::Idle,
            ShutdownLoad::PendingRead,
            ShutdownLoad::BlockedRead,
        ] {
            let mut samples = Vec::new();
            for _ in 0..5 {
                let delay = timeout(Duration::from_secs(3), post_reply_delay(load))
                    .await
                    .unwrap();
                samples.push(delay.as_micros());
            }
            eprintln!("shutdown ACK to server signal {load:?}, us: {samples:?}");
        }
    }
}
