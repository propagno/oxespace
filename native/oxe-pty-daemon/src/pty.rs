//! PTY session lifecycle backed by `portable-pty`, `NativeScreen`, `PtyRingBuffer`,
//! `PtyModeTracker`, `Da1Filter`, and `ProcessTreeGuard`.

use crate::batcher::{CoalescerConfig, PtyOutputCoalescer};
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
use std::io::Write;

mod frame_size;
mod subscriptions;
pub(crate) use subscriptions::Subscriptions;
mod output;
use crate::outbound::{Outbound, Traffic};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

#[derive(PartialEq)]
enum OutputPhase {
    Reading,
    Eof,
    Closed,
}

pub struct PtySessionState {
    output_phase: OutputPhase,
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
    pub subscribers: HashMap<u64, Outbound>,
}

impl PtySessionState {
    fn accept_read(
        &mut self,
        chunk: &str,
        short_read: bool,
        now: Instant,
    ) -> Option<(usize, bool)> {
        // Uma leitura desbloqueada após o prazo não pode alterar o replay após exit.
        (self.output_phase == OutputPhase::Reading)
            .then(|| self.process_read(chunk, short_read, now))
    }

    fn reader_done(&mut self, done: &Condvar) {
        if self.output_phase == OutputPhase::Reading {
            self.flush_coalescer();
            self.output_phase = OutputPhase::Eof;
            done.notify_one();
        }
    }

    fn drain_and_finish(
        state: MutexGuard<'_, Self>,
        done: &Condvar,
        budget: Duration,
        line: Vec<u8>,
    ) {
        // Libera o mutex para o leitor. Um descritor herdado pode nunca sinalizar EOF.
        let (mut state, _) = done
            .wait_timeout_while(state, budget, |s| s.output_phase == OutputPhase::Reading)
            .unwrap();
        state.finish_output(line);
    }

    /// Devolve a quantidade de respostas DA1 e se é preciso armar o temporizador.
    fn process_read(&mut self, chunk: &str, short_read: bool, now: Instant) -> (usize, bool) {
        let detached = self.subscribers.is_empty();
        let (filtered, answered) = self.da1.filter(chunk, detached);
        if filtered.is_empty() {
            return (answered, false);
        }
        self.modes.consume(&filtered);
        self.ring.push(&filtered);
        self.screen.process(&filtered);

        if detached {
            self.coalescer.clear();
        } else if short_read && self.coalescer.try_direct_echo(&filtered) {
            self.broadcast_data(&filtered);
        } else {
            let was_empty = self.coalescer.is_empty();
            if let Some(payload) = self.coalescer.push_at(&filtered, now) {
                self.broadcast_data(&payload);
            } else if short_read {
                // Evita esperar pela próxima leitura bloqueante para enviar o eco.
                self.flush_coalescer();
            } else {
                return (answered, was_empty);
            }
        }
        (answered, false)
    }

    fn broadcast_data(&mut self, data: &str) {
        if data.is_empty() || self.subscribers.is_empty() {
            return;
        }
        let mut serialized =
            Vec::with_capacity(frame_size::data_line_capacity(&self.session_id, data));
        let evt = PtyDaemonEvent::Data {
            session_id: self.session_id.as_str(),
            data,
        };
        serde_json::to_writer(&mut serialized, &evt).unwrap();
        serialized.push(b'\n');
        self.broadcast_line(serialized, Traffic::Data);
    }

    fn broadcast_line(&mut self, mut serialized: Vec<u8>, traffic: Traffic) {
        let mut remaining = self.subscribers.len();
        self.subscribers.retain(|_, tx| {
            remaining -= 1;
            // O último destino recebe o vetor original, inclusive no caso de um só cliente.
            if remaining == 0 {
                return tx.send(std::mem::take(&mut serialized), traffic).is_ok();
            }
            // O receptor ainda pode fechar entre a consulta e o envio.
            !tx.is_closed() && tx.send(serialized.clone(), traffic).is_ok()
        });
    }

    fn flush_coalescer(&mut self) {
        if let Some(payload) = self.coalescer.flush() {
            self.broadcast_data(&payload);
        }
    }

    fn finish_output(&mut self, line: Vec<u8>) {
        self.output_phase = OutputPhase::Closed;
        let tail = self.da1.release();
        if !tail.is_empty() {
            self.modes.consume(&tail);
            self.ring.push(&tail);
            self.screen.process(&tail);
            if !self.subscribers.is_empty() {
                if let Some(payload) = self.coalescer.push_at(&tail, Instant::now()) {
                    self.broadcast_data(&payload);
                }
            }
        }
        self.flush_coalescer();
        self.alive = false;
        self.broadcast_line(line, Traffic::Control);
        self.subscribers.clear();
    }
}

// Um filho curto pode já ter saído. Registrar antes de iniciar a limpeza evita
// reinserir uma sessão morta quando a resposta de criação ainda está em curso.
fn register_and_wait<T>(
    sessions: &Mutex<HashMap<String, Arc<T>>>,
    id: String,
    session: &Arc<T>,
    wait: impl FnOnce() + Send + 'static,
) -> std::thread::JoinHandle<()> {
    let previous = sessions.lock().unwrap().insert(id, Arc::clone(session));
    drop(previous);
    std::thread::spawn(wait)
}

// Durante a drenagem o cliente pode recriar a sessão com o mesmo ID.
fn remove_original<T, U>(
    entries: &mut HashMap<String, T>,
    id: &str,
    original: &std::sync::Weak<U>,
    identity: impl FnOnce(&T) -> &Arc<U>,
) {
    if entries
        .get(id)
        .is_some_and(|entry| original.ptr_eq(&Arc::downgrade(identity(entry))))
    {
        entries.remove(id);
    }
}

pub struct ManagedPtySession {
    pub state: Arc<Mutex<PtySessionState>>,
    pub writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    pub guard: Option<Arc<ProcessTreeGuard>>,
    flush_notify: Arc<Notify>,
    replay_lock: Mutex<()>,
}

impl PtySessionState {
    pub fn info(&self) -> PtyDaemonSessionInfo {
        PtyDaemonSessionInfo {
            session_id: self.session_id.clone(),
            pid: self.pid,
            cols: self.cols,
            rows: self.rows,
            cwd: self.cwd.clone(),
            started_at: self.started_at,
            alive: self.alive,
            process: Some(self.process_name.clone()),
        }
    }
}

impl ManagedPtySession {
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
        Self::with_snapshot_screen(&self.state, &self.replay_lock, cols, rows, |screen| {
            screen.read_snapshot_with_budget(max_bytes, max_scrollback_lines)
        })
    }

    fn with_snapshot_screen(
        state: &Mutex<PtySessionState>,
        replay_lock: &Mutex<()>,
        cols: Option<u16>,
        rows: Option<u16>,
        render: impl FnOnce(&NativeScreen) -> PtyDaemonSnapshotResult,
    ) -> PtyDaemonSnapshotResult {
        // Nunca esperar por outra reconstrução segurando o estado do leitor.
        let _replay = replay_lock.lock().unwrap();
        let s = state.lock().unwrap();
        let target_cols = cols.unwrap_or(s.cols);
        let target_rows = rows.unwrap_or(s.rows);

        if target_cols == s.cols && target_rows == s.rows {
            return render(&s.screen);
        }

        // A cópia e as dimensões representam o mesmo instante, mesmo com resize.
        let replay = s.ring.snapshot();
        drop(s);
        let mut ephemeral = NativeScreen::new(target_cols, target_rows);
        ephemeral.process(&replay);
        drop(replay);
        render(&ephemeral)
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
        output_phase: OutputPhase::Reading,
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
        replay_lock: Mutex::new(()),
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
                            st.broadcast_data(&payload);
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

    let reader_done = Arc::new(Condvar::new());
    // Reader thread: feeds ring buffer + VT screen immediately so readScreen/readSnapshot
    // are always up-to-date, and coalesces subscriber broadcasts via PtyOutputCoalescer
    // (4ms adaptive window / 64 KiB immediate burst cap, 0ms latency on idle small reads).
    {
        let state_reader = Arc::clone(&state);
        let writer_reader = Arc::clone(&writer_arc);
        let notify_reader = Arc::clone(&flush_notify);
        let done = Arc::clone(&reader_done);
        std::thread::spawn(move || {
            let mut reader = output::OutputReader::new(reader);
            #[cfg(windows)]
            let mut last_read = None;
            while let Some((chunk, short_read)) = reader.next_chunk() {
                if chunk.is_empty() {
                    continue;
                }
                let now = Instant::now();
                // ConPTY also returns short reads during sustained output. Only
                // bypass batching after a quiet interval, so busy pipes share
                // the same bounded queue without delaying the first key echo.
                #[cfg(windows)]
                let short_read = output::interactive_read(&mut last_read, now, short_read);
                let Some((to_answer, arm_timer)) = state_reader
                    .lock()
                    .unwrap()
                    .accept_read(&chunk, short_read, now)
                else {
                    return;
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
            state_reader.lock().unwrap().reader_done(&done);
            notify_reader.notify_one();
        });
    }

    // Waiter thread: detects child process exit, notifies subscribers, cleans up session.
    {
        let state_wait = Arc::clone(&state);
        let sessions_wait = Arc::clone(&sessions);
        let groups_wait = Arc::clone(&tracked_groups);
        let notify_wait = Arc::clone(&flush_notify);
        let original_guard = managed.guard.as_ref().map(Arc::downgrade);
        let session_id = params.session_id.clone();
        register_and_wait(&sessions, params.session_id, &managed, move || {
            let exit_code = match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(_) => 1,
            };

            let exit_event = PtyDaemonEvent::Exit {
                session_id: session_id.clone(),
                exit_code,
                signal: None,
            };
            let line = format!("{}\n", serde_json::to_string(&exit_event).unwrap()).into_bytes();

            PtySessionState::drain_and_finish(
                state_wait.lock().unwrap(),
                &reader_done,
                CoalescerConfig::default().max_window,
                line,
            );
            notify_wait.notify_one();

            remove_original(
                &mut sessions_wait.lock().unwrap(),
                &session_id,
                &Arc::downgrade(&state_wait),
                |s| &s.state,
            );
            if let Some(original) = original_guard {
                remove_original(
                    &mut groups_wait.lock().unwrap(),
                    &format!("terminal:{session_id}"),
                    &original,
                    |g| &g.guard,
                );
            }
            on_session_exit();
        });
    }

    Ok(managed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    fn sessao(id: usize, tx: &Outbound) -> PtySessionState {
        PtySessionState {
            output_phase: OutputPhase::Reading,
            session_id: format!("s{id}"),
            pid: 0,
            cols: 80,
            rows: 24,
            cwd: String::new(),
            started_at: 0,
            alive: true,
            process_name: String::new(),
            ring: PtyRingBuffer::new(DEFAULT_RING_CAPACITY_BYTES),
            modes: PtyModeTracker::new(),
            da1: Da1Filter::new(),
            screen: NativeScreen::new(80, 24),
            coalescer: PtyOutputCoalescer::with_defaults(),
            subscribers: HashMap::from([(1, tx.clone())]),
        }
    }

    #[test]
    fn registro_precede_limpeza_mesmo_com_saida_imediata() {
        use std::sync::Barrier;

        for (aguardar_resposta, substituir) in [(false, false), (true, false), (true, true)] {
            let mapa = Arc::new(Mutex::new(HashMap::new()));
            let sessoes = Arc::clone(&mapa);
            let barreira = Arc::new(Barrier::new(2));
            let resposta = Arc::clone(&barreira);
            let antiga = Arc::new(1);
            let original = Arc::downgrade(&antiga);
            let espera = register_and_wait(&mapa, "s0".into(), &antiga, move || {
                if aguardar_resposta {
                    resposta.wait();
                }
                let mut entradas = sessoes.lock().unwrap();
                assert!(entradas.contains_key("s0"));
                remove_original(&mut entradas, "s0", &original, |s| s);
            });
            let nova = Arc::new(2);
            if aguardar_resposta {
                if substituir {
                    mapa.lock().unwrap().insert("s0".into(), Arc::clone(&nova));
                }
                barreira.wait();
            }
            espera.join().unwrap();
            let entradas = mapa.lock().unwrap();
            if substituir {
                assert!(Arc::ptr_eq(&entradas["s0"], &nova));
            } else {
                assert!(entradas.is_empty());
            }
        }
    }

    #[test]
    fn limpeza_atrasada_preserva_substituto_com_mesmo_id() {
        let antigo = Arc::new(1);
        let original = Arc::downgrade(&antigo);
        let mut mapa = HashMap::from([(String::from("s0"), antigo)]);
        let novo = Arc::new(1);
        mapa.insert(String::from("s0"), Arc::clone(&novo));
        assert!(original.upgrade().is_none());
        remove_original(&mut mapa, "s0", &original, |s| s);
        assert!(Arc::ptr_eq(&mapa["s0"], &novo));
        remove_original(&mut mapa, "s0", &Arc::downgrade(&novo), |s| s);
        assert!(mapa.is_empty());
    }

    #[test]
    fn saida_aguarda_bloco_ja_lido_com_utf8_dividido_e_cauda_da1() {
        use std::io::Read;
        use std::sync::Barrier;

        let (tx, mut rx) = crate::outbound::channel();
        let state = Mutex::new(sessao(0, &tx));
        let done = Condvar::new();
        let ready = Barrier::new(2);
        let texto = "início🚀fim\x1b[";
        let (a, b) = texto.as_bytes().split_at("início".len() + 2);
        let mut reader = output::OutputReader::new(a.chain(b));
        let (inicio, curto) = reader.next_chunk().unwrap();
        let mut guard = state.lock().unwrap();
        guard.accept_read(&inicio, curto, Instant::now()).unwrap();
        let exit = b"{\"event\":\"exit\"}\n";
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let (fim, curto) = reader.next_chunk().unwrap();
                // O outro lado já tem o mutex e só o libera ao iniciar a espera.
                ready.wait();
                let mut s = state.lock().unwrap();
                s.accept_read(&fim, curto, Instant::now()).unwrap();
                assert!(reader.next_chunk().is_none());
                s.reader_done(&done);
            });
            ready.wait();
            PtySessionState::drain_and_finish(guard, &done, Duration::from_secs(2), exit.to_vec());
        });
        assert_eq!(state.lock().unwrap().ring.snapshot(), texto);
        let mut recebido = String::new();
        while let Ok(line) = rx.try_recv() {
            if line == exit {
                assert_eq!(recebido, texto);
                assert!(rx.is_empty());
                return;
            }
            let evento: serde_json::Value = serde_json::from_slice(&line).unwrap();
            recebido.push_str(evento["data"].as_str().unwrap());
        }
        panic!("faltou o evento de saída");
    }

    #[test]
    fn eof_antes_da_saida_preserva_substituicao_utf8_e_ordem() {
        let (tx, mut rx) = crate::outbound::channel();
        let state = Mutex::new(sessao(0, &tx));
        let done = Condvar::new();
        let mut reader = output::OutputReader::new(&b"ok\xf0\x9f"[..]);
        let mut guard = state.lock().unwrap();
        while let Some((chunk, short)) = reader.next_chunk() {
            guard.accept_read(&chunk, short, Instant::now()).unwrap();
        }
        guard.reader_done(&done);
        assert!(guard.output_phase == OutputPhase::Eof);
        let exit = b"{\"event\":\"exit\"}\n";
        PtySessionState::drain_and_finish(guard, &done, Duration::ZERO, exit.to_vec());
        assert_eq!(state.lock().unwrap().ring.snapshot(), "ok\u{fffd}");
        for trecho in ["ok", "\u{fffd}"] {
            let evento: serde_json::Value =
                serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
            assert_eq!(evento["data"], trecho);
        }
        assert_eq!(rx.try_recv().unwrap(), exit);
        assert!(rx.is_empty());
    }

    #[test]
    fn saida_sem_eof_limita_espera_e_congela_replay() {
        let (tx, mut rx) = crate::outbound::channel();
        let state = Mutex::new(sessao(0, &tx));
        let done = Condvar::new();
        let mut guard = state.lock().unwrap();
        guard.accept_read("fim", false, Instant::now()).unwrap();
        let exit = b"{\"event\":\"exit\"}\n";
        PtySessionState::drain_and_finish(guard, &done, Duration::ZERO, exit.to_vec());
        let mut s = state.lock().unwrap();
        assert!(s.accept_read("tarde", true, Instant::now()).is_none());
        s.reader_done(&done);
        assert_eq!(s.ring.snapshot(), "fim");
        assert!(!s.alive);
        let evento: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(evento["data"], "fim");
        assert_eq!(rx.try_recv().unwrap(), exit);
        assert!(rx.is_empty());
    }

    #[test]
    fn reserva_inclui_escapes_e_lf_sem_mudar_os_bytes_do_evento() {
        let (tx, mut rx) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        s.session_id = "í\"\\\n".into();
        for data in [
            "x".into(),
            (0..=127u8).map(char::from).collect::<String>(),
            "a".repeat(65536),
            "🚀".repeat(16384),
            "\x1b[31mvermelho!\r\n".repeat(4096),
            "\0".repeat(65536),
        ] {
            let mut anterior = serde_json::to_string(&PtyDaemonEvent::Data {
                session_id: s.session_id.clone(),
                data: data.clone(),
            })
            .unwrap();
            anterior.push('\n');
            let reserva = frame_size::data_line_capacity(&s.session_id, &data);
            s.broadcast_data(&data);
            let linha = rx.try_recv().unwrap();
            assert_eq!(linha.as_slice(), anterior.as_bytes());
            assert_eq!(reserva, linha.len());
            assert_eq!(linha.capacity(), reserva);
            eprintln!(
                "{} bytes, capacidade anterior {}, atual {}",
                linha.len(),
                anterior.capacity(),
                linha.capacity()
            );
        }
        assert!(rx.is_empty());
    }

    #[test]
    fn eco_direto_respeita_lote_pendente_e_ordem_nos_dois_assinantes() {
        let (tx, mut rx) = crate::outbound::channel();
        let (outro, mut rx_outro) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        s.subscribers.insert(2, outro);
        let agora = Instant::now();
        assert_eq!(s.process_read("x", true, agora), (0, false));
        assert_eq!(s.coalescer.next_flush_deadline(), None);
        assert_eq!(s.process_read("ação", false, agora), (0, true));
        assert!(s.coalescer.next_flush_deadline().is_some());
        assert_eq!(s.process_read("🚀", true, agora), (0, false));
        assert_eq!(s.process_read("\r\n", true, agora), (0, false));
        assert_eq!(s.coalescer.next_flush_deadline(), None);
        assert_eq!(s.coalescer.stats().total_chunks_in, 4);
        assert_eq!(s.coalescer.stats().total_flushes, 3);
        for texto in ["x", "ação🚀", "\r\n"] {
            let mut linha = serde_json::to_vec(&PtyDaemonEvent::Data {
                session_id: s.session_id.clone(),
                data: texto.to_owned(),
            })
            .unwrap();
            linha.push(b'\n');
            assert_eq!(rx.try_recv().unwrap(), linha);
            assert_eq!(rx_outro.try_recv().unwrap(), linha);
        }
        assert!(rx.is_empty() && rx_outro.is_empty());
    }

    #[test]
    fn dois_assinantes_recebem_a_mesma_linha_e_um_pode_desconectar() {
        let (tx, mut rx) = crate::outbound::channel();
        let (outro, mut rx_outro) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        s.subscribers.insert(2, outro);
        s.broadcast_data("ação\r\n");
        assert_eq!(rx.try_recv().unwrap(), rx_outro.try_recv().unwrap());
        drop(rx_outro);
        for texto in ["fim", "🚀"] {
            s.broadcast_data(texto);
            let linha = rx.try_recv().unwrap();
            let evento: serde_json::Value = serde_json::from_slice(&linha).unwrap();
            assert_eq!(evento["data"], texto);
            assert_eq!(s.subscribers.len(), 1);
        }
        assert!(rx.is_empty());
    }

    #[test]
    fn uma_fila_recebe_o_vetor_original_independentemente_da_ordem_do_mapa() {
        for total in [1, 2, 8] {
            let (tx, rx) = crate::outbound::channel();
            let mut s = sessao(0, &tx);
            let mut filas = vec![rx];
            for id in 2..=total {
                let (tx, rx) = crate::outbound::channel();
                s.subscribers.insert(id, tx);
                filas.push(rx);
            }
            let linha = vec![42u8; 65580];
            let original = linha.as_ptr();
            s.broadcast_line(linha, Traffic::Data);
            let recebidas: Vec<_> = filas.iter_mut().map(|rx| rx.try_recv().unwrap()).collect();
            assert_eq!(
                recebidas.iter().filter(|v| v.as_ptr() == original).count(),
                1
            );
            assert!(recebidas.iter().all(|v| v == &recebidas[0]));
            assert!(filas.iter().all(|rx| rx.is_empty()));
        }
    }

    #[test]
    fn consumidor_parado_recebe_cauda_e_saida_apos_desconexao_de_outros() {
        let (tx, mut ativo) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        let (tx_lento, mut lento) = crate::outbound::channel();
        s.subscribers.insert(2, tx_lento);
        for id in 3..=8 {
            let (tx, rx) = crate::outbound::channel();
            drop(rx);
            s.subscribers.insert(id, tx);
        }
        let inicio = Instant::now();
        s.process_read("ação🚀", true, inicio);
        let primeira = ativo.try_recv().unwrap();
        assert_eq!(s.subscribers.len(), 2);
        s.process_read("fim\x1b[", false, inicio);
        let saida = b"{\"event\":\"exit\",\"sessionId\":\"s0\",\"exitCode\":0}\n";
        s.finish_output(saida.to_vec());
        assert!(!s.alive);
        assert!(s.subscribers.is_empty());
        assert_eq!(s.ring.snapshot(), "ação🚀fim\x1b[");
        assert_eq!(lento.try_recv().unwrap(), primeira);
        let cauda = ativo.try_recv().unwrap();
        let evento: serde_json::Value = serde_json::from_slice(&cauda).unwrap();
        assert_eq!(evento["data"], "fim\x1b[");
        assert_eq!(lento.try_recv().unwrap(), cauda);
        for rx in [&mut ativo, &mut lento] {
            assert_eq!(rx.try_recv().unwrap().as_slice(), saida);
            assert!(rx.is_empty());
        }
    }

    #[test]
    fn captura_temporaria_permite_eco_e_resize_sem_misturar_quadros() {
        let (tx, mut rx) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        let inicio = "\x1b[32mação🚀\x1b[0m\r\n".repeat(30);
        s.process_read(&inicio, true, Instant::now());
        rx.try_recv().unwrap();
        let estado = Mutex::new(s);
        let trava = Mutex::new(());
        let mut referencia = NativeScreen::new(40, 24);
        referencia.process(&inicio);
        let esperado = referencia.read_snapshot_with_budget(Some(2048), Some(50));

        let quadro =
            ManagedPtySession::with_snapshot_screen(&estado, &trava, Some(40), None, |tela| {
                // O leitor deve concluir antes de renderizar a captura anterior.
                std::thread::scope(|scope| {
                    scope.spawn(|| {
                        assert!(matches!(
                            trava.try_lock(),
                            Err(std::sync::TryLockError::WouldBlock)
                        ));
                        let mut s = estado.try_lock().expect("estado livre durante o replay");
                        s.rows = 12;
                        s.screen.resize(80, 12);
                        s.process_read("eco", true, Instant::now());
                    });
                });
                tela.read_snapshot_with_budget(Some(2048), Some(50))
            });
        assert_eq!(quadro, esperado);
        let evento: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(evento["data"], "eco");
        assert_eq!(
            estado.lock().unwrap().ring.snapshot(),
            format!("{inicio}eco")
        );
        let seguinte = ManagedPtySession::with_snapshot_screen(
            &estado,
            &trava,
            Some(40),
            None,
            NativeScreen::read_snapshot,
        );
        assert_eq!(seguinte.rows, 12);
        assert!(seguinte.plain.contains("eco"));
    }

    #[test]
    fn captura_nas_dimensoes_atuais_usa_tela_viva() {
        let (tx, _rx) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        s.process_read("visível", true, Instant::now());
        s.ring = PtyRingBuffer::new(64);
        let esperado = s.screen.read_snapshot();
        let estado = Mutex::new(s);
        let trava = Mutex::new(());
        for (cols, rows) in [(None, None), (Some(80), Some(24))] {
            let quadro = ManagedPtySession::with_snapshot_screen(
                &estado,
                &trava,
                cols,
                rows,
                NativeScreen::read_snapshot,
            );
            assert_eq!(quadro, esperado);
        }
    }

    #[test]
    fn saturated_subscriber_detaches_without_losing_other_clients_or_replay() {
        let (slow, _backlog) = crate::outbound::tiny_channel();
        let (fast, mut active) = crate::outbound::channel();
        let mut state = sessao(0, &slow);
        state.subscribers.insert(2, fast);
        // Fill the slow connection using tiny frames from a different session.
        slow.send(vec![0], Traffic::Data).unwrap();
        let payload = "echo 🚀";
        state.process_read(payload, true, Instant::now());
        assert!(slow.is_closed());
        assert_eq!(state.subscribers.len(), 1);
        assert!(state.subscribers.contains_key(&2));
        assert_eq!(state.ring.snapshot(), payload);
        let event: serde_json::Value = serde_json::from_slice(&active.try_recv().unwrap()).unwrap();
        assert_eq!(event["data"], payload);
        assert!(!state.subscribers.is_empty());
    }

    #[test]
    fn oito_sessoes_preservam_eco_e_replay_com_consumidor_parado() {
        let (tx, mut rx) = crate::outbound::channel();
        let mut sessoes: Vec<_> = (0..8).map(|id| sessao(id, &tx)).collect();
        let inicio = Instant::now();
        let bloco = "0123456789ABCDEF".repeat(512);
        // O consumidor fica parado até as sete rajadas e o eco entrarem na fila.
        for leitura in 0..8 {
            for s in &mut sessoes[..7] {
                assert_eq!(s.process_read(&bloco, false, inicio), (0, leitura == 0));
            }
        }
        assert_eq!(rx.len(), 7);
        let eco = "ç🚀\r\n";
        assert_eq!(sessoes[7].process_read(eco, true, inicio), (0, false));
        assert_eq!(rx.len(), 8);
        let rajada = bloco.repeat(8);
        let mut bytes = 0;
        let mut capacidade = 0;
        for (id, s) in sessoes.iter().enumerate() {
            let linha = rx.try_recv().unwrap();
            assert!(linha.ends_with(b"\n"));
            let evento: serde_json::Value = serde_json::from_slice(&linha).unwrap();
            let esperado = if id == 7 { eco } else { rajada.as_str() };
            assert_eq!(evento["sessionId"], s.session_id);
            assert_eq!(evento["event"], "data");
            assert_eq!(evento["data"], esperado);
            assert_eq!(s.ring.snapshot(), esperado);
            if id != 7 {
                bytes += linha.len();
                capacidade += linha.capacity();
            }
        }
        eprintln!("Antes do eco, {bytes} bytes em {capacidade} bytes de capacidade");
        assert_eq!(capacidade, bytes);
        assert!(rx.is_empty());
    }

    #[test]
    fn leitura_completa_aguarda_quatro_ms_e_desconexao_preserva_replay() {
        let (tx, mut rx) = crate::outbound::channel();
        let mut s = sessao(0, &tx);
        let inicio = Instant::now();
        let bloco = "🚀".repeat(2048);
        assert_eq!(s.process_read(&bloco, false, inicio), (0, true));
        let prazo = inicio + Duration::from_millis(4);
        assert_eq!(s.coalescer.next_flush_deadline(), Some(prazo));
        assert!(s
            .coalescer
            .flush_if_due(prazo - Duration::from_nanos(1))
            .is_none());
        assert!(rx.is_empty());
        let lote = s.coalescer.flush_if_due(prazo).unwrap();
        s.broadcast_data(&lote);
        let evento: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(evento["data"], bloco);
        drop(rx);
        assert_eq!(s.process_read("fim", true, prazo), (0, false));
        assert!(s.subscribers.is_empty());
        assert_eq!(s.process_read("\x1b[c", true, prazo), (1, false));
        assert_eq!(s.ring.snapshot(), format!("{bloco}fim"));
    }

    #[test]
    fn assinatura_segue_o_estado_original_e_preserva_outros_clientes() {
        let (outro, _rx) = crate::outbound::channel();
        let (tx, mut rx) = crate::outbound::channel();
        let antiga = Arc::new(Mutex::new(sessao(0, &outro)));
        let nova = Arc::new(Mutex::new(sessao(0, &outro)));
        let mut cliente = Subscriptions::new(2);
        cliente.attach("s0".into(), &antiga, tx.clone(), |res| res);
        cliente.attach("s0".into(), &nova, tx.clone(), |res| res);
        assert_eq!(antiga.lock().unwrap().subscribers.len(), 1);
        antiga
            .lock()
            .unwrap()
            .broadcast_line(b"antiga".to_vec(), Traffic::Data);
        nova.lock()
            .unwrap()
            .broadcast_line(b"nova".to_vec(), Traffic::Data);
        assert_eq!(rx.try_recv().unwrap(), b"nova");
        cliente.detach("s0");
        cliente.detach("s0");
        assert_eq!(nova.lock().unwrap().subscribers.len(), 1);
        cliente.attach("s0".into(), &antiga, tx, |res| res);
        cliente.disconnect();
        for estado in [antiga, nova] {
            let s = estado.lock().unwrap();
            assert!(s.subscribers.contains_key(&1));
            assert!(!s.subscribers.contains_key(&2));
        }
        assert!(matches!(
            rx.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
    }

    #[test]
    fn assinatura_enfileira_resposta_antes_dos_dados_e_da_saida() {
        let (outro, mut controle) = crate::outbound::channel();
        let (tx, mut rx) = crate::outbound::channel();
        let estado = Arc::new(Mutex::new(sessao(0, &outro)));
        let mut cliente = Subscriptions::new(2);
        estado
            .lock()
            .unwrap()
            .process_read("início", false, Instant::now());
        cliente.attach("s0".into(), &estado, tx.clone(), |res| {
            assert_eq!(res.ring_tail, "início");
            assert!(matches!(
                estado.try_lock(),
                Err(std::sync::TryLockError::WouldBlock)
            ));
            assert!(rx.is_empty());
            tx.send(b"resposta".to_vec(), Traffic::Control).unwrap();
        });
        let mut s = estado.lock().unwrap();
        s.process_read("ação🚀", true, Instant::now());
        s.finish_output(b"fim".to_vec());
        assert_eq!(rx.try_recv().unwrap(), b"resposta");
        let _inicio = controle.try_recv().unwrap();
        let linha = rx.try_recv().unwrap();
        assert_eq!(linha, controle.try_recv().unwrap());
        let evento: serde_json::Value = serde_json::from_slice(&linha).unwrap();
        assert_eq!(evento["data"], "ação🚀");
        assert_eq!(rx.try_recv().unwrap(), b"fim");
        assert_eq!(controle.try_recv().unwrap(), b"fim");
        assert!(rx.is_empty());
    }

    #[test]
    fn assinatura_permite_eco_de_outra_sessao_antes_da_resposta() {
        use std::sync::Barrier;

        let (tx, mut rx) = crate::outbound::channel();
        let primeira = Arc::new(Mutex::new(sessao(0, &tx)));
        let segunda = Arc::new(Mutex::new(sessao(1, &tx)));
        let pausa = Barrier::new(2);
        let (enviado, pronto) = std::sync::mpsc::channel();
        std::thread::scope(|escopo| {
            escopo.spawn(|| {
                pausa.wait();
                let mut s = segunda.lock().unwrap();
                s.process_read("eco🚀", true, Instant::now());
                s.flush_coalescer();
                enviado.send(()).unwrap();
            });
            Subscriptions::new(2).attach("s0".into(), &primeira, tx.clone(), |_| {
                pausa.wait();
                pronto
                    .recv_timeout(Duration::from_secs(2))
                    .expect("eco bloqueado");
                let linha = rx.try_recv().unwrap();
                let evento: serde_json::Value = serde_json::from_slice(&linha).unwrap();
                assert_eq!(evento["sessionId"], "s1");
                assert_eq!(evento["data"], "eco🚀");
            });
        });
    }

    #[test]
    fn assinatura_repetida_entrega_lote_e_nao_reabre_saida_encerrada() {
        let (tx, mut rx) = crate::outbound::channel();
        let estado = Arc::new(Mutex::new(sessao(0, &tx)));
        let mut cliente = Subscriptions::new(1);
        cliente.attach("s0".into(), &estado, tx.clone(), |res| res);
        estado
            .lock()
            .unwrap()
            .process_read("ação", false, Instant::now());
        let resposta = cliente.attach("s0".into(), &estado, tx.clone(), |res| res);
        assert_eq!(resposta.ring_tail, "ação");
        let evento: serde_json::Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(evento["data"], "ação");
        estado.lock().unwrap().finish_output(b"fim".to_vec());
        assert_eq!(rx.try_recv().unwrap(), b"fim");
        assert!(
            !cliente
                .attach("s0".into(), &estado, tx, |res| res)
                .session
                .alive
        );
        assert!(estado.lock().unwrap().subscribers.is_empty());
        assert_eq!(Arc::strong_count(&estado), 1);
        drop(estado);
        cliente.disconnect();
    }
}
