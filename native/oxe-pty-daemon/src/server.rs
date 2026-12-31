//! Local-only NDJSON RPC server (Windows Named Pipe / POSIX Unix Domain Socket).

use crate::git_fast::{
    diff_text_unified, git_merge_base, hash_files, list_git_tree, read_git_branch, read_git_log,
    read_git_refs, read_git_status, show_git_blob, show_git_commit, worktree_diff_summary,
};
use crate::job::ProcessTreeGuard;
use crate::metrics::{ResourceCollector, TrackedGroup};
use crate::outbound::{self, Outbound, Traffic};
use crate::protocol::{
    assert_local_daemon_endpoint, tokens_equal, PtyDaemonRequest, PtyDaemonResponse,
    PTY_DAEMON_MAX_FRAME_BYTES, PTY_DAEMON_PROTOCOL_VERSION,
};
use crate::pty::{spawn_pty_session, ManagedPtySession, SpawnParams, Subscriptions};
use crate::sessions::{
    aggregate_usage, discover_native_sessions, index_workspace_symbols, list_workspace_files,
    parse_markdown_outline, search_transcripts_until, search_workspace_files,
};
use oxed_index::{bm25_search, fuzzy_rank};
use oxed_mcp::{parse_mcp_frames, validate_mcp_tool_call};
use oxed_patch::{apply_patch_to_workspace_file, apply_unified_patch_text};
use oxed_query::{
    analyze_explain_plan, analyze_sql, execute_pg_query, export_rows, extract_ddl_schema,
    format_sql, inject_safe_limit,
};
use oxed_remote::scrub_remote_text;
use oxed_runtime::{
    classify_agent_screen, compute_latency_stats, evaluate_cron, list_docker_containers,
    parse_env_file, parse_sse_batch, snapshot_workspace_tree,
};
use oxed_security::{
    audit_http_command, classify_shell_risk, evaluate_shell_policy, parse_shell_command,
    redact_secrets, scan_workspace_secrets, validate_workspace_path,
};
use oxed_workflow::plan_execution_waves;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, BufReader};
use tokio::sync::{Notify, Semaphore};

mod frame;
mod idle;
mod jobs;
mod parallel;
mod registry;
mod shutdown;

const AUTH_TIMEOUT_MS: u64 = 5_000;

pub struct ServerConfig {
    pub endpoint: String,
    pub token: String,
    pub idle_shutdown_ms: u64,
}

struct DaemonState {
    // A concurrent client cannot publish a shell or job after the final drain.
    closing: std::sync::RwLock<bool>,
    token: String,
    sessions: Arc<Mutex<HashMap<String, Arc<ManagedPtySession>>>>,
    tracked_groups: Arc<Mutex<HashMap<String, TrackedGroup>>>,
    collector: Mutex<ResourceCollector>,
    script_hints: Option<Mutex<crate::metrics::agent_roles::ScriptHints>>,
    diff_slot: Arc<Semaphore>,
    reads: jobs::Jobs,
    interactive: jobs::Jobs,
    samples: jobs::Jobs,
    next_client_id: AtomicU64,
    active_clients: AtomicUsize,
    shutdown_notify: Arc<Notify>,
    idle_activity_notify: Arc<Notify>,
    idle_shutdown_ms: u64,
}

impl DaemonState {
    fn signal_shutdown(&self) {
        // There is one accept loop. Keep the permit if an immediately ready
        // connection won select! before the shutdown future was first polled.
        self.shutdown_notify.notify_one();
    }

    fn new(config: &ServerConfig) -> Self {
        let (reads, interactive) = jobs::Jobs::read_queues();
        Self {
            closing: std::sync::RwLock::new(false),
            token: config.token.clone(),
            sessions: Arc::new(Mutex::new(HashMap::new())),
            tracked_groups: Arc::new(Mutex::new(HashMap::new())),
            collector: Mutex::new(ResourceCollector::new()),
            script_hints: crate::metrics::agent_roles::enabled().then(Mutex::default),
            diff_slot: Arc::new(Semaphore::new(1)),
            reads,
            interactive,
            samples: jobs::Jobs::new(1, 3),
            next_client_id: AtomicU64::new(1),
            active_clients: AtomicUsize::new(0),
            shutdown_notify: Arc::new(Notify::new()),
            idle_activity_notify: Arc::new(Notify::new()),
            idle_shutdown_ms: config.idle_shutdown_ms,
        }
    }

    fn terminate_all(&self) -> usize {
        self.stop_sessions(None)
    }

    fn stop_sessions(&self, trace: Option<&mut shutdown::Timing>) -> usize {
        let active = self.take_sessions();
        let count = active.len();
        let before_release = |sessions: &[Arc<ManagedPtySession>]| {
            self.stop_remaining_groups(sessions.iter());
            if let Some(trace) = trace {
                trace.before_release();
            }
        };
        #[cfg(windows)]
        shutdown::stop_and_release(
            shutdown::release_lanes(count),
            active,
            |session| session.kill(),
            before_release,
        );
        #[cfg(not(windows))]
        {
            for session in &active {
                session.kill();
            }
            before_release(&active);
        }
        count
    }

    fn take_sessions(&self) -> Vec<Arc<ManagedPtySession>> {
        *self.closing.write().unwrap_or_else(|e| e.into_inner()) = true;
        self.sessions
            .lock()
            .unwrap()
            .drain()
            .map(|(_, s)| s)
            .collect()
    }

    fn stop_remaining_groups<'a>(&self, active: impl Iterator<Item = &'a Arc<ManagedPtySession>>) {
        let groups: Vec<TrackedGroup> = {
            let mut map = self.tracked_groups.lock().unwrap();
            map.drain().map(|(_, g)| g).collect()
        };
        // A terminal and its tracked group share one guard. In particular,
        // never walk a PID tree twice after the original shell has exited.
        let stopped = active
            .filter_map(|session| session.guard.as_ref().map(Arc::as_ptr))
            .collect::<std::collections::HashSet<_>>();
        for group in groups {
            if !stopped.contains(&Arc::as_ptr(&group.guard)) {
                group.guard.terminate();
            }
        }
    }

    fn has_active_sessions(&self) -> bool {
        let map = self.sessions.lock().unwrap();
        !map.is_empty()
    }

    fn has_active_clients(&self) -> bool {
        self.active_clients.load(Ordering::SeqCst) > 0
    }
}

struct ActiveClientGuard {
    state: Arc<DaemonState>,
}

impl ActiveClientGuard {
    fn acquire(state: Arc<DaemonState>) -> Self {
        state.active_clients.fetch_add(1, Ordering::SeqCst);
        state.idle_activity_notify.notify_one();
        Self { state }
    }
}

impl Drop for ActiveClientGuard {
    fn drop(&mut self) {
        self.state.active_clients.fetch_sub(1, Ordering::SeqCst);
        self.state.idle_activity_notify.notify_one();
    }
}

pub async fn run_server(config: ServerConfig) -> Result<(), String> {
    assert_local_daemon_endpoint(&config.endpoint, cfg!(windows))?;
    if config.token.len() < 32 {
        return Err("PTY daemon requires a 32-byte auth token".into());
    }

    let state = Arc::new(DaemonState::new(&config));

    #[cfg(windows)]
    {
        run_windows_named_pipe(&config.endpoint, state).await
    }

    #[cfg(not(windows))]
    {
        run_unix_socket(&config.endpoint, state).await
    }
}

#[cfg(windows)]
async fn run_windows_named_pipe(endpoint: &str, state: Arc<DaemonState>) -> Result<(), String> {
    use tokio::net::windows::named_pipe::ServerOptions;

    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(endpoint)
        .map_err(|e| format!("Failed to create named pipe {endpoint}: {e}"))?;

    let shutdown = idle::wait_for_shutdown(&state);
    tokio::pin!(shutdown);
    loop {
        tokio::select! {
            _ = &mut shutdown => {
                state.terminate_all();
                return Ok(());
            }
            res = server.connect() => {
                res.map_err(|e| format!("Named pipe connect error: {e}"))?;
                let connected = server;
                // Immediately create the next pipe instance so concurrent clients never block.
                server = ServerOptions::new()
                    .create(endpoint)
                    .map_err(|e| format!("Failed to recreate named pipe {endpoint}: {e}"))?;
                tokio::spawn(handle_connection(connected, Arc::clone(&state)));
            }
        }
    }
}

#[cfg(not(windows))]
async fn run_unix_socket(endpoint: &str, state: Arc<DaemonState>) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use tokio::net::UnixListener;

    if let Some(parent) = std::path::Path::new(endpoint).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::remove_file(endpoint);
    let listener = UnixListener::bind(endpoint)
        .map_err(|e| format!("Failed to bind unix socket {endpoint}: {e}"))?;
    let _ = std::fs::set_permissions(endpoint, std::fs::Permissions::from_mode(0o600));

    let shutdown = idle::wait_for_shutdown(&state);
    tokio::pin!(shutdown);
    loop {
        tokio::select! {
                _ = &mut shutdown => {
                    state.terminate_all();
                    if let Some(parent) = std::path::Path::new(endpoint).parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::remove_file(endpoint);
                    return Ok(());
                }
                res = listener.accept() => {
                    match res {
                        Ok((stream, _)) => {
                            tokio::spawn(handle_connection(stream, Arc::clone(&state)));
                        }
                        Err(e) => return Err(format!("Unix socket accept error: {e}")),
                    }
                }
            }
    }
}

// Registrar no aceite, antes que o laço volte a consultar o prazo de ociosidade.
fn handle_connection<S>(stream: S, state: Arc<DaemonState>) -> impl std::future::Future<Output = ()>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    serve_client(stream, ActiveClientGuard::acquire(state))
}

async fn serve_client<S>(stream: S, guard: ActiveClientGuard)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let state = &guard.state;
    let client_id = state.next_client_id.fetch_add(1, Ordering::Relaxed);
    let (reader_half, writer_half) = tokio::io::split(stream);
    let (tx, rx) = outbound::channel();
    let mut writer_task = tokio::spawn(rx.run(writer_half));

    let mut reader = BufReader::new(reader_half);
    let mut authenticated = false;
    let mut attached_sessions = Subscriptions::new(client_id);
    let mut raw_buf: Vec<u8> = Vec::new();
    let auth_timeout = tokio::time::sleep(Duration::from_millis(AUTH_TIMEOUT_MS));
    tokio::pin!(auth_timeout);

    loop {
        let read_res = tokio::select! {
            biased;
            // A falha de escrita fecha o receptor mesmo com a entrada ainda aberta.
            _ = tx.closed() => break,
            _ = &mut auth_timeout, if !authenticated => break,
            result = async {
                tx.ready().await;
                frame::read(&mut reader, &mut raw_buf, PTY_DAEMON_MAX_FRAME_BYTES).await
            } => result,
        };

        match read_res {
            // EOF ou quadro excessivo preservam as respostas anteriores.
            Ok(false) => break,
            Err(_) => {
                writer_task.abort();
                break;
            }
            Ok(true) if tx.is_closed() => break,
            Ok(true) => {}
        }
        let decoded = String::from_utf8_lossy(&raw_buf);
        let line = decoded.trim();
        if line.is_empty() {
            continue;
        }

        let req: PtyDaemonRequest = match serde_json::from_str(line) {
            Ok(r) => r,
            Err(_) => {
                if !authenticated {
                    send_response(&tx, PtyDaemonResponse::err(0, "invalid_json"));
                    break;
                }
                if let Ok(raw_req) = serde_json::from_str::<serde_json::Value>(line) {
                    let id = raw_req.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                    if let Some(req_type) = raw_req.get("type").and_then(|v| v.as_str()) {
                        if req_type == "chatBatch" {
                            if line.len() > 2 * 1024 * 1024 + 256 {
                                send_response(&tx, PtyDaemonResponse::err(id, "chat_batch_limit"));
                                continue;
                            }
                            // Never block a terminal write behind a large conversation batch.
                            static LIMIT: tokio::sync::Semaphore =
                                tokio::sync::Semaphore::const_new(2);
                            let Ok(permit) = LIMIT.try_acquire() else {
                                send_response(&tx, PtyDaemonResponse::err(id, "chat_busy"));
                                continue;
                            };
                            let reply = tx.clone();
                            tokio::task::spawn_blocking(move || {
                                let _permit = permit;
                                let response = match crate::chat_batch::run(raw_req) {
                                    Ok(value) => PtyDaemonResponse::ok(id, value),
                                    Err(reason) => PtyDaemonResponse::err(id, reason),
                                };
                                send_response(&reply, response);
                            });
                            continue;
                        }
                        if req_type == "readSnapshotCapped" {
                            handle_read_snapshot_capped(id, &raw_req, &tx, state);
                            continue;
                        }
                        if let Some(result) =
                            crate::rpc_wave2::try_dispatch_wave2(req_type, &raw_req)
                        {
                            send_response(&tx, PtyDaemonResponse::ok(id, result));
                            continue;
                        }
                        if let Some(result) =
                            crate::rpc_wave3::try_dispatch_wave3(req_type, &raw_req)
                        {
                            send_response(&tx, PtyDaemonResponse::ok(id, result));
                            continue;
                        }
                        if let Some(result) =
                            crate::rpc_wave4::try_dispatch_wave4(req_type, &raw_req)
                        {
                            send_response(&tx, PtyDaemonResponse::ok(id, result));
                            continue;
                        }
                        if let Some(result) =
                            crate::rpc_remote::try_dispatch_remote(req_type, &raw_req)
                        {
                            send_response(&tx, PtyDaemonResponse::ok(id, result));
                            continue;
                        }
                    }
                    send_response(&tx, PtyDaemonResponse::err(id, "invalid_json"));
                } else {
                    send_response(&tx, PtyDaemonResponse::err(0, "invalid_json"));
                }
                continue;
            }
        };

        let id = req.id();
        if !authenticated {
            if !req.is_hello() {
                send_response(&tx, PtyDaemonResponse::err(id, "unauthorized"));
                break;
            }
            if let PtyDaemonRequest::Hello {
                token,
                protocol_version,
                ..
            } = req
            {
                if protocol_version != PTY_DAEMON_PROTOCOL_VERSION {
                    send_response(
                        &tx,
                        PtyDaemonResponse::err(
                            id,
                            format!("unsupported_protocol_version:{protocol_version}"),
                        ),
                    );
                    break;
                }
                if !tokens_equal(&state.token, &token) {
                    send_response(&tx, PtyDaemonResponse::err(id, "unauthorized"));
                    break;
                }
                authenticated = true;
                send_response(&tx, hello_response(id));
            }
            continue;
        }

        let should_shutdown = handle_authenticated_request(req, &tx, state, &mut attached_sessions);
        if should_shutdown {
            // The reply is queued only after the final local PTY release. A
            // fixed sleep here could stop the runtime before the writer ran.
            // Disconnect subscriptions, finish FIFO writes even on half-close,
            // then give the normal client time to detach after reading the ACK.
            // Bound both waits together for stalled peers or pending job senders.
            attached_sessions.disconnect();
            drop(tx);
            let drained = tokio::time::timeout(Duration::from_millis(250), async {
                let _ = (&mut writer_task).await;
                let _ = tokio::io::AsyncBufReadExt::fill_buf(&mut reader).await;
            })
            .await;
            if drained.is_err() {
                writer_task.abort();
            }
            state.signal_shutdown();
            return;
        }
    }

    drop(raw_buf);
    attached_sessions.disconnect();
    drop(tx);
    // A half-closed peer may also stop reading. Bound the entire drain,
    // including the case where a blocking job still owns a sender.
    if tokio::time::timeout(Duration::from_secs(5), &mut writer_task)
        .await
        .is_err()
    {
        writer_task.abort();
        let _ = writer_task.await;
    }
}

fn hello_response(id: u64) -> PtyDaemonResponse {
    PtyDaemonResponse::ok(
        id,
        serde_json::json!({
            "protocolVersion": PTY_DAEMON_PROTOCOL_VERSION,
            "pid": std::process::id(),
            "backend": "rust",
            "checkedWorktreeDiff": true
        }),
    )
}

fn send_response(tx: &Outbound, resp: PtyDaemonResponse<impl serde::Serialize>) {
    if let Ok(mut json) = serde_json::to_vec(&resp) {
        // Se o vetor estiver cheio, o LF sozinho não deve dobrar a reserva.
        let len = json.len();
        json.reserve_exact(1);
        json.push(b'\n');
        // Evita reter a reserva inicial do serializador em respostas curtas.
        if json.capacity() > 2 * len {
            json.shrink_to_fit();
        }
        let _ = tx.send(json, Traffic::Control);
    }
}

fn handle_read_snapshot_capped(
    id: u64,
    req: &serde_json::Value,
    tx: &Outbound,
    state: &Arc<DaemonState>,
) {
    let Some(session_id) = req.get("sessionId").and_then(|v| v.as_str()) else {
        send_response(tx, PtyDaemonResponse::err(id, "Missing sessionId"));
        return;
    };
    let max_bytes = req
        .get("maxBytes")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize);
    let max_scrollback_lines = req
        .get("maxScrollbackLines")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize);
    let cols = req
        .get("cols")
        .and_then(|v| v.as_u64())
        .and_then(|v| u16::try_from(v).ok());
    let rows = req
        .get("rows")
        .and_then(|v| v.as_u64())
        .and_then(|v| u16::try_from(v).ok());

    let session = {
        let sessions = state.sessions.lock().unwrap();
        sessions.get(session_id).cloned()
    };
    match session {
        Some(s) => send_response(
            tx,
            PtyDaemonResponse::ok(
                id,
                s.read_snapshot_capped(max_bytes, max_scrollback_lines, cols, rows),
            ),
        ),
        None => send_response(
            tx,
            PtyDaemonResponse::err(id, format!("Unknown session: {session_id}")),
        ),
    }
}

fn handle_authenticated_request(
    req: PtyDaemonRequest,
    tx: &Outbound,
    state: &Arc<DaemonState>,
    attached_sessions: &mut Subscriptions,
) -> bool {
    let id = req.id();
    let _admission = if matches!(
        req,
        PtyDaemonRequest::SpawnSession { .. } | PtyDaemonRequest::TrackProcess { .. }
    ) {
        let guard = state.closing.read().unwrap_or_else(|e| e.into_inner());
        if *guard {
            send_response(tx, PtyDaemonResponse::err(id, "daemon_shutting_down"));
            return false;
        }
        Some(guard)
    } else {
        None
    };
    match req {
        PtyDaemonRequest::Hello { .. } => send_response(tx, hello_response(id)),
        PtyDaemonRequest::ListSessions { .. } => {
            let list = state.session_infos();
            send_response(tx, PtyDaemonResponse::ok(id, list));
        }
        PtyDaemonRequest::SpawnSession {
            session_id,
            file,
            args,
            cwd,
            cols,
            rows,
            env,
            ..
        } => {
            if let Some(info) = state.existing_info(&session_id) {
                send_response(tx, PtyDaemonResponse::ok(id, info));
                return false;
            }
            let idle_notify = Arc::clone(&state.idle_activity_notify);
            let on_exit = Arc::new(move || {
                idle_notify.notify_one();
            });
            match spawn_pty_session(
                SpawnParams {
                    session_id,
                    file,
                    args,
                    cwd,
                    cols,
                    rows,
                    env,
                },
                Arc::clone(&state.sessions),
                Arc::clone(&state.tracked_groups),
                on_exit,
            ) {
                Ok(managed) => {
                    let info = managed.state.lock().unwrap().info();
                    state.idle_activity_notify.notify_one();
                    send_response(tx, PtyDaemonResponse::ok(id, info));
                }
                Err(err) => send_response(tx, PtyDaemonResponse::err(id, err)),
            }
        }
        PtyDaemonRequest::AttachSession { session_id, .. } => {
            let session = {
                let sessions = state.sessions.lock().unwrap();
                sessions.get(&session_id).cloned()
            };
            match session {
                Some(s) => {
                    attached_sessions.attach(session_id, &s.state, tx.clone(), |res| {
                        send_response(tx, PtyDaemonResponse::attached(id, res));
                    });
                }
                None => send_response(
                    tx,
                    PtyDaemonResponse::err(id, format!("Unknown session: {session_id}")),
                ),
            }
        }
        PtyDaemonRequest::DetachSession { session_id, .. } => {
            attached_sessions.detach(&session_id);
            send_response(
                tx,
                PtyDaemonResponse::ok(id, serde_json::json!({ "ok": true })),
            );
        }
        PtyDaemonRequest::Write {
            session_id, data, ..
        } => {
            let session = {
                let sessions = state.sessions.lock().unwrap();
                sessions.get(&session_id).cloned()
            };
            match session {
                Some(s) => match s.write(&data) {
                    Ok(()) => send_response(
                        tx,
                        PtyDaemonResponse::ok(id, serde_json::json!({ "ok": true })),
                    ),
                    Err(e) => send_response(tx, PtyDaemonResponse::err(id, e)),
                },
                None => send_response(
                    tx,
                    PtyDaemonResponse::err(id, format!("Unknown session: {session_id}")),
                ),
            }
        }
        PtyDaemonRequest::Resize {
            session_id,
            cols,
            rows,
            ..
        } => {
            let session = {
                let sessions = state.sessions.lock().unwrap();
                sessions.get(&session_id).cloned()
            };
            match session {
                Some(s) => match s.resize(cols, rows) {
                    Ok(()) => send_response(
                        tx,
                        PtyDaemonResponse::ok(id, serde_json::json!({ "ok": true })),
                    ),
                    Err(e) => send_response(tx, PtyDaemonResponse::err(id, e)),
                },
                None => send_response(
                    tx,
                    PtyDaemonResponse::err(id, format!("Unknown session: {session_id}")),
                ),
            }
        }
        PtyDaemonRequest::KillSession { session_id, .. } => {
            let session = {
                let mut sessions = state.sessions.lock().unwrap();
                sessions.remove(&session_id)
            };
            if let Some(s) = session {
                s.kill();
            }
            {
                let mut groups = state.tracked_groups.lock().unwrap();
                if let Some(group) = groups.remove(&format!("terminal:{session_id}")) {
                    group.guard.terminate();
                }
            }
            state.idle_activity_notify.notify_one();
            send_response(
                tx,
                PtyDaemonResponse::ok(id, serde_json::json!({ "ok": true })),
            );
        }
        PtyDaemonRequest::ReadScreen { session_id, .. } => {
            let session = {
                let sessions = state.sessions.lock().unwrap();
                sessions.get(&session_id).cloned()
            };
            match session {
                Some(s) => send_response(tx, PtyDaemonResponse::ok(id, s.read_screen())),
                None => send_response(
                    tx,
                    PtyDaemonResponse::err(id, format!("Unknown session: {session_id}")),
                ),
            }
        }
        PtyDaemonRequest::ReadSnapshot { session_id, .. } => {
            let session = {
                let sessions = state.sessions.lock().unwrap();
                sessions.get(&session_id).cloned()
            };
            match session {
                Some(s) => send_response(tx, PtyDaemonResponse::ok(id, s.read_snapshot())),
                None => send_response(
                    tx,
                    PtyDaemonResponse::err(id, format!("Unknown session: {session_id}")),
                ),
            }
        }
        PtyDaemonRequest::SampleOsProcesses { .. } => state.samples.submit(id, tx, {
            let state = Arc::clone(state);
            move || {
                let samples = {
                    let mut collector = state.collector.lock().unwrap();
                    let (available, total) = collector.available_ram();
                    state.reads.update_pressure(available, total);
                    collector.sample_os_processes()
                };
                PtyDaemonResponse::ok(id, samples)
            }
        }),
        PtyDaemonRequest::KillProcessTree { pid, .. } => match ProcessTreeGuard::attach(pid) {
            Ok(guard) => {
                guard.terminate();
                send_response(
                    tx,
                    PtyDaemonResponse::ok(id, serde_json::json!({ "terminated": true })),
                );
            }
            Err(err) => send_response(tx, PtyDaemonResponse::err(id, err)),
        },
        PtyDaemonRequest::GitBranch { cwd, home, .. } => state.interactive.submit_paths(
            id,
            tx,
            cwd.len() + home.as_ref().map_or(0, String::len),
            move || PtyDaemonResponse::ok(id, read_git_branch(&cwd, home.as_deref())),
        ),
        PtyDaemonRequest::HashFiles { root, paths, .. } => {
            state
                .reads
                .submit_parallel(id, tx, "native_read_busy", move || {
                    match hash_files(&root, &paths) {
                        Ok(entries) => PtyDaemonResponse::ok(id, entries),
                        Err(err) => PtyDaemonResponse::err(id, err),
                    }
                })
        }
        PtyDaemonRequest::GitShowBlob {
            root, rev, path, ..
        } => {
            state
                .interactive
                .submit_paths(id, tx, root.len() + rev.len() + path.len(), move || {
                    match show_git_blob(&root, &rev, &path) {
                        Ok(res) => PtyDaemonResponse::ok(id, res),
                        Err(err) => PtyDaemonResponse::err(id, err),
                    }
                })
        }
        PtyDaemonRequest::GitStatus { root, .. } => {
            state.interactive.submit_paths(id, tx, root.len(), move || {
                match read_git_status(&root) {
                    Ok(res) => PtyDaemonResponse::ok(id, res),
                    Err(err) => PtyDaemonResponse::err(id, err),
                }
            })
        }
        PtyDaemonRequest::DiscoverNativeSessions {
            claude_root,
            codex_root,
            ..
        } => state
            .reads
            .submit_parallel(id, tx, "native_read_busy", move || {
                let files = discover_native_sessions(claude_root.as_deref(), codex_root.as_deref());
                PtyDaemonResponse::ok(id, files)
            }),
        PtyDaemonRequest::SearchTranscripts {
            query,
            claude_root,
            codex_root,
            limit,
            ..
        } => {
            let connection = tx.clone();
            state
                .reads
                .submit_parallel(id, tx, "native_read_busy", move || {
                    let hits = search_transcripts_until(
                        &query,
                        claude_root.as_deref(),
                        codex_root.as_deref(),
                        limit.unwrap_or(50),
                        || connection.is_closed(),
                    );
                    PtyDaemonResponse::ok(id, hits)
                })
        }
        PtyDaemonRequest::ListFiles {
            root, max_files, ..
        } => state.reads.submit(id, tx, move || {
            let res = list_workspace_files(&root, max_files);
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::SearchFiles {
            root,
            query,
            case_sensitive,
            is_regex,
            include_ignored,
            globs,
            ..
        } => state.reads.submit(id, tx, move || {
            let res = search_workspace_files(
                &root,
                &query,
                case_sensitive,
                is_regex,
                include_ignored,
                &globs,
            );
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::ParseShell { line, .. } => {
            send_response(tx, PtyDaemonResponse::ok(id, parse_shell_command(&line)));
        }
        PtyDaemonRequest::ClassifyShellRisk { line, .. } => {
            send_response(tx, PtyDaemonResponse::ok(id, classify_shell_risk(&line)));
        }
        PtyDaemonRequest::RedactSecrets { text, .. } => {
            send_response(tx, PtyDaemonResponse::ok(id, redact_secrets(&text)));
        }
        PtyDaemonRequest::AnalyzeSql { sql, dialect, .. } => {
            send_response(
                tx,
                PtyDaemonResponse::ok(id, analyze_sql(&sql, dialect.as_deref())),
            );
        }
        PtyDaemonRequest::EvaluateCron {
            expression,
            from_ms,
            count,
            ..
        } => {
            send_response(
                tx,
                PtyDaemonResponse::ok(id, evaluate_cron(&expression, from_ms, count.unwrap_or(5))),
            );
        }
        PtyDaemonRequest::ListDockerContainers {
            all, socket_path, ..
        } => {
            let tx_clone = tx.clone();
            tokio::spawn(async move {
                let res = list_docker_containers(all, socket_path.as_deref()).await;
                send_response(&tx_clone, PtyDaemonResponse::ok(id, res));
            });
        }
        PtyDaemonRequest::ParseSseBatch { chunk, .. } => {
            send_response(tx, PtyDaemonResponse::ok(id, parse_sse_batch(&chunk)));
        }
        PtyDaemonRequest::ScrubRemoteText { text, roots, .. } => {
            send_response(
                tx,
                PtyDaemonResponse::ok(id, scrub_remote_text(&text, &roots)),
            );
        }
        PtyDaemonRequest::DiffText {
            old_text,
            new_text,
            context_lines,
            ..
        } => state.interactive.submit(id, tx, move || {
            PtyDaemonResponse::ok(
                id,
                diff_text_unified(&old_text, &new_text, context_lines.unwrap_or(3)),
            )
        }),
        PtyDaemonRequest::WorktreeDiffSummary { root, .. } => {
            let Ok(permit) = state.diff_slot.clone().try_acquire_owned() else {
                send_response(tx, PtyDaemonResponse::err(id, "worktree_diff_busy"));
                return false;
            };
            state
                .interactive
                .submit_parallel(id, tx, "worktree_diff_busy", move || {
                    let response = match worktree_diff_summary(&root) {
                        Ok(res) => PtyDaemonResponse::ok(id, res),
                        Err(err) => PtyDaemonResponse::err(id, err),
                    };
                    // A client may submit its next request as soon as it receives this reply.
                    drop(permit);
                    response
                });
        }
        PtyDaemonRequest::AggregateUsage {
            claude_root,
            codex_root,
            since_ms,
            ..
        } => state
            .reads
            .submit_parallel(id, tx, "native_read_busy", move || {
                let res = aggregate_usage(claude_root.as_deref(), codex_root.as_deref(), since_ms);
                PtyDaemonResponse::ok(id, res)
            }),
        PtyDaemonRequest::EvaluateShellPolicy {
            line,
            allow_rules,
            deny_rules,
            ..
        } => {
            let res = evaluate_shell_policy(&line, &allow_rules, &deny_rules);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::PgQuery {
            connection_url,
            sql,
            max_rows,
            timeout_ms,
            ..
        } => {
            let tx_clone = tx.clone();
            tokio::spawn(async move {
                let res = execute_pg_query(
                    &connection_url,
                    &sql,
                    max_rows.unwrap_or(500),
                    timeout_ms.unwrap_or(15_000),
                )
                .await;
                send_response(&tx_clone, PtyDaemonResponse::ok(id, res));
            });
        }
        PtyDaemonRequest::GitLog {
            root, rev, limit, ..
        } => state.reads.submit(id, tx, move || {
            let res = read_git_log(&root, rev.as_deref(), limit.unwrap_or(50));
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::GitRefs { root, .. } => state.reads.submit(id, tx, move || {
            let res = read_git_refs(&root);
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::FormatSql { sql, dialect, .. } => {
            let res = format_sql(&sql, dialect.as_deref());
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ExportRows {
            columns,
            rows,
            format,
            ..
        } => state.reads.submit(id, tx, move || {
            PtyDaemonResponse::ok(id, export_rows(&columns, &rows, &format))
        }),
        PtyDaemonRequest::ClassifyAgentScreen {
            lines, agent_hint, ..
        } => {
            let res = classify_agent_screen(&lines, agent_hint.as_deref());
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::AuditHttpCommand { line, .. } => {
            let res = audit_http_command(&line);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ExtractDdlSchema { sql, dialect, .. } => {
            let res = extract_ddl_schema(&sql, dialect.as_deref());
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::InjectSafeLimit {
            sql,
            max_rows,
            dialect,
            ..
        } => {
            let res = inject_safe_limit(&sql, max_rows, dialect.as_deref());
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::SnapshotWorkspaceTree {
            root, max_files, ..
        } => state.reads.submit(id, tx, move || {
            let res = snapshot_workspace_tree(&root, max_files);
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::ShowGitCommit { root, rev, .. } => {
            state.reads.submit(id, tx, move || {
                let res = show_git_commit(&root, &rev);
                PtyDaemonResponse::ok(id, res)
            })
        }
        PtyDaemonRequest::ScanWorkspaceSecrets {
            root, max_findings, ..
        } => state.reads.submit(id, tx, move || {
            let res = scan_workspace_secrets(&root, max_findings);
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::IndexWorkspaceSymbols {
            root, query, limit, ..
        } => state
            .reads
            .submit_parallel(id, tx, "native_read_busy", move || {
                let res = index_workspace_symbols(&root, query.as_deref(), limit);
                PtyDaemonResponse::ok(id, res)
            }),
        PtyDaemonRequest::ComputeLatencyStats { samples, .. } => {
            let res = compute_latency_stats(&samples);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::GitMergeBase {
            root, rev_a, rev_b, ..
        } => state.reads.submit(id, tx, move || {
            let res = git_merge_base(&root, &rev_a, &rev_b);
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::ListGitTree {
            root,
            rev,
            sub_path,
            ..
        } => state.reads.submit(id, tx, move || {
            let res = list_git_tree(&root, &rev, sub_path.as_deref());
            PtyDaemonResponse::ok(id, res)
        }),
        PtyDaemonRequest::AnalyzeExplainPlan { plan_json, .. } => {
            let res = analyze_explain_plan(&plan_json);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ParseEnvFile { content, .. } => {
            let res = parse_env_file(&content);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ParseMarkdownOutline { content, .. } => {
            let res = parse_markdown_outline(&content);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ValidateWorkspacePath {
            workspace_root,
            candidate,
            ..
        } => {
            let res = validate_workspace_path(&workspace_root, &candidate);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ParseMcpFrames { buffer, .. } => {
            let res = parse_mcp_frames(&buffer);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::ValidateMcpToolCall {
            tool_name,
            schema,
            arguments,
            ..
        } => {
            let res = validate_mcp_tool_call(&tool_name, &schema, &arguments);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::PreviewUnifiedPatch {
            original, patch, ..
        } => state.interactive.submit(id, tx, move || {
            PtyDaemonResponse::ok(id, apply_unified_patch_text(&original, &patch))
        }),
        PtyDaemonRequest::ApplyUnifiedPatch {
            workspace_root,
            relative_path,
            patch,
            expected_sha256,
            dry_run,
            ..
        } => {
            let tx_clone = tx.clone();
            tokio::task::spawn_blocking(move || {
                let res = apply_patch_to_workspace_file(
                    &workspace_root,
                    &relative_path,
                    &patch,
                    expected_sha256.as_deref(),
                    dry_run,
                );
                send_response(&tx_clone, PtyDaemonResponse::ok(id, res));
            });
        }
        PtyDaemonRequest::PlanWorkflowWaves { tasks, .. } => {
            let res = plan_execution_waves(&tasks);
            send_response(tx, PtyDaemonResponse::ok(id, res));
        }
        PtyDaemonRequest::FuzzyRank {
            query,
            candidates,
            limit,
            ..
        } => state.interactive.submit(id, tx, move || {
            PtyDaemonResponse::ok(id, fuzzy_rank(&query, &candidates, limit))
        }),
        PtyDaemonRequest::Bm25Search {
            query,
            documents,
            limit,
            ..
        } => state.reads.submit(id, tx, move || {
            PtyDaemonResponse::ok(id, bm25_search(&query, &documents, limit))
        }),
        PtyDaemonRequest::TrackProcess {
            group_id,
            kind,
            label,
            pid,
            ..
        } => match ProcessTreeGuard::attach(pid) {
            Ok(guard) => {
                let mut groups = state.tracked_groups.lock().unwrap();
                groups.insert(
                    group_id.clone(),
                    TrackedGroup {
                        group_id: group_id.clone(),
                        kind,
                        label,
                        guard: Arc::new(guard),
                    },
                );
                send_response(
                    tx,
                    PtyDaemonResponse::ok(
                        id,
                        serde_json::json!({ "groupId": group_id, "pid": pid }),
                    ),
                );
            }
            Err(err) => send_response(tx, PtyDaemonResponse::err(id, err)),
        },
        PtyDaemonRequest::KillGroup { group_id, .. } => {
            let removed = {
                let mut groups = state.tracked_groups.lock().unwrap();
                groups.remove(&group_id)
            };
            if let Some(group) = removed {
                group.guard.terminate();
                send_response(
                    tx,
                    PtyDaemonResponse::ok(id, serde_json::json!({ "terminated": true })),
                );
            } else {
                send_response(
                    tx,
                    PtyDaemonResponse::ok(id, serde_json::json!({ "terminated": false })),
                );
            }
        }
        PtyDaemonRequest::GetResourceUsage { root_pids, .. } => state.samples.submit(id, tx, {
            use std::time::Instant;
            let state = Arc::clone(state);
            let submitted = Instant::now();
            move || {
                let started = Instant::now();
                let groups = state.tracked_groups.lock().unwrap().clone();
                let mut retired = Vec::new();
                let collecting;
                let mut usage = {
                    let mut collector = state.collector.lock().unwrap();
                    let (available, total) = collector.available_ram();
                    state.reads.update_pressure(available, total);
                    collecting = Instant::now();
                    collector.collect_tracked(&groups, root_pids.as_deref(), &mut retired)
                };
                let collected = Instant::now();
                if !retired.is_empty() {
                    let mut current = state.tracked_groups.lock().unwrap();
                    for group in retired {
                        // The same group ID (even the same PID) may have been
                        // registered again while the OS inventory was collected.
                        if current
                            .get(&group.group_id)
                            .is_some_and(|g| Arc::ptr_eq(&g.guard, &group.guard))
                        {
                            current.remove(&group.group_id);
                        }
                    }
                }
                drop(groups);
                if root_pids.is_some() {
                    if let Some(hints) = &state.script_hints {
                        hints
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .identify(&mut usage.samples);
                    }
                    #[cfg(windows)]
                    crate::metrics::private_memory::enrich(&mut usage.samples);
                    #[cfg(target_os = "linux")]
                    state
                        .collector
                        .lock()
                        .unwrap()
                        .enrich_linux(&mut usage.samples);
                }
                usage.timings = Some(crate::protocol::ResourceTimings {
                    queue_us: (started - submitted).as_micros() as u64,
                    prepare_us: (collecting - started).as_micros() as u64,
                    collect_us: (collected - collecting).as_micros() as u64,
                    enrich_us: collected.elapsed().as_micros() as u64,
                });
                PtyDaemonResponse::ok(id, usage)
            }
        }),
        PtyDaemonRequest::Shutdown { .. } => {
            let trace = std::env::var_os("OXESPACE_QUIT_TRACE").as_deref()
                == Some(std::ffi::OsStr::new("1"));
            let result = shutdown::response(trace, |timing| state.stop_sessions(timing));
            send_response(tx, PtyDaemonResponse::ok(id, result));
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    mod conexao;
    mod respostas;

    #[test]
    fn resposta_na_fila_preserva_json_e_um_unico_lf() {
        let (tx, mut rx) = crate::outbound::channel();
        let resposta = PtyDaemonResponse::ok(42, serde_json::json!({"texto":"ação\r\n🚀"}));
        let esperado = format!("{}\n", serde_json::to_string(&resposta).unwrap());
        send_response(&tx, resposta);
        assert_eq!(rx.try_recv().unwrap().as_slice(), esperado.as_bytes());
        assert!(rx.is_empty());
    }

    #[test]
    fn shutdown_rejects_new_ownership_from_other_clients() {
        let state = Arc::new(DaemonState::new(&ServerConfig {
            endpoint: String::new(),
            token: String::new(),
            idle_shutdown_ms: 1000,
        }));
        assert_eq!(state.terminate_all(), 0);
        let (tx, mut rx) = crate::outbound::channel();
        let request = PtyDaemonRequest::TrackProcess {
            id: 31,
            group_id: "late".into(),
            kind: "terminal".into(),
            label: String::new(),
            pid: 0,
        };
        assert!(!handle_authenticated_request(
            request,
            &tx,
            &state,
            &mut Subscriptions::new(2)
        ));
        let reply: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(reply["error"], "daemon_shutting_down");
        assert_eq!(state.terminate_all(), 0);
    }

    #[tokio::test]
    async fn busy_diff_declines_another_summary_but_answers_branch() {
        let state = Arc::new(DaemonState::new(&ServerConfig {
            endpoint: String::new(),
            token: String::new(),
            idle_shutdown_ms: 1000,
        }));
        let _permit = state.diff_slot.try_acquire().unwrap();
        let (tx, mut rx) = crate::outbound::channel();
        let mut sessions = Subscriptions::new(1);
        for request in [
            PtyDaemonRequest::WorktreeDiffSummary {
                id: 41,
                root: String::new(),
            },
            PtyDaemonRequest::GitBranch {
                id: 42,
                cwd: String::new(),
                home: None,
            },
        ] {
            assert!(!handle_authenticated_request(
                request,
                &tx,
                &state,
                &mut sessions
            ));
        }
        let busy: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let branch: serde_json::Value = serde_json::from_slice(&frame).unwrap();
        assert_eq!(busy["id"], 41);
        assert_eq!(busy["error"], "worktree_diff_busy");
        assert_eq!(branch["id"], 42);
        assert_eq!(branch["ok"], true);
    }
}
