//! High-throughput adaptive PTY output coalescer and credit-based watermark flow controller.
//!
//! Rust-native parity for `electron/main/workers/ptyOriginBatcher.ts` and
//! `electron/main/workers/ptyFlowControl.ts`:
//! - Coalesces raw PTY output chunks over a 4 ms window with a 64 KiB burst cap to cut
//!   frame overhead by 10x-50x while keeping interactive latency <= 4 ms.
//! - Applies credit-based watermark backpressure (`100_000` high / `5_000` low) only while
//!   a client is attached, with a 5 s safety watchdog so stalled or detached views never
//!   deadlock background PTYs.

use std::time::{Duration, Instant};

/// Default coalescing window in milliseconds for interactive PTY output.
pub const DEFAULT_COALESCE_WINDOW_MS: u64 = 4;
/// Default burst cap in bytes before forcing an immediate synchronous flush (64 KiB).
pub const DEFAULT_BURST_CAP_BYTES: usize = 64 * 1024;
/// Default high watermark (unacknowledged bytes/chars) that triggers backpressure pause.
#[allow(dead_code)]
pub const FLOW_CONTROL_HIGH_WATERMARK: usize = 100_000;
/// Default low watermark (unacknowledged bytes/chars) that resumes a paused PTY.
#[allow(dead_code)]
pub const FLOW_CONTROL_LOW_WATERMARK: usize = 5_000;
/// Default safety watchdog duration in milliseconds if a paused PTY gets zero ACK progress.
#[allow(dead_code)]
pub const FLOW_CONTROL_WATCHDOG_MS: u64 = 5_000;

/// Configuration for [`PtyOutputCoalescer`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CoalescerConfig {
    /// Base coalescing window before flushing buffered chunks (default: 4 ms).
    pub window: Duration,
    /// Maximum coalescing window when adaptive burst mode is active (default: 8 ms).
    pub max_window: Duration,
    /// Maximum buffered bytes before forcing an immediate flush (default: 64 KiB).
    pub max_bytes: usize,
    /// Whether to adaptively widen the coalescing window during sustained burst-cap traffic.
    pub adaptive: bool,
}

impl Default for CoalescerConfig {
    fn default() -> Self {
        let window = Duration::from_millis(DEFAULT_COALESCE_WINDOW_MS);
        Self {
            window,
            max_window: window * 2,
            max_bytes: DEFAULT_BURST_CAP_BYTES,
            adaptive: true,
        }
    }
}

/// Telemetry counters for [`PtyOutputCoalescer`].
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CoalescerStats {
    pub total_bytes_in: usize,
    pub total_chunks_in: usize,
    pub total_flushes: usize,
    pub burst_flushes: usize,
}

/// Adaptive PTY output coalescer.
///
/// Callers MUST call [`PtyOutputCoalescer::flush`] synchronously before `resize`,
/// `attach`, or `exit` to preserve strict stream ordering.
#[derive(Debug, Clone)]
pub struct PtyOutputCoalescer {
    config: CoalescerConfig,
    buffer: String,
    first_buffered_at: Option<Instant>,
    burst_streak: u32,
    #[allow(dead_code)]
    stats: CoalescerStats,
}

impl PtyOutputCoalescer {
    pub fn new(mut config: CoalescerConfig) -> Self {
        config.max_bytes = config.max_bytes.max(1);
        if config.max_window < config.window {
            config.max_window = config.window;
        }
        Self {
            config,
            buffer: String::new(),
            first_buffered_at: None,
            burst_streak: 0,
            stats: CoalescerStats::default(),
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(CoalescerConfig::default())
    }

    /// Returns the currently active coalescing window (widens up to `max_window` under sustained bursts).
    pub fn effective_window(&self) -> Duration {
        if self.config.adaptive && self.burst_streak >= 2 {
            self.config.max_window
        } else {
            self.config.window
        }
    }

    #[allow(dead_code)]
    pub fn is_burst_mode(&self) -> bool {
        self.config.adaptive && self.burst_streak >= 2
    }

    #[allow(dead_code)]
    pub fn pending_bytes(&self) -> usize {
        self.buffer.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buffer.is_empty()
    }

    #[allow(dead_code)]
    pub fn stats(&self) -> CoalescerStats {
        self.stats
    }

    /// Returns the deadline when currently buffered bytes should be flushed, if any.
    pub fn next_flush_deadline(&self) -> Option<Instant> {
        self.first_buffered_at
            .map(|started| started + self.effective_window())
    }

    /// Pushes a chunk using `Instant::now()`. Returns `Some(payload)` if an immediate flush occurred.
    #[allow(dead_code)]
    pub fn push(&mut self, chunk: &str) -> Option<String> {
        self.push_at(chunk, Instant::now())
    }

    /// Equivale a push_at seguido de flush quando só o eco seria enviado.
    /// Se houver prazo imediato, rajada ou dados anteriores, manter o fluxo normal.
    pub fn try_direct_echo(&mut self, chunk: &str) -> bool {
        if !self.is_empty()
            || chunk.is_empty()
            || chunk.len() >= self.config.max_bytes
            || self.effective_window().is_zero()
        {
            return false;
        }
        self.record_input(chunk.len());
        self.reset_if_small(chunk.len());
        self.record_flush();
        true
    }

    fn record_input(&mut self, bytes: usize) {
        self.stats.total_bytes_in = self.stats.total_bytes_in.saturating_add(bytes);
        self.stats.total_chunks_in = self.stats.total_chunks_in.saturating_add(1);
    }

    /// Pushes a chunk at timestamp `now`. Flushes immediately if the burst cap or window is reached.
    pub fn push_at(&mut self, chunk: &str, now: Instant) -> Option<String> {
        if chunk.is_empty() {
            return None;
        }
        if self.first_buffered_at.is_none() {
            self.first_buffered_at = Some(now);
        }
        self.buffer.push_str(chunk);
        self.record_input(chunk.len());

        if self.buffer.len() >= self.config.max_bytes {
            self.burst_streak = self.burst_streak.saturating_add(1);
            self.stats.burst_flushes = self.stats.burst_flushes.saturating_add(1);
            return self.take_buffer();
        }

        if let Some(deadline) = self.next_flush_deadline() {
            if now >= deadline {
                return self.flush_timer_expired();
            }
        }

        None
    }

    /// Flushes buffered data if the coalescing window has elapsed at `now`.
    pub fn flush_if_due(&mut self, now: Instant) -> Option<String> {
        let deadline = self.next_flush_deadline()?;
        if now >= deadline {
            self.flush_timer_expired()
        } else {
            None
        }
    }

    /// Synchronously flushes any buffered data (required before `resize`, `attach`, or `exit`).
    pub fn flush(&mut self) -> Option<String> {
        if self.buffer.is_empty() {
            self.first_buffered_at = None;
            return None;
        }
        self.reset_if_small(self.buffer.len());
        self.take_buffer()
    }

    fn reset_if_small(&mut self, bytes: usize) {
        if bytes < self.config.max_bytes / 4 {
            self.burst_streak = 0;
        }
    }

    /// Clears buffered state without emitting.
    pub fn clear(&mut self) {
        self.buffer.clear();
        self.first_buffered_at = None;
        self.burst_streak = 0;
    }

    fn flush_timer_expired(&mut self) -> Option<String> {
        if self.buffer.len() < self.config.max_bytes / 4 {
            self.burst_streak = 0;
        } else {
            self.burst_streak = self.burst_streak.saturating_sub(1);
        }
        self.take_buffer()
    }

    fn take_buffer(&mut self) -> Option<String> {
        if self.buffer.is_empty() {
            self.first_buffered_at = None;
            return None;
        }
        self.record_flush();
        Some(std::mem::take(&mut self.buffer))
    }

    fn record_flush(&mut self) {
        self.first_buffered_at = None;
        self.stats.total_flushes = self.stats.total_flushes.saturating_add(1);
    }
}

/// Configuration for [`PtyFlowController`].
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowControlConfig {
    /// Unacknowledged byte threshold above which the PTY pauses (default: 100,000).
    pub high_watermark: usize,
    /// Unacknowledged byte threshold at or below which a paused PTY resumes (default: 5,000).
    pub low_watermark: usize,
    /// Auto-resume watchdog if paused with zero ACK progress (`Duration::ZERO` disables; default: 5 s).
    pub watchdog: Duration,
    /// Initial attached state (default: `false` so unattached background PTYs never stall).
    pub attached: bool,
}

impl Default for FlowControlConfig {
    fn default() -> Self {
        Self {
            high_watermark: FLOW_CONTROL_HIGH_WATERMARK,
            low_watermark: FLOW_CONTROL_LOW_WATERMARK,
            watchdog: Duration::from_millis(FLOW_CONTROL_WATCHDOG_MS),
            attached: false,
        }
    }
}

/// Backpressure transition requested by [`PtyFlowController`].
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlowAction {
    None,
    Pause,
    Resume,
    WatchdogResume { stalled_bytes: usize },
}

/// Credit-based watermark flow controller matching `ptyFlowControl.ts`.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct PtyFlowController {
    high_watermark: usize,
    low_watermark: usize,
    watchdog: Duration,
    attached: bool,
    paused: bool,
    unacked_bytes: usize,
    watchdog_armed_at: Option<Instant>,
}

#[allow(dead_code)]
impl PtyFlowController {
    pub fn new(config: FlowControlConfig) -> Self {
        let high_watermark = config.high_watermark.max(1);
        let low_watermark = config.low_watermark.min(high_watermark - 1);
        Self {
            high_watermark,
            low_watermark,
            watchdog: config.watchdog,
            attached: config.attached,
            paused: false,
            unacked_bytes: 0,
            watchdog_armed_at: None,
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(FlowControlConfig::default())
    }

    pub fn is_paused(&self) -> bool {
        self.paused
    }

    pub fn is_attached(&self) -> bool {
        self.attached
    }

    pub fn unacked_bytes(&self) -> usize {
        self.unacked_bytes
    }

    pub fn high_watermark(&self) -> usize {
        self.high_watermark
    }

    pub fn low_watermark(&self) -> usize {
        self.low_watermark
    }

    /// Remaining credit budget before high-watermark backpressure triggers.
    pub fn available_credits(&self) -> usize {
        if !self.attached {
            return usize::MAX;
        }
        self.high_watermark.saturating_sub(self.unacked_bytes)
    }

    /// Deadline when the safety watchdog will force-resume a stalled paused PTY, if armed.
    pub fn watchdog_deadline(&self) -> Option<Instant> {
        if !self.paused || self.watchdog.is_zero() {
            return None;
        }
        self.watchdog_armed_at.map(|armed| armed + self.watchdog)
    }

    /// Toggles active client attachment. Always resets backlog and resumes if paused.
    pub fn set_attached(&mut self, attached: bool) -> FlowAction {
        self.attached = attached;
        self.reset_and_resume()
    }

    /// Accounts for emitted bytes using `Instant::now()`.
    pub fn on_data(&mut self, bytes: usize) -> FlowAction {
        self.on_data_at(bytes, Instant::now())
    }

    /// Accounts for emitted bytes at timestamp `now`; pauses PTY above `high_watermark`.
    pub fn on_data_at(&mut self, bytes: usize, now: Instant) -> FlowAction {
        if !self.attached || bytes == 0 {
            return FlowAction::None;
        }
        self.unacked_bytes = self.unacked_bytes.saturating_add(bytes);
        if !self.paused && self.unacked_bytes > self.high_watermark {
            self.paused = true;
            self.arm_watchdog(now);
            return FlowAction::Pause;
        }
        FlowAction::None
    }

    /// Acknowledges processed bytes using `Instant::now()`.
    pub fn ack(&mut self, bytes: usize) -> FlowAction {
        self.ack_at(bytes, Instant::now())
    }

    /// Acknowledges processed bytes at timestamp `now`; resumes once at or below `low_watermark`.
    pub fn ack_at(&mut self, bytes: usize, now: Instant) -> FlowAction {
        if bytes == 0 {
            return FlowAction::None;
        }
        self.unacked_bytes = self.unacked_bytes.saturating_sub(bytes);
        if !self.paused {
            return FlowAction::None;
        }
        if self.unacked_bytes <= self.low_watermark {
            self.paused = false;
            self.watchdog_armed_at = None;
            FlowAction::Resume
        } else {
            // Client is actively draining: push watchdog forward while progress continues.
            self.arm_watchdog(now);
            FlowAction::None
        }
    }

    /// Checks whether the safety watchdog has expired at `now` and force-resumes if stalled.
    pub fn check_watchdog(&mut self, now: Instant) -> FlowAction {
        if let Some(deadline) = self.watchdog_deadline() {
            if now >= deadline {
                let stalled_bytes = self.unacked_bytes;
                self.unacked_bytes = 0;
                self.paused = false;
                self.watchdog_armed_at = None;
                return FlowAction::WatchdogResume { stalled_bytes };
            }
        }
        FlowAction::None
    }

    /// Immediately clears unacknowledged backlog and resumes if paused.
    pub fn reset_and_resume(&mut self) -> FlowAction {
        self.unacked_bytes = 0;
        self.watchdog_armed_at = None;
        if self.paused {
            self.paused = false;
            FlowAction::Resume
        } else {
            FlowAction::None
        }
    }

    fn arm_watchdog(&mut self, now: Instant) {
        if self.watchdog.is_zero() {
            self.watchdog_armed_at = None;
        } else {
            self.watchdog_armed_at = Some(now);
        }
    }
}

/// Output of a single [`PtyOutputPipeline`] step.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PipelineStep {
    pub flushed: Option<String>,
    pub flow_action: FlowAction,
}

/// Combined PTY output coalescer + credit-based flow controller.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct PtyOutputPipeline {
    pub coalescer: PtyOutputCoalescer,
    pub flow: PtyFlowController,
}

#[allow(dead_code)]
impl PtyOutputPipeline {
    pub fn new(coalescer_config: CoalescerConfig, flow_config: FlowControlConfig) -> Self {
        Self {
            coalescer: PtyOutputCoalescer::new(coalescer_config),
            flow: PtyFlowController::new(flow_config),
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(CoalescerConfig::default(), FlowControlConfig::default())
    }

    pub fn push_at(&mut self, chunk: &str, now: Instant) -> PipelineStep {
        let flushed = self.coalescer.push_at(chunk, now);
        let flow_action = match flushed.as_ref() {
            Some(payload) => self.flow.on_data_at(payload.len(), now),
            None => FlowAction::None,
        };
        PipelineStep {
            flushed,
            flow_action,
        }
    }

    pub fn flush_if_due(&mut self, now: Instant) -> PipelineStep {
        let flushed = self.coalescer.flush_if_due(now);
        let flow_action = match flushed.as_ref() {
            Some(payload) => self.flow.on_data_at(payload.len(), now),
            None => FlowAction::None,
        };
        PipelineStep {
            flushed,
            flow_action,
        }
    }

    pub fn flush_at(&mut self, now: Instant) -> PipelineStep {
        let flushed = self.coalescer.flush();
        let flow_action = match flushed.as_ref() {
            Some(payload) => self.flow.on_data_at(payload.len(), now),
            None => FlowAction::None,
        };
        PipelineStep {
            flushed,
            flow_action,
        }
    }

    pub fn ack_at(&mut self, bytes: usize, now: Instant) -> FlowAction {
        self.flow.ack_at(bytes, now)
    }

    pub fn set_attached(&mut self, attached: bool) -> FlowAction {
        self.flow.set_attached(attached)
    }

    pub fn check_watchdog(&mut self, now: Instant) -> FlowAction {
        self.flow.check_watchdog(now)
    }

    /// Returns the earliest deadline across the coalescer timer and flow-control watchdog.
    pub fn next_deadline(&self) -> Option<Instant> {
        match (
            self.coalescer.next_flush_deadline(),
            self.flow.watchdog_deadline(),
        ) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eco_direto_equivale_ao_envio_imediato_apos_rajadas() {
        let agora = Instant::now();
        for (janela, rajadas) in [(0, 0), (0, 2), (4, 0), (4, 1), (4, 2)] {
            let mut atual = PtyOutputCoalescer::new(CoalescerConfig {
                window: Duration::from_millis(janela),
                max_bytes: 32,
                ..CoalescerConfig::default()
            });
            let rajada = "x".repeat(32);
            for _ in 0..rajadas {
                assert!(atual.push_at(&rajada, agora).is_some());
            }
            for tamanho in [1, 7, 8, 31, 32, 33] {
                let eco = "a".repeat(tamanho);
                let mut referencia = atual.clone();
                let mut candidato = atual.clone();
                let esperado = referencia
                    .push_at(&eco, agora)
                    .or_else(|| referencia.flush());
                let direto = candidato.try_direct_echo(&eco);
                assert_eq!(direto, tamanho < 32 && (janela > 0 || rajadas >= 2));
                let recebido = if direto {
                    assert_eq!(candidato.buffer.capacity(), 0);
                    Some(eco)
                } else {
                    candidato.push_at(&eco, agora).or_else(|| candidato.flush())
                };
                assert_eq!(recebido, esperado);
                assert_eq!(candidato.stats(), referencia.stats());
                assert_eq!(candidato.burst_streak, referencia.burst_streak);
                assert_eq!(candidato.next_flush_deadline(), None);
                assert!(candidato.is_empty());
            }
        }
    }

    #[test]
    fn coalesces_small_chunks_until_4ms_window_elapses() {
        let mut coalescer = PtyOutputCoalescer::with_defaults();
        let t0 = Instant::now();

        assert_eq!(coalescer.push_at("hel", t0), None);
        assert_eq!(
            coalescer.push_at("lo ", t0 + Duration::from_millis(1)),
            None
        );
        assert_eq!(
            coalescer.push_at("world", t0 + Duration::from_millis(3)),
            None
        );
        assert_eq!(coalescer.pending_bytes(), 11);
        assert_eq!(
            coalescer.next_flush_deadline(),
            Some(t0 + Duration::from_millis(DEFAULT_COALESCE_WINDOW_MS))
        );

        // Before 4ms: not due yet.
        assert_eq!(coalescer.flush_if_due(t0 + Duration::from_millis(3)), None);
        // At 4ms: flushes all coalesced chunks in order.
        assert_eq!(
            coalescer.flush_if_due(t0 + Duration::from_millis(4)),
            Some("hello world".to_string())
        );
        assert!(coalescer.is_empty());
        assert_eq!(coalescer.stats().total_chunks_in, 3);
        assert_eq!(coalescer.stats().total_flushes, 1);
    }

    #[test]
    fn flushes_immediately_at_64kb_burst_cap_and_activates_adaptive_window() {
        let mut coalescer = PtyOutputCoalescer::with_defaults();
        let t0 = Instant::now();
        let half = "a".repeat(32 * 1024);

        assert_eq!(coalescer.push_at(&half, t0), None);
        assert!(!coalescer.is_burst_mode());

        // Second 32 KiB hits 64 KiB cap -> immediate flush #1.
        let flushed1 = coalescer
            .push_at(&half, t0 + Duration::from_millis(1))
            .expect("should flush at 64 KiB cap");
        assert_eq!(flushed1.len(), DEFAULT_BURST_CAP_BYTES);
        assert_eq!(coalescer.stats().burst_flushes, 1);
        assert!(!coalescer.is_burst_mode());

        // Second consecutive 64 KiB burst -> immediate flush #2 and adaptive burst mode engages.
        let full = "b".repeat(DEFAULT_BURST_CAP_BYTES);
        let flushed2 = coalescer
            .push_at(&full, t0 + Duration::from_millis(2))
            .expect("should flush full 64 KiB chunk");
        assert_eq!(flushed2.len(), DEFAULT_BURST_CAP_BYTES);
        assert!(coalescer.is_burst_mode());
        assert_eq!(coalescer.effective_window(), Duration::from_millis(8));

        // Subsequent small interactive chunk flushes on timer and exits burst mode back to 4 ms.
        let t1 = t0 + Duration::from_millis(5);
        assert_eq!(coalescer.push_at("ok", t1), None);
        assert_eq!(
            coalescer.flush_if_due(t1 + Duration::from_millis(8)),
            Some("ok".to_string())
        );
        assert!(!coalescer.is_burst_mode());
        assert_eq!(
            coalescer.effective_window(),
            Duration::from_millis(DEFAULT_COALESCE_WINDOW_MS)
        );
    }

    #[test]
    fn synchronous_flush_preserves_ordering_before_resize_or_exit() {
        let mut coalescer = PtyOutputCoalescer::with_defaults();
        let t0 = Instant::now();
        assert_eq!(coalescer.push_at("prompt$ ", t0), None);
        assert_eq!(coalescer.flush(), Some("prompt$ ".to_string()));
        assert_eq!(coalescer.flush(), None);
        assert_eq!(coalescer.next_flush_deadline(), None);
    }

    #[test]
    fn flow_control_ignores_output_when_unattached() {
        let mut fc = PtyFlowController::with_defaults();
        let t0 = Instant::now();
        assert!(!fc.is_attached());
        assert_eq!(fc.available_credits(), usize::MAX);

        assert_eq!(fc.on_data_at(250_000, t0), FlowAction::None);
        assert!(!fc.is_paused());
        assert_eq!(fc.unacked_bytes(), 0);
    }

    #[test]
    fn flow_control_pauses_above_100k_and_resumes_at_or_below_5k() {
        let mut fc = PtyFlowController::with_defaults();
        let t0 = Instant::now();
        assert_eq!(fc.set_attached(true), FlowAction::None);
        assert_eq!(fc.high_watermark(), FLOW_CONTROL_HIGH_WATERMARK);
        assert_eq!(fc.low_watermark(), FLOW_CONTROL_LOW_WATERMARK);

        // Exactly at 100_000 does not pause yet (strictly > high_watermark matches ptyFlowControl.ts).
        assert_eq!(fc.on_data_at(100_000, t0), FlowAction::None);
        assert!(!fc.is_paused());

        // 1 byte over triggers Pause.
        assert_eq!(fc.on_data_at(1, t0), FlowAction::Pause);
        assert!(fc.is_paused());
        assert_eq!(fc.unacked_bytes(), 100_001);

        // Partial ACK down to 5_001 keeps it paused and refreshes watchdog.
        let t1 = t0 + Duration::from_secs(3);
        assert_eq!(fc.ack_at(95_000, t1), FlowAction::None);
        assert!(fc.is_paused());
        assert_eq!(fc.unacked_bytes(), 5_001);
        // Watchdog pushed forward from t1, so t0 + 5s does NOT fire.
        assert_eq!(
            fc.check_watchdog(t0 + Duration::from_secs(5)),
            FlowAction::None
        );

        // Final 1-byte ACK hits 5_000 (<= low_watermark) -> Resume.
        assert_eq!(
            fc.ack_at(1, t1 + Duration::from_millis(10)),
            FlowAction::Resume
        );
        assert!(!fc.is_paused());
        assert_eq!(fc.watchdog_deadline(), None);
    }

    #[test]
    fn flow_control_watchdog_force_resumes_stalled_paused_pty() {
        let mut fc = PtyFlowController::with_defaults();
        let t0 = Instant::now();
        fc.set_attached(true);

        assert_eq!(fc.on_data_at(120_000, t0), FlowAction::Pause);
        assert!(fc.is_paused());

        // Before 5s: still paused.
        assert_eq!(
            fc.check_watchdog(t0 + Duration::from_millis(4_999)),
            FlowAction::None
        );
        // At 5s with zero ACK progress: force-resumes and clears backlog.
        assert_eq!(
            fc.check_watchdog(t0 + Duration::from_millis(FLOW_CONTROL_WATCHDOG_MS)),
            FlowAction::WatchdogResume {
                stalled_bytes: 120_000
            }
        );
        assert!(!fc.is_paused());
        assert_eq!(fc.unacked_bytes(), 0);
    }

    #[test]
    fn detaching_resets_backlog_and_resumes_paused_pty() {
        let mut fc = PtyFlowController::with_defaults();
        let t0 = Instant::now();
        fc.set_attached(true);
        assert_eq!(fc.on_data_at(150_000, t0), FlowAction::Pause);
        assert!(fc.is_paused());

        assert_eq!(fc.set_attached(false), FlowAction::Resume);
        assert!(!fc.is_paused());
        assert!(!fc.is_attached());
        assert_eq!(fc.unacked_bytes(), 0);
    }

    #[test]
    fn pipeline_integrates_coalescer_burst_flushes_with_credit_flow_control() {
        let mut pipeline = PtyOutputPipeline::with_defaults();
        let t0 = Instant::now();
        pipeline.set_attached(true);

        let chunk = "x".repeat(DEFAULT_BURST_CAP_BYTES);
        // First 64 KiB flushes immediately, still under 100k high watermark.
        let step1 = pipeline.push_at(&chunk, t0);
        assert_eq!(step1.flushed.as_deref().map(str::len), Some(65_536));
        assert_eq!(step1.flow_action, FlowAction::None);

        // Second 64 KiB flushes immediately -> 131,072 unacked > 100,000 -> Pause!
        let step2 = pipeline.push_at(&chunk, t0 + Duration::from_millis(1));
        assert_eq!(step2.flushed.as_deref().map(str::len), Some(65_536));
        assert_eq!(step2.flow_action, FlowAction::Pause);
        assert!(pipeline.flow.is_paused());

        // ACK all 131,072 bytes -> Resume!
        assert_eq!(
            pipeline.ack_at(131_072, t0 + Duration::from_millis(10)),
            FlowAction::Resume
        );
        assert!(!pipeline.flow.is_paused());
    }
}
