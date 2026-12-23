//! Deterministic remote transport reconnect & heartbeat state machine (`oxed-remote`).
//!
//! Features:
//! - Explicit lifecycle FSM: `Disconnected` -> `Connecting` -> `Resuming` -> `Connected`
//!   and `BackoffWait` on transport failure or zombie timeout.
//! - Exponential backoff with deterministic SplitMix64 pseudo-jitter and strict
//!   `max_backoff_ms` capping (zero RNG dependencies, 100% reproducible).
//! - Heartbeat ping/pong zombie-connection detection (`max_missed_heartbeats`).
//! - Bounded priority outbound buffer with TTL eviction during offline/resuming windows,
//!   draining in descending priority and FIFO order upon session resume.

use std::cmp::Reverse;

/// Delivery priority for outbound messages queued while offline or resuming.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum OutboundPriority {
    /// Background telemetry or best-effort notifications.
    Low = 0,
    /// Standard workspace/session RPC traffic.
    Normal = 1,
    /// Interactive mutations or high-importance state updates.
    High = 2,
    /// Control-plane, acks, or session-critical frames.
    Critical = 3,
}

/// An outbound payload held in the bounded offline buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BufferedOutbound {
    /// Monotonic local sequence ID assigned on enqueue (preserves FIFO per priority).
    pub id: u64,
    /// Delivery priority.
    pub priority: OutboundPriority,
    /// Raw frame payload bytes.
    pub payload: Vec<u8>,
    /// Timestamp (ms) when enqueued.
    pub enqueued_at_ms: u64,
    /// Expiration timestamp (ms); evicted once `now_ms >= expires_at_ms`.
    pub expires_at_ms: u64,
}

/// Result of attempting to enqueue an outbound frame on [`ReconnectFsm`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnqueueOutcome {
    /// Transport is currently [`TransportState::Connected`]; caller may send immediately.
    ReadyToSend(BufferedOutbound),
    /// Frame was buffered for later flush; `evicted_id` is set if a lower-or-equal-priority
    /// frame was evicted to make room.
    Queued { id: u64, evicted_id: Option<u64> },
    /// Frame was dropped because the buffer is full of strictly higher-priority frames
    /// (or `max_buffer_len == 0`).
    DroppedCapacity,
}

/// Lifecycle state of the remote transport FSM.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportState {
    /// Intentionally disconnected; no automatic reconnect scheduled.
    Disconnected,
    /// Waiting until `retry_at_ms` before dialing reconnect `attempt`.
    BackoffWait { attempt: u32, retry_at_ms: u64 },
    /// Actively dialing the underlying transport.
    Connecting { attempt: u32, started_at_ms: u64 },
    /// Transport open; awaiting server response to session-resume handshake.
    Resuming {
        session_id: String,
        last_acked_seq: u64,
        started_at_ms: u64,
    },
    /// Transport connected and session active.
    Connected {
        session_id: String,
        connected_at_ms: u64,
    },
}

/// Configuration for [`ReconnectFsm`].
#[derive(Debug, Clone, PartialEq)]
pub struct ReconnectConfig {
    /// Initial reconnect backoff delay in milliseconds.
    pub initial_backoff_ms: u64,
    /// Maximum reconnect backoff delay cap in milliseconds.
    pub max_backoff_ms: u64,
    /// Exponential backoff multiplier per consecutive failed attempt (`>= 1.0`).
    pub backoff_multiplier: f64,
    /// Deterministic jitter ratio in `[0.0, 1.0]`.
    pub jitter_ratio: f64,
    /// Seed for deterministic pseudo-jitter (for example, a hash of device ID).
    pub jitter_seed: u64,
    /// Interval between heartbeat pings while connected (ms).
    pub heartbeat_interval_ms: u64,
    /// Time to wait for a matching pong before counting a heartbeat as missed (ms).
    pub heartbeat_timeout_ms: u64,
    /// Consecutive missed heartbeats before declaring a zombie connection (`>= 1`).
    pub max_missed_heartbeats: u32,
    /// Timeout while dialing before retrying (ms; `0` disables).
    pub connect_timeout_ms: u64,
    /// Timeout while awaiting resume handshake response before retrying (ms; `0` disables).
    pub resume_timeout_ms: u64,
    /// Maximum number of outbound frames buffered while offline or resuming.
    pub max_buffer_len: usize,
    /// Default TTL for buffered outbound frames in milliseconds.
    pub default_message_ttl_ms: u64,
}

impl Default for ReconnectConfig {
    fn default() -> Self {
        Self {
            initial_backoff_ms: 500,
            max_backoff_ms: 30_000,
            backoff_multiplier: 2.0,
            jitter_ratio: 0.25,
            jitter_seed: 0x517C_C1B7_2722_0A95,
            heartbeat_interval_ms: 15_000,
            heartbeat_timeout_ms: 5_000,
            max_missed_heartbeats: 3,
            connect_timeout_ms: 10_000,
            resume_timeout_ms: 8_000,
            max_buffer_len: 256,
            default_message_ttl_ms: 60_000,
        }
    }
}

/// Side-effect actions emitted by [`ReconnectFsm`] for the transport driver to execute.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReconnectAction {
    /// Initiate a new transport connection attempt.
    Dial { attempt: u32 },
    /// Schedule a reconnect wakeup at `retry_at_ms` (after `delay_ms`).
    ScheduleReconnect {
        attempt: u32,
        delay_ms: u64,
        retry_at_ms: u64,
    },
    /// Send a session-resume handshake over the newly opened transport.
    SendResumeHandshake {
        session_id: String,
        last_acked_seq: u64,
    },
    /// Session resume handshake succeeded and transport is now live.
    SessionResumed {
        session_id: String,
        server_seq: u64,
    },
    /// Send a heartbeat ping carrying `nonce`.
    SendPing { nonce: u64 },
    /// Flush buffered outbound frames (sorted by priority descending, FIFO ascending).
    FlushOutbound(Vec<BufferedOutbound>),
    /// Tear down the current transport connection.
    Disconnect { reason: String },
}

/// Operational counters tracked by [`ReconnectFsm`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReconnectStats {
    /// Total dial attempts initiated.
    pub dial_attempts: u64,
    /// Total zombie disconnects triggered by missed heartbeats.
    pub zombie_disconnects: u64,
    /// Total heartbeat pings emitted.
    pub pings_sent: u64,
    /// Total matching heartbeat pongs received.
    pub pongs_received: u64,
    /// Total messages accepted into the offline buffer.
    pub buffered_messages: u64,
    /// Total messages evicted or dropped due to buffer capacity.
    pub dropped_capacity: u64,
    /// Total buffered messages evicted due to TTL expiration.
    pub expired_ttl: u64,
    /// Total buffered messages flushed upon connection/resume.
    pub flushed_messages: u64,
}

/// Deterministic SplitMix64 pseudo-random unit value in `[-1.0, 1.0]`.
fn deterministic_jitter_unit(seed: u64, attempt: u32) -> f64 {
    let mut z = seed.wrapping_add((attempt as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    let unit = (z >> 11) as f64 / ((1u64 << 53) as f64);
    unit * 2.0 - 1.0
}

/// Deterministic remote transport reconnect, heartbeat, and offline-buffer FSM.
#[derive(Debug, Clone)]
pub struct ReconnectFsm {
    config: ReconnectConfig,
    state: TransportState,
    session_id: Option<String>,
    last_acked_seq: u64,
    current_attempt: u32,
    // Heartbeat state
    ping_nonce: u64,
    awaiting_pong: bool,
    expected_ping_nonce: Option<u64>,
    ping_sent_at_ms: u64,
    next_ping_at_ms: u64,
    last_pong_ms: u64,
    missed_heartbeats: u32,
    // Offline priority buffer
    next_msg_id: u64,
    buffer: Vec<BufferedOutbound>,
    // Counters
    stats: ReconnectStats,
}

impl Default for ReconnectFsm {
    fn default() -> Self {
        Self::new(ReconnectConfig::default())
    }
}

impl ReconnectFsm {
    /// Creates a new [`ReconnectFsm`] in [`TransportState::Disconnected`].
    pub fn new(config: ReconnectConfig) -> Self {
        Self {
            config,
            state: TransportState::Disconnected,
            session_id: None,
            last_acked_seq: 0,
            current_attempt: 0,
            ping_nonce: 0,
            awaiting_pong: false,
            expected_ping_nonce: None,
            ping_sent_at_ms: 0,
            next_ping_at_ms: 0,
            last_pong_ms: 0,
            missed_heartbeats: 0,
            next_msg_id: 0,
            buffer: Vec::new(),
            stats: ReconnectStats::default(),
        }
    }

    /// Returns the active configuration.
    pub fn config(&self) -> &ReconnectConfig {
        &self.config
    }

    /// Returns the current [`TransportState`].
    pub fn state(&self) -> &TransportState {
        &self.state
    }

    /// Returns the active or resumable session ID, if any.
    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// Returns the last acknowledged sequence number for session resume.
    pub fn last_acked_seq(&self) -> u64 {
        self.last_acked_seq
    }

    /// Returns the current consecutive missed heartbeat count.
    pub fn missed_heartbeats(&self) -> u32 {
        self.missed_heartbeats
    }

    /// Returns the timestamp (ms) of the last received matching pong.
    pub fn last_pong_ms(&self) -> u64 {
        self.last_pong_ms
    }

    /// Returns the number of currently buffered outbound frames.
    pub fn buffered_len(&self) -> usize {
        self.buffer.len()
    }

    /// Returns a snapshot of operational counters.
    pub fn stats(&self) -> &ReconnectStats {
        &self.stats
    }

    /// Configures or updates the session ID and acknowledged revision cursor used
    /// for session-resume handshakes.
    pub fn set_session(&mut self, session_id: impl Into<String>, last_acked_seq: u64) {
        self.session_id = Some(session_id.into());
        self.last_acked_seq = last_acked_seq;
    }

    /// Advances the acknowledged revision cursor monotonically.
    pub fn update_acked_seq(&mut self, seq: u64) {
        if seq > self.last_acked_seq {
            self.last_acked_seq = seq;
        }
    }

    /// Computes the deterministic backoff delay (ms) for `attempt` (`1`-indexed),
    /// applying exponential growth, SplitMix64 pseudo-jitter, and `max_backoff_ms` cap.
    pub fn compute_backoff_ms(&self, attempt: u32) -> u64 {
        let exp = attempt.saturating_sub(1).min(30);
        let mult = if self.config.backoff_multiplier.is_finite()
            && self.config.backoff_multiplier >= 1.0
        {
            self.config.backoff_multiplier
        } else {
            2.0
        };

        let raw = (self.config.initial_backoff_ms as f64) * mult.powi(exp as i32);
        let max_cap = self.config.max_backoff_ms as f64;
        let capped_base = if raw.is_finite() {
            raw.min(max_cap)
        } else {
            max_cap
        };

        let jitter = if self.config.jitter_ratio.is_finite() {
            self.config.jitter_ratio.clamp(0.0, 1.0)
        } else {
            0.0
        };

        if jitter == 0.0 || capped_base == 0.0 {
            return capped_base.round() as u64;
        }

        let unit = deterministic_jitter_unit(self.config.jitter_seed, attempt);
        let jittered = capped_base * (1.0 + unit * jitter);
        jittered.clamp(0.0, max_cap).round() as u64
    }

    /// Initiates a connection attempt if currently [`TransportState::Disconnected`]
    /// or [`TransportState::BackoffWait`].
    pub fn connect(&mut self, now_ms: u64) -> Vec<ReconnectAction> {
        match self.state {
            TransportState::Connecting { .. }
            | TransportState::Resuming { .. }
            | TransportState::Connected { .. } => Vec::new(),
            TransportState::Disconnected | TransportState::BackoffWait { .. } => {
                self.current_attempt = 1;
                self.stats.dial_attempts += 1;
                self.state = TransportState::Connecting {
                    attempt: 1,
                    started_at_ms: now_ms,
                };
                vec![ReconnectAction::Dial { attempt: 1 }]
            }
        }
    }

    /// Explicitly disconnects and cancels any pending reconnect schedule.
    pub fn disconnect(&mut self) -> Vec<ReconnectAction> {
        if matches!(self.state, TransportState::Disconnected) {
            return Vec::new();
        }
        let was_active = matches!(
            self.state,
            TransportState::Connecting { .. }
                | TransportState::Resuming { .. }
                | TransportState::Connected { .. }
        );
        self.state = TransportState::Disconnected;
        self.current_attempt = 0;
        self.awaiting_pong = false;
        self.expected_ping_nonce = None;
        self.missed_heartbeats = 0;
        if was_active {
            vec![ReconnectAction::Disconnect {
                reason: "client disconnect".to_string(),
            }]
        } else {
            Vec::new()
        }
    }

    /// Handles underlying transport open event while in [`TransportState::Connecting`].
    ///
    /// - If a `session_id` is present, transitions to [`TransportState::Resuming`] and emits
    ///   [`ReconnectAction::SendResumeHandshake`].
    /// - Otherwise transitions directly to [`TransportState::Connected`] and flushes any
    ///   unexpired buffered outbound frames.
    pub fn on_transport_open(&mut self, now_ms: u64) -> Vec<ReconnectAction> {
        if !matches!(self.state, TransportState::Connecting { .. }) {
            return Vec::new();
        }

        if let Some(session_id) = self.session_id.clone() {
            self.state = TransportState::Resuming {
                session_id: session_id.clone(),
                last_acked_seq: self.last_acked_seq,
                started_at_ms: now_ms,
            };
            vec![ReconnectAction::SendResumeHandshake {
                session_id,
                last_acked_seq: self.last_acked_seq,
            }]
        } else {
            self.enter_connected(now_ms, String::new())
        }
    }

    /// Completes the session-resume handshake when the server accepts the resume request.
    pub fn on_resume_accepted(
        &mut self,
        now_ms: u64,
        session_id: impl Into<String>,
        server_seq: u64,
    ) -> Vec<ReconnectAction> {
        if !matches!(self.state, TransportState::Resuming { .. }) {
            return Vec::new();
        }

        let sid = session_id.into();
        self.session_id = Some(sid.clone());
        self.last_acked_seq = server_seq;

        let mut actions = vec![ReconnectAction::SessionResumed {
            session_id: sid.clone(),
            server_seq,
        }];
        actions.extend(self.enter_connected(now_ms, sid));
        actions
    }

    /// Handles a server rejection of the session-resume handshake.
    ///
    /// Clears the stale `session_id` so the next reconnect establishes a fresh session,
    /// tears down the current transport, and schedules a backoff retry.
    pub fn on_resume_rejected(
        &mut self,
        now_ms: u64,
        reason: impl Into<String>,
    ) -> Vec<ReconnectAction> {
        if !matches!(self.state, TransportState::Resuming { .. }) {
            return Vec::new();
        }

        self.session_id = None;
        self.last_acked_seq = 0;

        let mut actions = vec![ReconnectAction::Disconnect {
            reason: reason.into(),
        }];
        actions.push(self.schedule_backoff(now_ms));
        actions
    }

    /// Handles an unexpected transport close or dial failure.
    pub fn on_transport_closed(&mut self, now_ms: u64) -> Vec<ReconnectAction> {
        if matches!(
            self.state,
            TransportState::Disconnected | TransportState::BackoffWait { .. }
        ) {
            return Vec::new();
        }
        vec![self.schedule_backoff(now_ms)]
    }

    /// Handles a heartbeat pong frame. Returns `true` if the pong matched the
    /// outstanding ping nonce.
    pub fn on_pong(&mut self, now_ms: u64, nonce: u64) -> bool {
        if !matches!(self.state, TransportState::Connected { .. }) {
            return false;
        }
        if self.awaiting_pong && self.expected_ping_nonce == Some(nonce) {
            self.awaiting_pong = false;
            self.expected_ping_nonce = None;
            self.missed_heartbeats = 0;
            self.last_pong_ms = now_ms;
            self.next_ping_at_ms = now_ms.saturating_add(self.config.heartbeat_interval_ms);
            self.stats.pongs_received += 1;
            true
        } else {
            false
        }
    }

    /// Enqueues an outbound message with priority and optional custom TTL (ms).
    ///
    /// - When [`TransportState::Connected`], returns [`EnqueueOutcome::ReadyToSend`]
    ///   without buffering.
    /// - Otherwise evicts expired frames first, then inserts into the bounded priority
    ///   buffer (evicting the lowest-priority oldest frame if full and incoming priority
    ///   is greater than or equal to the victim's priority).
    pub fn enqueue_outbound(
        &mut self,
        priority: OutboundPriority,
        payload: Vec<u8>,
        now_ms: u64,
        ttl_ms: Option<u64>,
    ) -> EnqueueOutcome {
        self.next_msg_id += 1;
        let id = self.next_msg_id;
        let ttl = ttl_ms.unwrap_or(self.config.default_message_ttl_ms);
        let frame = BufferedOutbound {
            id,
            priority,
            payload,
            enqueued_at_ms: now_ms,
            expires_at_ms: now_ms.saturating_add(ttl),
        };

        if matches!(self.state, TransportState::Connected { .. }) {
            return EnqueueOutcome::ReadyToSend(frame);
        }

        self.evict_expired(now_ms);

        if self.config.max_buffer_len == 0 {
            self.stats.dropped_capacity += 1;
            return EnqueueOutcome::DroppedCapacity;
        }

        let mut evicted_id = None;
        if self.buffer.len() >= self.config.max_buffer_len {
            // Find the lowest-priority, oldest (smallest id) buffered entry.
            if let Some((victim_idx, victim)) = self
                .buffer
                .iter()
                .enumerate()
                .min_by_key(|(_, item)| (item.priority, item.id))
            {
                if priority >= victim.priority {
                    let removed = self.buffer.swap_remove(victim_idx);
                    evicted_id = Some(removed.id);
                    self.stats.dropped_capacity += 1;
                } else {
                    self.stats.dropped_capacity += 1;
                    return EnqueueOutcome::DroppedCapacity;
                }
            }
        }

        self.buffer.push(frame);
        self.stats.buffered_messages += 1;
        EnqueueOutcome::Queued { id, evicted_id }
    }

    /// Evicts any buffered messages whose TTL has elapsed (`now_ms >= expires_at_ms`).
    /// Returns the number of evicted frames.
    pub fn evict_expired(&mut self, now_ms: u64) -> usize {
        let before = self.buffer.len();
        self.buffer.retain(|item| now_ms < item.expires_at_ms);
        let removed = before - self.buffer.len();
        self.stats.expired_ttl += removed as u64;
        removed
    }

    /// Advances the FSM clock to `now_ms`, driving backoff timers, connect/resume
    /// timeouts, heartbeat pings, zombie detection, and offline buffer TTL expiry.
    pub fn tick(&mut self, now_ms: u64) -> Vec<ReconnectAction> {
        self.evict_expired(now_ms);

        match self.state.clone() {
            TransportState::Disconnected => Vec::new(),
            TransportState::BackoffWait {
                attempt,
                retry_at_ms,
            } => {
                if now_ms >= retry_at_ms {
                    self.current_attempt = attempt;
                    self.stats.dial_attempts += 1;
                    self.state = TransportState::Connecting {
                        attempt,
                        started_at_ms: now_ms,
                    };
                    vec![ReconnectAction::Dial { attempt }]
                } else {
                    Vec::new()
                }
            }
            TransportState::Connecting { started_at_ms, .. } => {
                if self.config.connect_timeout_ms > 0
                    && now_ms.saturating_sub(started_at_ms) >= self.config.connect_timeout_ms
                {
                    let mut actions = vec![ReconnectAction::Disconnect {
                        reason: "connect timeout".to_string(),
                    }];
                    actions.push(self.schedule_backoff(now_ms));
                    actions
                } else {
                    Vec::new()
                }
            }
            TransportState::Resuming { started_at_ms, .. } => {
                if self.config.resume_timeout_ms > 0
                    && now_ms.saturating_sub(started_at_ms) >= self.config.resume_timeout_ms
                {
                    let mut actions = vec![ReconnectAction::Disconnect {
                        reason: "resume handshake timeout".to_string(),
                    }];
                    actions.push(self.schedule_backoff(now_ms));
                    actions
                } else {
                    Vec::new()
                }
            }
            TransportState::Connected { .. } => self.tick_heartbeat(now_ms),
        }
    }

    fn enter_connected(&mut self, now_ms: u64, session_id: String) -> Vec<ReconnectAction> {
        self.current_attempt = 0;
        self.awaiting_pong = false;
        self.expected_ping_nonce = None;
        self.missed_heartbeats = 0;
        self.last_pong_ms = now_ms;
        self.next_ping_at_ms = now_ms.saturating_add(self.config.heartbeat_interval_ms);
        self.state = TransportState::Connected {
            session_id,
            connected_at_ms: now_ms,
        };

        self.evict_expired(now_ms);
        if self.buffer.is_empty() {
            return Vec::new();
        }

        let mut drained = std::mem::take(&mut self.buffer);
        drained.sort_by_key(|item| (Reverse(item.priority), item.id));
        self.stats.flushed_messages += drained.len() as u64;
        vec![ReconnectAction::FlushOutbound(drained)]
    }

    fn schedule_backoff(&mut self, now_ms: u64) -> ReconnectAction {
        let next_attempt = self.current_attempt.saturating_add(1);
        let delay_ms = self.compute_backoff_ms(next_attempt);
        let retry_at_ms = now_ms.saturating_add(delay_ms);
        self.awaiting_pong = false;
        self.expected_ping_nonce = None;
        self.missed_heartbeats = 0;
        self.state = TransportState::BackoffWait {
            attempt: next_attempt,
            retry_at_ms,
        };
        ReconnectAction::ScheduleReconnect {
            attempt: next_attempt,
            delay_ms,
            retry_at_ms,
        }
    }

    fn tick_heartbeat(&mut self, now_ms: u64) -> Vec<ReconnectAction> {
        if self.awaiting_pong {
            let deadline = self
                .ping_sent_at_ms
                .saturating_add(self.config.heartbeat_timeout_ms);
            if now_ms >= deadline {
                self.missed_heartbeats += 1;
                self.awaiting_pong = false;
                self.expected_ping_nonce = None;

                let limit = self.config.max_missed_heartbeats.max(1);
                if self.missed_heartbeats >= limit {
                    self.stats.zombie_disconnects += 1;
                    let mut actions = vec![ReconnectAction::Disconnect {
                        reason: format!(
                            "zombie connection: {} missed heartbeats",
                            self.missed_heartbeats
                        ),
                    }];
                    actions.push(self.schedule_backoff(now_ms));
                    return actions;
                }

                return vec![self.emit_ping(now_ms)];
            }
            Vec::new()
        } else if self.config.heartbeat_interval_ms > 0 && now_ms >= self.next_ping_at_ms {
            vec![self.emit_ping(now_ms)]
        } else {
            Vec::new()
        }
    }

    fn emit_ping(&mut self, now_ms: u64) -> ReconnectAction {
        self.ping_nonce += 1;
        let nonce = self.ping_nonce;
        self.awaiting_pong = true;
        self.expected_ping_nonce = Some(nonce);
        self.ping_sent_at_ms = now_ms;
        self.stats.pings_sent += 1;
        ReconnectAction::SendPing { nonce }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exponential_backoff_is_deterministic_and_strictly_capped() {
        let cfg = ReconnectConfig {
            initial_backoff_ms: 500,
            max_backoff_ms: 4_000,
            backoff_multiplier: 2.0,
            jitter_ratio: 0.25,
            jitter_seed: 42,
            ..ReconnectConfig::default()
        };
        let fsm_a = ReconnectFsm::new(cfg.clone());
        let fsm_b = ReconnectFsm::new(cfg.clone());

        for attempt in 1..=20 {
            let d_a = fsm_a.compute_backoff_ms(attempt);
            let d_b = fsm_b.compute_backoff_ms(attempt);
            assert_eq!(d_a, d_b, "jitter must be deterministic for attempt {attempt}");
            assert!(
                d_a <= cfg.max_backoff_ms,
                "delay {d_a} exceeded cap {}",
                cfg.max_backoff_ms
            );
        }

        // With zero jitter, verify exact exponential curve and cap.
        let exact = ReconnectFsm::new(ReconnectConfig {
            jitter_ratio: 0.0,
            ..cfg
        });
        assert_eq!(exact.compute_backoff_ms(1), 500);
        assert_eq!(exact.compute_backoff_ms(2), 1_000);
        assert_eq!(exact.compute_backoff_ms(3), 2_000);
        assert_eq!(exact.compute_backoff_ms(4), 4_000);
        assert_eq!(exact.compute_backoff_ms(10), 4_000);
        assert_eq!(exact.compute_backoff_ms(u32::MAX), 4_000);
    }

    #[test]
    fn detects_zombie_connection_after_max_missed_heartbeats() {
        let mut fsm = ReconnectFsm::new(ReconnectConfig {
            initial_backoff_ms: 1_000,
            max_backoff_ms: 10_000,
            jitter_ratio: 0.0,
            heartbeat_interval_ms: 5_000,
            heartbeat_timeout_ms: 2_000,
            max_missed_heartbeats: 3,
            ..ReconnectConfig::default()
        });

        assert_eq!(fsm.connect(0), vec![ReconnectAction::Dial { attempt: 1 }]);
        assert!(fsm.on_transport_open(100).is_empty());
        assert!(matches!(fsm.state(), TransportState::Connected { .. }));

        // At t=5100, first ping is emitted.
        assert_eq!(fsm.tick(5_100), vec![ReconnectAction::SendPing { nonce: 1 }]);
        // Healthy pong resets missed counter and schedules next ping at 5_500 + 5_000 = 10_500.
        assert!(fsm.on_pong(5_500, 1));
        assert!(!fsm.on_pong(5_600, 1)); // duplicate/stale pong ignored
        assert_eq!(fsm.missed_heartbeats(), 0);

        // Now simulate a zombie peer that stops replying to pings.
        assert_eq!(fsm.tick(10_500), vec![ReconnectAction::SendPing { nonce: 2 }]);
        // Miss #1 at 12_500 -> immediately sends ping 3.
        assert_eq!(fsm.tick(12_500), vec![ReconnectAction::SendPing { nonce: 3 }]);
        assert_eq!(fsm.missed_heartbeats(), 1);
        // Miss #2 at 14_500 -> immediately sends ping 4.
        assert_eq!(fsm.tick(14_500), vec![ReconnectAction::SendPing { nonce: 4 }]);
        assert_eq!(fsm.missed_heartbeats(), 2);
        // Miss #3 at 16_500 -> zombie disconnect + backoff schedule!
        let actions = fsm.tick(16_500);
        assert_eq!(actions.len(), 2);
        assert!(matches!(
            &actions[0],
            ReconnectAction::Disconnect { reason } if reason.contains("zombie")
        ));
        assert_eq!(
            actions[1],
            ReconnectAction::ScheduleReconnect {
                attempt: 1,
                delay_ms: 1_000,
                retry_at_ms: 17_500,
            }
        );
        assert_eq!(fsm.stats().zombie_disconnects, 1);
        assert_eq!(
            *fsm.state(),
            TransportState::BackoffWait {
                attempt: 1,
                retry_at_ms: 17_500,
            }
        );
    }

    #[test]
    fn offline_priority_buffer_enforces_capacity_and_ttl_expiry() {
        let mut fsm = ReconnectFsm::new(ReconnectConfig {
            max_buffer_len: 3,
            default_message_ttl_ms: 1_000,
            ..ReconnectConfig::default()
        });

        // Queue 3 frames while disconnected.
        let r1 = fsm.enqueue_outbound(OutboundPriority::Low, b"low-1".to_vec(), 100, Some(500));
        let r2 = fsm.enqueue_outbound(OutboundPriority::Normal, b"norm-1".to_vec(), 100, Some(2_000));
        let r3 = fsm.enqueue_outbound(OutboundPriority::High, b"high-1".to_vec(), 100, Some(2_000));
        assert!(matches!(r1, EnqueueOutcome::Queued { id: 1, evicted_id: None }));
        assert!(matches!(r2, EnqueueOutcome::Queued { id: 2, evicted_id: None }));
        assert!(matches!(r3, EnqueueOutcome::Queued { id: 3, evicted_id: None }));

        // Enqueue Critical while full -> evicts lowest-priority (id=1, Low).
        let r4 = fsm.enqueue_outbound(OutboundPriority::Critical, b"crit-1".to_vec(), 200, Some(2_000));
        assert_eq!(
            r4,
            EnqueueOutcome::Queued {
                id: 4,
                evicted_id: Some(1)
            }
        );

        // Enqueue Low while buffer contains {Normal, High, Critical} -> dropped.
        let r5 = fsm.enqueue_outbound(OutboundPriority::Low, b"low-2".to_vec(), 250, Some(2_000));
        assert_eq!(r5, EnqueueOutcome::DroppedCapacity);

        // Enqueue a short-TTL High frame that will expire before reconnect (replaces Normal id=2).
        let r6 = fsm.enqueue_outbound(OutboundPriority::High, b"high-short".to_vec(), 300, Some(100));
        assert_eq!(
            r6,
            EnqueueOutcome::Queued {
                id: 6,
                evicted_id: Some(2)
            }
        );

        // Connect at t=500 -> id=6 (expires at 400) must be evicted by TTL before flush!
        fsm.connect(450);
        let open_actions = fsm.on_transport_open(500);
        assert_eq!(open_actions.len(), 1);
        match &open_actions[0] {
            ReconnectAction::FlushOutbound(frames) => {
                assert_eq!(frames.len(), 2);
                // Critical flushes before High.
                assert_eq!(frames[0].priority, OutboundPriority::Critical);
                assert_eq!(frames[0].payload, b"crit-1");
                assert_eq!(frames[1].priority, OutboundPriority::High);
                assert_eq!(frames[1].payload, b"high-1");
            }
            other => panic!("expected FlushOutbound, got {other:?}"),
        }
        assert_eq!(fsm.buffered_len(), 0);
        assert_eq!(fsm.stats().expired_ttl, 1);
        assert_eq!(fsm.stats().flushed_messages, 2);

        // Once connected, enqueue returns ReadyToSend immediately.
        let live = fsm.enqueue_outbound(OutboundPriority::Normal, b"live".to_vec(), 600, None);
        assert!(matches!(live, EnqueueOutcome::ReadyToSend(ref f) if f.payload == b"live"));
    }

    #[test]
    fn clean_session_resume_handshake_and_rejection_recovery() {
        let mut fsm = ReconnectFsm::new(ReconnectConfig {
            initial_backoff_ms: 500,
            max_backoff_ms: 4_000,
            jitter_ratio: 0.0,
            resume_timeout_ms: 3_000,
            ..ReconnectConfig::default()
        });
        fsm.set_session("sess-abc", 42);

        // Buffer a frame while offline.
        fsm.enqueue_outbound(OutboundPriority::High, b"sync-req".to_vec(), 0, Some(10_000));

        // Dial -> Open -> Resuming.
        assert_eq!(fsm.connect(100), vec![ReconnectAction::Dial { attempt: 1 }]);
        assert_eq!(
            fsm.on_transport_open(200),
            vec![ReconnectAction::SendResumeHandshake {
                session_id: "sess-abc".to_string(),
                last_acked_seq: 42,
            }]
        );
        assert!(matches!(
            fsm.state(),
            TransportState::Resuming {
                session_id,
                last_acked_seq: 42,
                ..
            } if session_id == "sess-abc"
        ));

        // Server accepts resume -> Connected + SessionResumed + FlushOutbound.
        let resumed = fsm.on_resume_accepted(300, "sess-abc", 45);
        assert_eq!(resumed.len(), 2);
        assert_eq!(
            resumed[0],
            ReconnectAction::SessionResumed {
                session_id: "sess-abc".to_string(),
                server_seq: 45,
            }
        );
        assert!(matches!(resumed[1], ReconnectAction::FlushOutbound(ref v) if v.len() == 1));
        assert_eq!(fsm.last_acked_seq(), 45);

        // Simulate transport drop -> backoff -> dial -> open -> server rejects expired session.
        let closed = fsm.on_transport_closed(1_000);
        assert_eq!(
            closed,
            vec![ReconnectAction::ScheduleReconnect {
                attempt: 1,
                delay_ms: 500,
                retry_at_ms: 1_500,
            }]
        );
        assert_eq!(fsm.tick(1_500), vec![ReconnectAction::Dial { attempt: 1 }]);
        assert_eq!(
            fsm.on_transport_open(1_600),
            vec![ReconnectAction::SendResumeHandshake {
                session_id: "sess-abc".to_string(),
                last_acked_seq: 45,
            }]
        );

        let rejected = fsm.on_resume_rejected(1_700, "session expired");
        assert_eq!(
            rejected,
            vec![
                ReconnectAction::Disconnect {
                    reason: "session expired".to_string(),
                },
                ReconnectAction::ScheduleReconnect {
                    attempt: 2,
                    delay_ms: 1_000,
                    retry_at_ms: 2_700,
                },
            ]
        );
        assert_eq!(fsm.session_id(), None);
        assert_eq!(fsm.last_acked_seq(), 0);

        // Next dial opens cleanly without resume handshake (fresh session).
        assert_eq!(fsm.tick(2_700), vec![ReconnectAction::Dial { attempt: 2 }]);
        assert!(fsm.on_transport_open(2_800).is_empty());
        assert!(matches!(fsm.state(), TransportState::Connected { .. }));
    }

    #[test]
    fn connect_and_resume_timeouts_trigger_backoff() {
        let mut fsm = ReconnectFsm::new(ReconnectConfig {
            initial_backoff_ms: 200,
            max_backoff_ms: 2_000,
            jitter_ratio: 0.0,
            connect_timeout_ms: 1_000,
            resume_timeout_ms: 1_500,
            ..ReconnectConfig::default()
        });
        fsm.set_session("sess-timeout", 7);

        fsm.connect(0);
        // Before connect timeout: no action.
        assert!(fsm.tick(999).is_empty());
        // At connect timeout: disconnect + backoff(2) = 400ms.
        let ct = fsm.tick(1_000);
        assert_eq!(
            ct,
            vec![
                ReconnectAction::Disconnect {
                    reason: "connect timeout".to_string(),
                },
                ReconnectAction::ScheduleReconnect {
                    attempt: 2,
                    delay_ms: 400,
                    retry_at_ms: 1_400,
                },
            ]
        );

        // Retry dials at 1_400, opens at 1_500, then resume times out at 3_000.
        assert_eq!(fsm.tick(1_400), vec![ReconnectAction::Dial { attempt: 2 }]);
        fsm.on_transport_open(1_500);
        assert!(fsm.tick(2_999).is_empty());
        let rt = fsm.tick(3_000);
        assert_eq!(
            rt,
            vec![
                ReconnectAction::Disconnect {
                    reason: "resume handshake timeout".to_string(),
                },
                ReconnectAction::ScheduleReconnect {
                    attempt: 3,
                    delay_ms: 800,
                    retry_at_ms: 3_800,
                },
            ]
        );

        // Explicit disconnect cancels backoff.
        assert!(fsm.disconnect().is_empty());
        assert_eq!(*fsm.state(), TransportState::Disconnected);
    }
}
