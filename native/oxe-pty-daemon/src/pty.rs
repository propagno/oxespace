//! PTY session lifecycle backed by `portable-pty`, `NativeScreen`, `PtyRingBuffer`,
//! `PtyModeTracker`, `Da1Filter`, and `ProcessTreeGuard`.

use crate::batcher::PtyOutputCoalescer;
use crate::da1::{Da1Filter, DA1_REPLY};
use crate::job::ProcessTreeGuard;
use crate::metrics::TrackedGroup;
use crate::mode_tracker::PtyModeTracker;
use crate::protocol::{
    PtyDaemonAttachResult, PtyDaemonEvent, PtyDaemonReadScreenResult, PtyDaemonSessionInfo,
    PtyDaemonSnapshotResult,
};
use crate::ring_buffer::{PtyRingBuffer, DEFAULT_RING_CAPACITY_BYTES};
use crate::screen::NativeScreen;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::Notify;

pub struct PtySessionState {
    pub session_id: String,
    pub pid: u32,
    pub cols: u16,
    pub rows: u16,
    pub cwd: String,
    pub started_at: u64,
    pub alive: bool,
    pub process_name: String,
    pub ring: PtyRingBuffer,
    pub modes: PtyModeTracker,
    pub da1: Da1Filter,
    pub screen: NativeScreen,
    pub coalescer: PtyOutputCoalescer,
    pub subscribers: HashMap<u64, UnboundedSender<String>>,
}

impl PtySessionState {
    fn broadcast_data(&mut self, data: String) {
        if data.is_empty() || self.subscribers.is_empty() {
            return;
        }
        let evt = PtyDaemonEvent::Data {
            session_id: self.session_id.clone(),
            data,
        };
        let serialized = format!("{}\n", serde_json::to_string(&evt).unwrap());
        let mut dead = Vec::new();
        for (&cid, tx) in &self.subscribers {
            if tx.send(serialized.clone()).is_err() {
                dead.push(cid);
            }
        }
        for cid in &dead {
            self.subscribers.remove(cid);
        }
    }

    fn flush_coalescer(&mut self) {
        if let Some(payload) = self.coalescer.flush() {
            self.broadcast_data(payload);
        }
    }
}

pub struct ManagedPtySession {
    pub state: Arc<Mutex<PtySessionState>>,
    pub writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    pub guard: Option<Arc<ProcessTreeGuard>>,
    flush_notify: Arc<Notify>,
}

impl ManagedPtySession {
    pub fn info(&self) -> PtyDaemonSessionInfo {
        let s = self.state.lock().unwrap();
        PtyDaemonSessionInfo {
            session_id: s.session_id.clone(),
            pid: s.pid,
            cols: s.cols,
            rows: s.rows,
            cwd: s.cwd.clone(),
            started_at: s.started_at,
            alive: s.alive,
            process: Some(s.process_name.clone()),
        }
    }

    pub fn attach(
        &self,
        client_id: u64,
        tx: UnboundedSender<String>,
    ) -> PtyDaemonAttachResult {
        let mut s = self.state.lock().unwrap();
        s.flush_coalescer();
        s.subscribers.insert(client_id, tx);
        let session = PtyDaemonSessionInfo {
            session_id: s.session_id.clone(),
            pid: s.pid,
            cols: s.cols,
            rows: s.rows,
            cwd: s.cwd.clone(),
            started_at: s.started_at,
            alive: s.alive,
            process: Some(s.process_name.clone()),
        };
        let snapshot = s.screen.snapshot();
        let prologue = s.modes.prologue();
        let ring_tail = s.ring.snapshot();
        PtyDaemonAttachResult {
            session,
            snapshot,
            prologue,
            ring_tail,
        }
    }

    pub fn detach(&self, client_id: u64) {
        let mut s = self.state.lock().unwrap();
        s.subscribers.remove(&client_id);
    }

    pub fn write(&self, data: &str) -> Result<(), String> {
        let mut writer = self.writer.lock().unwrap();
        writer
            .write_all(data.as_bytes())
            .map_err(|e| format!("PTY write failed: {e}"))?;
        let _ = writer.flush();
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let cols = cols.clamp(1, 1000);
        let rows = rows.clamp(1, 1000);
        {
            let mut s = self.state.lock().unwrap();
            s.flush_coalescer();
        }
        {
            let master = self.master.lock().unwrap();
            master
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| format!("PTY resize failed: {e}"))?;
        }
        let mut s = self.state.lock().unwrap();
        s.cols = cols;
        s.rows = rows;
        s.screen.resize(cols, rows);
        Ok(())
    }

    pub fn read_screen(&self) -> PtyDaemonReadScreenResult {
        let s = self.state.lock().unwrap();
        s.screen.read_screen()
    }

    pub fn read_snapshot(&self) -> PtyDaemonSnapshotResult {
        let s = self.state.lock().unwrap();
        s.screen.read_snapshot()
    }

    pub fn read_snapshot_capped(
        &self,
        max_bytes: Option<usize>,
        max_scrollback_lines: Option<usize>,
        cols: Option<u16>,
        rows: Option<u16>,
    ) -> PtyDaemonSnapshotResult {
        let s = self.state.lock().unwrap();
        let target_cols = cols.unwrap_or(s.cols);
        let target_rows = rows.unwrap_or(s.rows);

        let compute = |screen: &NativeScreen| -> PtyDaemonSnapshotResult {
            if let Some(cap_bytes) = max_bytes {
                let start_cap = max_scrollback_lines.unwrap_or(crate::screen::SCROLLBACK_STEPS[0]);
                for &step in &crate::screen::SCROLLBACK_STEPS {
                    let lines = step.min(start_cap);
                    let snap = screen.read_snapshot_capped(lines);
                    if snap.ansi.len() + snap.plain.len() <= cap_bytes {
                        return snap;
                    }
                }
                return screen.read_snapshot_capped(0);
            }
            let lines = max_scrollback_lines.unwrap_or(crate::screen::SCROLLBACK_STEPS[0]);
            screen.read_snapshot_capped(lines)
        };

        if target_cols != s.cols || target_rows != s.rows {
            let mut ephemeral = NativeScreen::new(target_cols, target_rows);
            ephemeral.process(&s.ring.snapshot());
            compute(&ephemeral)
        } else {
            compute(&s.screen)
        }
    }

    pub fn kill(&self) {
        if let Some(guard) = &self.guard {
            guard.terminate();
        }
        {
            let mut s = self.state.lock().unwrap();
            s.flush_coalescer();
            s.alive = false;
        }
        self.flush_notify.notify_one();
    }
}

pub struct SpawnParams {
    pub session_id: String,
    pub file: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub env: Option<HashMap<String, String>>,
}

pub fn spawn_pty_session(
    params: SpawnParams,
    sessions: Arc<Mutex<HashMap<String, Arc<ManagedPtySession>>>>,
    tracked_groups: Arc<Mutex<HashMap<String, TrackedGroup>>>,
    on_session_exit: Arc<dyn Fn() + Send + Sync>,
) -> Result<Arc<ManagedPtySession>, String> {
    let cols = params.cols.clamp(1, 1000);
    let rows = params.rows.clamp(1, 1000);

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("openpty failed: {e}"))?;

    let mut cmd = CommandBuilder::new(&params.file);
    for arg in &params.args {
        cmd.arg(arg);
    }
    if !params.cwd.is_empty() {
        cmd.cwd(&params.cwd);
    }
    if let Some(env_map) = &params.env {
        cmd.env_clear();
        for (k, v) in env_map {
            cmd.env(k, v);
        }
    }
    if params
        .env
        .as_ref()
        .map(|e| !e.contains_key("TERM"))
        .unwrap_or(true)
    {
        cmd.env("TERM", "xterm-256color");
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("spawn_command({}) failed: {e}", params.file))?;
    drop(pair.slave);

    let pid = child.process_id().unwrap_or(0);
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("try_clone_reader failed: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("take_writer failed: {e}"))?;

    let guard = if pid > 1 {
        ProcessTreeGuard::attach(pid).ok().map(Arc::new)
    } else {
        None
    };

    if let Some(shared_guard) = &guard {
        let group_id = format!("terminal:{}", params.session_id);
        let mut groups = tracked_groups.lock().unwrap();
        groups.insert(
            group_id.clone(),
            TrackedGroup {
                group_id,
                kind: "terminal".to_string(),
                label: params.file.clone(),
                guard: Arc::clone(shared_guard),
            },
        );
    }

    let started_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let state = Arc::new(Mutex::new(PtySessionState {
        session_id: params.session_id.clone(),
        pid,
        cols,
        rows,
        cwd: params.cwd.clone(),
        started_at,
        alive: true,
        process_name: params.file.clone(),
        ring: PtyRingBuffer::new(DEFAULT_RING_CAPACITY_BYTES),
        modes: PtyModeTracker::new(),
        da1: Da1Filter::new(),
        screen: NativeScreen::new(cols, rows),
        coalescer: PtyOutputCoalescer::with_defaults(),
        subscribers: HashMap::new(),
    }));

    let writer_arc: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(writer));
    let master_arc: Arc<Mutex<Box<dyn MasterPty + Send>>> = Arc::new(Mutex::new(pair.master));
    let flush_notify = Arc::new(Notify::new());

    let managed = Arc::new(ManagedPtySession {
        state: Arc::clone(&state),
        writer: Arc::clone(&writer_arc),
        master: Arc::clone(&master_arc),
        guard,
        flush_notify: Arc::clone(&flush_notify),
    });

    // Coalescer deadline timer: guarantees buffered full-read chunks flush within the
    // 4ms-8ms coalescing window even if the child goes idle on an exact 8 KiB boundary.
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        let state_timer = Arc::clone(&state);
        let notify_timer = Arc::clone(&flush_notify);
        handle.spawn(async move {
            loop {
                notify_timer.notified().await;
                loop {
                    let (alive, deadline) = {
                        let mut st = state_timer.lock().unwrap();
                        if let Some(payload) = st.coalescer.flush_if_due(Instant::now()) {
                            st.broadcast_data(payload);
                        }
                        (st.alive, st.coalescer.next_flush_deadline())
                    };
                    if !alive {
                        return;
                    }
                    match deadline {
                        Some(dl) => {
                            tokio::time::sleep_until(tokio::time::Instant::from_std(dl)).await;
                        }
                        None => break,
                    }
                }
            }
        });
    }

    // Reader thread: feeds ring buffer + VT screen immediately so readScreen/readSnapshot
    // are always up-to-date, and coalesces subscriber broadcasts via PtyOutputCoalescer
    // (4ms adaptive window / 64 KiB immediate burst cap, 0ms latency on idle small reads).
    {
        let state_reader = Arc::clone(&state);
        let writer_reader = Arc::clone(&writer_arc);
        let notify_reader = Arc::clone(&flush_notify);
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buf = [0u8; 8192];
            let mut pending_utf8: Vec<u8> = Vec::new();

            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        {
                            let mut st = state_reader.lock().unwrap();
                            st.flush_coalescer();
                        }
                        notify_reader.notify_one();
                        break;
                    }
                    Ok(n) => {
                        pending_utf8.extend_from_slice(&buf[..n]);
                        let chunk = match std::str::from_utf8(&pending_utf8) {
                            Ok(valid) => {
                                let s = valid.to_string();
                                pending_utf8.clear();
                                s
                            }
                            Err(err) => {
                                let valid_up_to = err.valid_up_to();
                                let mut s = String::from_utf8_lossy(&pending_utf8[..valid_up_to])
                                    .into_owned();
                                if let Some(err_len) = err.error_len() {
                                    s.push('\u{FFFD}');
                                    pending_utf8.drain(..valid_up_to + err_len);
                                } else {
                                    pending_utf8.drain(..valid_up_to);
                                }
                                s
                            }
                        };
                        if chunk.is_empty() {
                            continue;
                        }
                        let now = Instant::now();
                        let (to_answer, arm_timer) = {
                            let mut st = state_reader.lock().unwrap();
                            let answer_da1 = st.subscribers.is_empty();
                            let (filtered, answered) = st.da1.filter(&chunk, answer_da1);
                            let mut should_arm_timer = false;
                            if !filtered.is_empty() {
                                st.modes.consume(&filtered);
                                st.ring.push(&filtered);
                                st.screen.process(&filtered);

                                if st.subscribers.is_empty() {
                                    st.coalescer.clear();
                                } else {
                                    let was_empty = st.coalescer.is_empty();
                                    if let Some(payload) = st.coalescer.push_at(&filtered, now) {
                                        st.broadcast_data(payload);
                                    } else if n < buf.len() {
                                        // Blocking read drained the OS pipe buffer: flush
                                        // immediately so interactive keystrokes and burst tails
                                        // have 0ms added latency and never stall behind read().
                                        st.flush_coalescer();
                                    } else if was_empty {
                                        should_arm_timer = true;
                                    }
                                }
                            }
                            (answered, should_arm_timer)
                        };
                        if arm_timer {
                            notify_reader.notify_one();
                        }
                        if to_answer > 0 {
                            if let Ok(mut w) = writer_reader.lock() {
                                for _ in 0..to_answer {
                                    let _ = w.write_all(DA1_REPLY.as_bytes());
                                }
                                let _ = w.flush();
                            }
                        }
                    }
                }
            }
        });
    }

    // Waiter thread: detects child process exit, notifies subscribers, cleans up session.
    {
        let state_wait = Arc::clone(&state);
        let sessions_wait = Arc::clone(&sessions);
        let groups_wait = Arc::clone(&tracked_groups);
        let notify_wait = Arc::clone(&flush_notify);
        let session_id = params.session_id.clone();
        std::thread::spawn(move || {
            let exit_code = match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(_) => 1,
            };

            let exit_event = PtyDaemonEvent::Exit {
                session_id: session_id.clone(),
                exit_code,
                signal: None,
            };
            let line = format!("{}\n", serde_json::to_string(&exit_event).unwrap());

            {
                let mut st = state_wait.lock().unwrap();
                let tail = st.da1.release();
                if !tail.is_empty() {
                    st.modes.consume(&tail);
                    st.ring.push(&tail);
                    st.screen.process(&tail);
                    if !st.subscribers.is_empty() {
                        if let Some(payload) = st.coalescer.push_at(&tail, Instant::now()) {
                            st.broadcast_data(payload);
                        }
                    }
                }
                st.flush_coalescer();
                st.alive = false;
                for tx in st.subscribers.values() {
                    let _ = tx.send(line.clone());
                }
                st.subscribers.clear();
            }
            notify_wait.notify_one();

            {
                let mut map = sessions_wait.lock().unwrap();
                map.remove(&session_id);
            }
            {
                let mut groups = groups_wait.lock().unwrap();
                groups.remove(&format!("terminal:{session_id}"));
            }
            on_session_exit();
        });
    }

    Ok(managed)
}
