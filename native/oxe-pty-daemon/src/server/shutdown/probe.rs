//! Bounded, manual component probe. No Electron, user profile or provider.
use super::{release_lanes, stop_and_release};
use crate::server::{spawn_pty_session, DaemonState, ServerConfig, SpawnParams};
use std::collections::HashSet;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

struct Measured<T> {
    value: Option<T>,
    durations: mpsc::Sender<u128>,
}

impl<T> Drop for Measured<T> {
    fn drop(&mut self) {
        let start = Instant::now();
        drop(self.value.take());
        let _ = self.durations.send(start.elapsed().as_micros());
    }
}

#[test]
fn joins_all_releases_including_partial_batches() {
    for size in [0, 1, 3, 4, 5, 8, 9, 15, 16, 17, 32] {
        let (tx, rx) = mpsc::channel();
        let items = (0..size)
            .map(|_| Measured {
                value: Some(()),
                durations: tx.clone(),
            })
            .collect();
        let lanes = release_lanes(size);
        assert_eq!(lanes, if size < 4 { 1 } else { size.min(16) });
        let stops = std::sync::atomic::AtomicUsize::new(0);
        stop_and_release(
            lanes,
            items,
            |_| {
                stops.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            },
            |all| {
                assert_eq!(all.len(), size);
                assert_eq!(stops.load(std::sync::atomic::Ordering::Relaxed), size);
                assert_eq!(rx.try_recv(), Err(mpsc::TryRecvError::Empty));
            },
        );
        drop(tx);
        assert_eq!(rx.try_iter().count(), size);
        assert_eq!(rx.try_recv(), Err(mpsc::TryRecvError::Disconnected));
    }
}

#[test]
#[ignore = "manual Windows ConPTY comparison, launches up to 16 isolated shells"]
fn measure_conpty_release() {
    let count: usize = std::env::var("OXE_PROBE_SHELLS").unwrap().parse().unwrap();
    let lanes: usize = std::env::var("OXE_PROBE_LANES").unwrap().parse().unwrap();
    assert!(matches!(count, 1 | 4 | 8 | 16));
    assert!(matches!(lanes, 4 | 8 | 16));
    let state = DaemonState::new(&ServerConfig {
        endpoint: String::new(),
        token: String::new(),
        idle_shutdown_ms: 0,
    });
    let (exited, exits) = mpsc::channel();
    let mut pids = HashSet::new();
    for i in 0..count {
        let params = SpawnParams {
            session_id: format!("probe-{i}"),
            file: std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join("System32")
                .join("cmd.exe")
                .into_os_string()
                .into_string()
                .unwrap(),
            args: vec!["/d".into(), "/q".into()],
            cwd: std::env::temp_dir().to_str().unwrap().into(),
            cols: 80,
            rows: 24,
            env: Some(
                std::env::vars()
                    .filter(|(k, _)| {
                        matches!(
                            k.to_ascii_uppercase().as_str(),
                            "SYSTEMROOT" | "COMSPEC" | "WINDIR" | "TEMP" | "TMP"
                        )
                    })
                    .collect(),
            ),
        };
        let tx = exited.clone();
        let session = spawn_pty_session(
            params,
            state.sessions.clone(),
            state.tracked_groups.clone(),
            Arc::new(move || {
                let _ = tx.send(i);
            }),
        )
        .unwrap();
        let pid = session.guard.as_ref().unwrap().root_pid();
        assert!(pid > 1 && pids.insert(pid));
    }
    assert!(matches!(exits.try_recv(), Err(mpsc::TryRecvError::Empty)));
    let (tx, rx) = mpsc::channel();
    let start = Instant::now();
    let mut stop_us = 0;
    let active = state.take_sessions();
    assert_eq!(active.len(), count);
    let items = active
        .into_iter()
        .map(|session| Measured {
            value: Some(session),
            durations: tx.clone(),
        })
        .collect();
    stop_and_release(
        lanes,
        items,
        |item| item.value.as_ref().unwrap().kill(),
        |all| {
            state.stop_remaining_groups(all.iter().map(|item| item.value.as_ref().unwrap()));
            stop_us = start.elapsed().as_micros();
        },
    );
    let release_us = start.elapsed().as_micros() - stop_us;
    let drops: Vec<_> = rx.try_iter().collect();
    assert_eq!(drops.len(), count);
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut finished = HashSet::new();
    for _ in 0..count {
        assert!(finished.insert(
            exits
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap()
        ));
    }
    assert!(state.tracked_groups.lock().unwrap().is_empty());
    println!(
        "[conpty] {}",
        serde_json::json!({
            "shells": count, "lanes": lanes, "stopUs": stop_us,
            "releaseUs": release_us, "dropUs": drops, "exits": finished.len(),
            "totalUs": start.elapsed().as_micros(),
        })
    );
}
