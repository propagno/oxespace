//! Multiplexed virtual stream state machine over a single local IPC pipe or UDS.
//!
//! Provides:
//! - Bidirectional virtual streams (`stream_id >= 1`; stream `0` is reserved for control frames)
//! - Strict priority scheduling (`Control > Interactive > Bulk`) with fair round-robin per tier
//! - Per-stream credit-based flow control (`send_window`, `recv_window`, `grant_credits`)
//! - Half-close (`Open -> HalfClosedLocal / HalfClosedRemote -> Closed`) and abrupt `Reset`
//! - Bounded per-stream send queues to enforce local backpressure

use std::collections::{HashMap, VecDeque};
use std::fmt;

use crate::codec::{frame_flags, Frame, FrameKind};

/// Reserved stream ID for connection-level control and heartbeat frames.
pub const CONTROL_STREAM_ID: u32 = 0;

/// Scheduling priority class for virtual streams (`Control > Interactive > Bulk`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub enum StreamPriority {
    Bulk = 0,
    #[default]
    Interactive = 1,
    Control = 2,
}

/// Lifecycle state of a bidirectional virtual stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StreamState {
    /// Both local and remote sides may send and receive.
    Open,
    /// Local side has sent FIN; local can still receive until remote closes.
    HalfClosedLocal,
    /// Remote side has sent FIN; local can still send until local closes.
    HalfClosedRemote,
    /// Both sides have gracefully closed.
    Closed,
    /// Stream was abruptly terminated via reset.
    Reset,
}

impl StreamState {
    /// Returns `true` if the local side is still allowed to enqueue outbound data.
    #[inline]
    pub const fn can_send(self) -> bool {
        matches!(self, Self::Open | Self::HalfClosedRemote)
    }

    /// Returns `true` if the remote side is still allowed to deliver inbound data.
    #[inline]
    pub const fn can_recv(self) -> bool {
        matches!(self, Self::Open | Self::HalfClosedLocal)
    }

    /// Returns `true` if the stream has reached a terminal state (`Closed` or `Reset`).
    #[inline]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Closed | Self::Reset)
    }
}

/// Configuration parameters for [`StreamMux`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MuxConfig {
    /// Initial outbound credit window (bytes) granted to newly opened streams.
    pub initial_send_window: u32,
    /// Initial inbound credit window (bytes) advertised for newly opened streams.
    pub initial_recv_window: u32,
    /// Upper bound on any stream's send or receive window to prevent overflow.
    pub max_window_size: u32,
    /// Maximum queued outbound bytes per stream before backpressure rejects writes.
    pub max_send_queue_bytes: usize,
    /// Maximum queued outbound chunks per stream before backpressure rejects writes.
    pub max_send_queue_chunks: usize,
    /// Maximum payload bytes emitted in a single `StreamData` frame.
    pub max_frame_payload: usize,
    /// Maximum number of concurrent non-terminal streams allowed.
    pub max_open_streams: usize,
}

impl Default for MuxConfig {
    fn default() -> Self {
        Self {
            initial_send_window: 256 * 1024,
            initial_recv_window: 256 * 1024,
            max_window_size: 16 * 1024 * 1024,
            max_send_queue_bytes: 1024 * 1024,
            max_send_queue_chunks: 256,
            max_frame_payload: 64 * 1024,
            max_open_streams: 1024,
        }
    }
}

/// Errors produced by [`StreamMux`] operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MuxError {
    StreamAlreadyExists(u32),
    StreamNotFound(u32),
    InvalidStreamId(u32),
    MaxStreamsReached {
        max: usize,
    },
    StreamClosed {
        stream_id: u32,
        state: StreamState,
    },
    SendQueueFull {
        stream_id: u32,
        queued_bytes: usize,
        limit_bytes: usize,
    },
    SendQueueChunkLimit {
        stream_id: u32,
        queued_chunks: usize,
        limit_chunks: usize,
    },
    FlowControlViolation {
        stream_id: u32,
        received: usize,
        available_window: u32,
    },
    WindowOverflow {
        stream_id: u32,
        current: u32,
        increment: u32,
        max: u32,
    },
    InvalidWindowIncrement {
        stream_id: u32,
    },
    InvalidPayload {
        stream_id: u32,
        reason: &'static str,
    },
}

impl fmt::Display for MuxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StreamAlreadyExists(id) => write!(f, "stream {id} already exists"),
            Self::StreamNotFound(id) => write!(f, "stream {id} not found"),
            Self::InvalidStreamId(id) => write!(f, "invalid stream id {id} (0 is reserved)"),
            Self::MaxStreamsReached { max } => {
                write!(f, "maximum concurrent open streams reached ({max})")
            }
            Self::StreamClosed { stream_id, state } => {
                write!(f, "stream {stream_id} cannot perform operation in state {state:?}")
            }
            Self::SendQueueFull {
                stream_id,
                queued_bytes,
                limit_bytes,
            } => write!(
                f,
                "stream {stream_id} send queue full ({queued_bytes} / {limit_bytes} bytes)"
            ),
            Self::SendQueueChunkLimit {
                stream_id,
                queued_chunks,
                limit_chunks,
            } => write!(
                f,
                "stream {stream_id} send queue chunk limit reached ({queued_chunks} / {limit_chunks})"
            ),
            Self::FlowControlViolation {
                stream_id,
                received,
                available_window,
            } => write!(
                f,
                "stream {stream_id} flow-control violation: received {received} bytes with window {available_window}"
            ),
            Self::WindowOverflow {
                stream_id,
                current,
                increment,
                max,
            } => write!(
                f,
                "stream {stream_id} window overflow: {current} + {increment} exceeds max {max}"
            ),
            Self::InvalidWindowIncrement { stream_id } => {
                write!(f, "stream {stream_id} window increment must be > 0")
            }
            Self::InvalidPayload { stream_id, reason } => {
                write!(f, "stream {stream_id} invalid frame payload: {reason}")
            }
        }
    }
}

impl std::error::Error for MuxError {}

/// Read-only snapshot of a virtual stream's state, windows, and counters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamInfo {
    pub id: u32,
    pub priority: StreamPriority,
    pub state: StreamState,
    pub send_window: u32,
    pub recv_window: u32,
    pub queued_send_bytes: usize,
    pub queued_send_chunks: usize,
    pub bytes_sent: u64,
    pub bytes_received: u64,
}

/// High-level event produced by [`StreamMux::on_inbound_frame`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MuxEvent {
    Data {
        stream_id: u32,
        payload: Vec<u8>,
    },
    WindowUpdated {
        stream_id: u32,
        increment: u32,
        new_send_window: u32,
    },
    StreamHalfClosedRemote {
        stream_id: u32,
    },
    StreamClosed {
        stream_id: u32,
    },
    StreamReset {
        stream_id: u32,
    },
    Heartbeat {
        stream_id: u32,
    },
    Control {
        stream_id: u32,
        payload: Vec<u8>,
    },
}

#[derive(Debug)]
struct VirtualStream {
    id: u32,
    priority: StreamPriority,
    state: StreamState,
    send_window: u32,
    recv_window: u32,
    send_queue: VecDeque<Vec<u8>>,
    queued_send_bytes: usize,
    pending_fin: bool,
    in_ready_queue: bool,
    bytes_sent: u64,
    bytes_received: u64,
}

impl VirtualStream {
    fn info(&self) -> StreamInfo {
        StreamInfo {
            id: self.id,
            priority: self.priority,
            state: self.state,
            send_window: self.send_window,
            recv_window: self.recv_window,
            queued_send_bytes: self.queued_send_bytes,
            queued_send_chunks: self.send_queue.len(),
            bytes_sent: self.bytes_sent,
            bytes_received: self.bytes_received,
        }
    }
}

/// Multiplexed virtual stream state machine for a single local IPC connection.
#[derive(Debug)]
pub struct StreamMux {
    config: MuxConfig,
    next_stream_id: u32,
    streams: HashMap<u32, VirtualStream>,
    control_outbound: VecDeque<Frame>,
    ready_control: VecDeque<u32>,
    ready_interactive: VecDeque<u32>,
    ready_bulk: VecDeque<u32>,
}

impl StreamMux {
    /// Creates a new multiplexer with the given [`MuxConfig`].
    pub fn new(config: MuxConfig) -> Self {
        Self {
            config,
            next_stream_id: 1,
            streams: HashMap::new(),
            control_outbound: VecDeque::new(),
            ready_control: VecDeque::new(),
            ready_interactive: VecDeque::new(),
            ready_bulk: VecDeque::new(),
        }
    }

    /// Creates a new multiplexer with [`MuxConfig::default`].
    pub fn with_default_config() -> Self {
        Self::new(MuxConfig::default())
    }

    /// Returns the active [`MuxConfig`].
    #[inline]
    pub const fn config(&self) -> &MuxConfig {
        &self.config
    }

    /// Counts non-terminal (`Open`, `HalfClosedLocal`, `HalfClosedRemote`) streams.
    pub fn active_stream_count(&self) -> usize {
        self.streams
            .values()
            .filter(|s| !s.state.is_terminal())
            .count()
    }

    /// Total streams currently tracked (including terminal streams not yet pruned).
    #[inline]
    pub fn total_stream_count(&self) -> usize {
        self.streams.len()
    }

    /// Opens a new virtual stream with an auto-allocated ID (`>= 1`).
    pub fn open_stream(&mut self, priority: StreamPriority) -> Result<u32, MuxError> {
        if self.active_stream_count() >= self.config.max_open_streams {
            return Err(MuxError::MaxStreamsReached {
                max: self.config.max_open_streams,
            });
        }

        let mut candidate = self.next_stream_id;
        loop {
            if candidate != CONTROL_STREAM_ID && !self.streams.contains_key(&candidate) {
                break;
            }
            candidate = candidate.wrapping_add(1);
        }
        self.next_stream_id = candidate.wrapping_add(1);
        if self.next_stream_id == CONTROL_STREAM_ID {
            self.next_stream_id = 1;
        }

        self.insert_stream(candidate, priority);
        Ok(candidate)
    }

    /// Opens a new virtual stream with an explicit caller-chosen ID (`>= 1`).
    pub fn open_stream_with_id(
        &mut self,
        stream_id: u32,
        priority: StreamPriority,
    ) -> Result<(), MuxError> {
        if stream_id == CONTROL_STREAM_ID {
            return Err(MuxError::InvalidStreamId(stream_id));
        }
        if self.streams.contains_key(&stream_id) {
            return Err(MuxError::StreamAlreadyExists(stream_id));
        }
        if self.active_stream_count() >= self.config.max_open_streams {
            return Err(MuxError::MaxStreamsReached {
                max: self.config.max_open_streams,
            });
        }
        self.insert_stream(stream_id, priority);
        Ok(())
    }

    fn insert_stream(&mut self, stream_id: u32, priority: StreamPriority) {
        let send_window = self
            .config
            .initial_send_window
            .min(self.config.max_window_size);
        let recv_window = self
            .config
            .initial_recv_window
            .min(self.config.max_window_size);
        self.streams.insert(
            stream_id,
            VirtualStream {
                id: stream_id,
                priority,
                state: StreamState::Open,
                send_window,
                recv_window,
                send_queue: VecDeque::new(),
                queued_send_bytes: 0,
                pending_fin: false,
                in_ready_queue: false,
                bytes_sent: 0,
                bytes_received: 0,
            },
        );
    }

    /// Returns the current [`StreamState`] for `stream_id`.
    pub fn stream_state(&self, stream_id: u32) -> Option<StreamState> {
        self.streams.get(&stream_id).map(|s| s.state)
    }

    /// Returns a read-only [`StreamInfo`] snapshot for `stream_id`.
    pub fn stream_info(&self, stream_id: u32) -> Option<StreamInfo> {
        self.streams.get(&stream_id).map(VirtualStream::info)
    }

    /// Returns the remaining outbound flow-control credit window in bytes.
    pub fn send_window(&self, stream_id: u32) -> Option<u32> {
        self.streams.get(&stream_id).map(|s| s.send_window)
    }

    /// Returns the remaining inbound flow-control credit window in bytes.
    pub fn recv_window(&self, stream_id: u32) -> Option<u32> {
        self.streams.get(&stream_id).map(|s| s.recv_window)
    }

    /// Enqueues outbound payload bytes on `stream_id`, enforcing stream state and queue bounds.
    pub fn enqueue_send(&mut self, stream_id: u32, data: Vec<u8>) -> Result<(), MuxError> {
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(MuxError::StreamNotFound(stream_id))?;

        if !stream.state.can_send() {
            return Err(MuxError::StreamClosed {
                stream_id,
                state: stream.state,
            });
        }

        if data.is_empty() {
            return Ok(());
        }

        let next_chunks = stream.send_queue.len().saturating_add(1);
        if next_chunks > self.config.max_send_queue_chunks {
            return Err(MuxError::SendQueueChunkLimit {
                stream_id,
                queued_chunks: stream.send_queue.len(),
                limit_chunks: self.config.max_send_queue_chunks,
            });
        }

        let next_bytes = stream.queued_send_bytes.saturating_add(data.len());
        if next_bytes > self.config.max_send_queue_bytes {
            return Err(MuxError::SendQueueFull {
                stream_id,
                queued_bytes: stream.queued_send_bytes,
                limit_bytes: self.config.max_send_queue_bytes,
            });
        }

        stream.queued_send_bytes = next_bytes;
        stream.send_queue.push_back(data);
        let priority = stream.priority;
        let should_schedule = !stream.in_ready_queue && stream.send_window > 0;
        if should_schedule {
            stream.in_ready_queue = true;
            self.push_ready(priority, stream_id);
        }
        Ok(())
    }

    /// Applies peer-granted outbound flow-control credits to `stream_id`'s `send_window`.
    ///
    /// If the stream was previously blocked on `send_window == 0` with queued data,
    /// it is immediately re-scheduled according to its [`StreamPriority`].
    pub fn grant_credits(&mut self, stream_id: u32, increment: u32) -> Result<u32, MuxError> {
        if increment == 0 {
            return Err(MuxError::InvalidWindowIncrement { stream_id });
        }

        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(MuxError::StreamNotFound(stream_id))?;

        if stream.state == StreamState::Reset {
            return Err(MuxError::StreamClosed {
                stream_id,
                state: stream.state,
            });
        }

        let new_window =
            stream
                .send_window
                .checked_add(increment)
                .ok_or(MuxError::WindowOverflow {
                    stream_id,
                    current: stream.send_window,
                    increment,
                    max: self.config.max_window_size,
                })?;

        if new_window > self.config.max_window_size {
            return Err(MuxError::WindowOverflow {
                stream_id,
                current: stream.send_window,
                increment,
                max: self.config.max_window_size,
            });
        }

        stream.send_window = new_window;
        let priority = stream.priority;
        let should_schedule = !stream.in_ready_queue && !stream.send_queue.is_empty();
        if should_schedule {
            stream.in_ready_queue = true;
            self.push_ready(priority, stream_id);
        }

        Ok(new_window)
    }

    /// Replenishes the local `recv_window` for `stream_id` after the application has consumed
    /// `increment` bytes, and queues a high-priority `WindowUpdate` frame for the peer.
    pub fn replenish_recv_window(
        &mut self,
        stream_id: u32,
        increment: u32,
    ) -> Result<u32, MuxError> {
        if increment == 0 {
            return Err(MuxError::InvalidWindowIncrement { stream_id });
        }

        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(MuxError::StreamNotFound(stream_id))?;

        if !stream.state.can_recv() {
            return Err(MuxError::StreamClosed {
                stream_id,
                state: stream.state,
            });
        }

        let new_window =
            stream
                .recv_window
                .checked_add(increment)
                .ok_or(MuxError::WindowOverflow {
                    stream_id,
                    current: stream.recv_window,
                    increment,
                    max: self.config.max_window_size,
                })?;

        if new_window > self.config.max_window_size {
            return Err(MuxError::WindowOverflow {
                stream_id,
                current: stream.recv_window,
                increment,
                max: self.config.max_window_size,
            });
        }

        stream.recv_window = new_window;
        self.control_outbound
            .push_back(Frame::window_update(stream_id, increment));
        Ok(new_window)
    }

    /// Initiates a graceful local half-close (`Open -> HalfClosedLocal`, `HalfClosedRemote -> Closed`).
    ///
    /// Any data already enqueued on `stream_id` will be flushed before the `StreamClose` FIN frame
    /// is emitted by [`Self::poll_outbound`].
    pub fn close_local(&mut self, stream_id: u32) -> Result<StreamState, MuxError> {
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(MuxError::StreamNotFound(stream_id))?;

        let next_state = match stream.state {
            StreamState::Open => StreamState::HalfClosedLocal,
            StreamState::HalfClosedRemote => StreamState::Closed,
            state => {
                return Err(MuxError::StreamClosed { stream_id, state });
            }
        };

        stream.state = next_state;
        stream.pending_fin = true;
        let priority = stream.priority;
        let ready_now =
            !stream.in_ready_queue && (stream.send_queue.is_empty() || stream.send_window > 0);
        if ready_now {
            stream.in_ready_queue = true;
            self.push_ready(priority, stream_id);
        }

        Ok(next_state)
    }

    /// Applies a remote half-close (`Open -> HalfClosedRemote`, `HalfClosedLocal -> Closed`).
    pub fn close_remote(&mut self, stream_id: u32) -> Result<StreamState, MuxError> {
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(MuxError::StreamNotFound(stream_id))?;

        let next_state = match stream.state {
            StreamState::Open => StreamState::HalfClosedRemote,
            StreamState::HalfClosedLocal => StreamState::Closed,
            state => {
                return Err(MuxError::StreamClosed { stream_id, state });
            }
        };

        stream.state = next_state;
        Ok(next_state)
    }

    /// Abruptly resets `stream_id`, discarding unsent queued data and queuing an immediate
    /// `StreamClose` (`FLAG_RESET`) control frame.
    pub fn reset_stream(&mut self, stream_id: u32) -> Result<(), MuxError> {
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(MuxError::StreamNotFound(stream_id))?;

        if stream.state == StreamState::Reset {
            return Ok(());
        }

        stream.state = StreamState::Reset;
        stream.send_queue.clear();
        stream.queued_send_bytes = 0;
        stream.pending_fin = false;
        self.control_outbound
            .push_back(Frame::stream_close(stream_id, true));
        Ok(())
    }

    /// Removes terminal (`Closed` or `Reset`) streams that have no pending FIN or queued bytes.
    /// Returns the number of pruned streams.
    pub fn prune_terminal_streams(&mut self) -> usize {
        let before = self.streams.len();
        self.streams.retain(|_, s| {
            !(s.state.is_terminal() && s.send_queue.is_empty() && !s.pending_fin)
        });
        before - self.streams.len()
    }

    /// Polls the next outbound [`Frame`] according to strict priority (`Control > Interactive > Bulk`)
    /// with fair round-robin scheduling within each priority tier and flow-control enforcement.
    pub fn poll_outbound(&mut self) -> Option<Frame> {
        if let Some(ctrl) = self.control_outbound.pop_front() {
            return Some(ctrl);
        }

        for priority in [
            StreamPriority::Control,
            StreamPriority::Interactive,
            StreamPriority::Bulk,
        ] {
            if let Some(frame) = self.poll_tier(priority) {
                return Some(frame);
            }
        }

        None
    }

    /// Processes a decoded inbound [`Frame`] from the peer and updates stream state and windows.
    pub fn on_inbound_frame(&mut self, frame: Frame) -> Result<MuxEvent, MuxError> {
        let stream_id = frame.header.stream_id;
        match frame.header.kind {
            FrameKind::Heartbeat => Ok(MuxEvent::Heartbeat { stream_id }),
            FrameKind::Control => Ok(MuxEvent::Control {
                stream_id,
                payload: frame.payload,
            }),
            FrameKind::WindowUpdate => {
                if frame.payload.len() != 4 {
                    return Err(MuxError::InvalidPayload {
                        stream_id,
                        reason: "WindowUpdate payload must be exactly 4 bytes",
                    });
                }
                let increment = u32::from_be_bytes([
                    frame.payload[0],
                    frame.payload[1],
                    frame.payload[2],
                    frame.payload[3],
                ]);
                let new_send_window = self.grant_credits(stream_id, increment)?;
                Ok(MuxEvent::WindowUpdated {
                    stream_id,
                    increment,
                    new_send_window,
                })
            }
            FrameKind::StreamClose => {
                if frame.header.has_flag(frame_flags::FLAG_RESET) {
                    let stream = self
                        .streams
                        .get_mut(&stream_id)
                        .ok_or(MuxError::StreamNotFound(stream_id))?;
                    stream.state = StreamState::Reset;
                    stream.send_queue.clear();
                    stream.queued_send_bytes = 0;
                    stream.pending_fin = false;
                    Ok(MuxEvent::StreamReset { stream_id })
                } else {
                    let next = self.close_remote(stream_id)?;
                    match next {
                        StreamState::Closed => Ok(MuxEvent::StreamClosed { stream_id }),
                        _ => Ok(MuxEvent::StreamHalfClosedRemote { stream_id }),
                    }
                }
            }
            FrameKind::StreamData
            | FrameKind::PtyData
            | FrameKind::RpcRequest
            | FrameKind::RpcResponse => {
                let stream = self
                    .streams
                    .get_mut(&stream_id)
                    .ok_or(MuxError::StreamNotFound(stream_id))?;

                if !stream.state.can_recv() {
                    return Err(MuxError::StreamClosed {
                        stream_id,
                        state: stream.state,
                    });
                }

                let len = frame.payload.len();
                if len > stream.recv_window as usize {
                    return Err(MuxError::FlowControlViolation {
                        stream_id,
                        received: len,
                        available_window: stream.recv_window,
                    });
                }

                stream.recv_window -= len as u32;
                stream.bytes_received = stream.bytes_received.saturating_add(len as u64);

                if frame.header.has_flag(frame_flags::FLAG_END_STREAM) {
                    stream.state = match stream.state {
                        StreamState::Open => StreamState::HalfClosedRemote,
                        StreamState::HalfClosedLocal => StreamState::Closed,
                        other => other,
                    };
                }

                Ok(MuxEvent::Data {
                    stream_id,
                    payload: frame.payload,
                })
            }
        }
    }

    fn push_ready(&mut self, priority: StreamPriority, stream_id: u32) {
        match priority {
            StreamPriority::Control => self.ready_control.push_back(stream_id),
            StreamPriority::Interactive => self.ready_interactive.push_back(stream_id),
            StreamPriority::Bulk => self.ready_bulk.push_back(stream_id),
        }
    }

    fn pop_ready(&mut self, priority: StreamPriority) -> Option<u32> {
        match priority {
            StreamPriority::Control => self.ready_control.pop_front(),
            StreamPriority::Interactive => self.ready_interactive.pop_front(),
            StreamPriority::Bulk => self.ready_bulk.pop_front(),
        }
    }

    fn ready_len(&self, priority: StreamPriority) -> usize {
        match priority {
            StreamPriority::Control => self.ready_control.len(),
            StreamPriority::Interactive => self.ready_interactive.len(),
            StreamPriority::Bulk => self.ready_bulk.len(),
        }
    }

    fn poll_tier(&mut self, priority: StreamPriority) -> Option<Frame> {
        let attempts = self.ready_len(priority);
        let max_payload = self.config.max_frame_payload.max(1);

        for _ in 0..attempts {
            let stream_id = self.pop_ready(priority)?;
            let Some(stream) = self.streams.get_mut(&stream_id) else {
                continue;
            };

            if stream.state == StreamState::Reset {
                stream.in_ready_queue = false;
                continue;
            }

            if !stream.send_queue.is_empty() {
                if stream.send_window == 0 {
                    // Blocked on flow-control credits; grant_credits will re-schedule.
                    stream.in_ready_queue = false;
                    continue;
                }

                let max_chunk = (stream.send_window as usize).min(max_payload);
                let chunk = if let Some(front) = stream.send_queue.front_mut() {
                    if front.len() <= max_chunk {
                        stream.send_queue.pop_front().unwrap_or_default()
                    } else {
                        let rest = front.split_off(max_chunk);
                        std::mem::replace(front, rest)
                    }
                } else {
                    Vec::new()
                };

                let sent_len = chunk.len();
                stream.send_window -= sent_len as u32;
                stream.queued_send_bytes = stream.queued_send_bytes.saturating_sub(sent_len);
                stream.bytes_sent = stream.bytes_sent.saturating_add(sent_len as u64);

                let has_more_sendable = (!stream.send_queue.is_empty() && stream.send_window > 0)
                    || (stream.send_queue.is_empty() && stream.pending_fin);
                if !has_more_sendable {
                    stream.in_ready_queue = false;
                }
                if has_more_sendable {
                    self.push_ready(priority, stream_id);
                }

                return Some(Frame::new(
                    FrameKind::StreamData,
                    frame_flags::FLAG_NONE,
                    stream_id,
                    chunk,
                ));
            }

            if stream.pending_fin {
                stream.pending_fin = false;
                stream.in_ready_queue = false;
                return Some(Frame::stream_close(stream_id, false));
            }

            stream.in_ready_queue = false;
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn priority_dequeue_order_control_interactive_bulk() {
        let mut mux = StreamMux::with_default_config();
        let bulk = mux.open_stream(StreamPriority::Bulk).expect("bulk");
        let interactive = mux
            .open_stream(StreamPriority::Interactive)
            .expect("interactive");
        let control = mux.open_stream(StreamPriority::Control).expect("control");

        // Enqueue in reverse priority order to verify strict scheduling.
        mux.enqueue_send(bulk, b"bulk-1".to_vec()).expect("enqueue bulk");
        mux.enqueue_send(interactive, b"inter-1".to_vec())
            .expect("enqueue interactive");
        mux.enqueue_send(control, b"ctrl-1".to_vec())
            .expect("enqueue control");
        mux.enqueue_send(control, b"ctrl-2".to_vec())
            .expect("enqueue control 2");

        let f1 = mux.poll_outbound().expect("f1");
        let f2 = mux.poll_outbound().expect("f2");
        let f3 = mux.poll_outbound().expect("f3");
        let f4 = mux.poll_outbound().expect("f4");
        assert!(mux.poll_outbound().is_none());

        assert_eq!(f1.header.stream_id, control);
        assert_eq!(f1.payload, b"ctrl-1");
        assert_eq!(f2.header.stream_id, control);
        assert_eq!(f2.payload, b"ctrl-2");
        assert_eq!(f3.header.stream_id, interactive);
        assert_eq!(f3.payload, b"inter-1");
        assert_eq!(f4.header.stream_id, bulk);
        assert_eq!(f4.payload, b"bulk-1");
    }

    #[test]
    fn round_robin_fairness_within_same_priority() {
        let mut mux = StreamMux::with_default_config();
        let s1 = mux.open_stream(StreamPriority::Interactive).expect("s1");
        let s2 = mux.open_stream(StreamPriority::Interactive).expect("s2");

        mux.enqueue_send(s1, b"a1".to_vec()).expect("a1");
        mux.enqueue_send(s1, b"a2".to_vec()).expect("a2");
        mux.enqueue_send(s2, b"b1".to_vec()).expect("b1");
        mux.enqueue_send(s2, b"b2".to_vec()).expect("b2");

        let seq: Vec<(u32, Vec<u8>)> = std::iter::from_fn(|| mux.poll_outbound())
            .map(|f| (f.header.stream_id, f.payload))
            .collect();

        assert_eq!(
            seq,
            vec![
                (s1, b"a1".to_vec()),
                (s2, b"b1".to_vec()),
                (s1, b"a2".to_vec()),
                (s2, b"b2".to_vec()),
            ]
        );
    }

    #[test]
    fn credit_window_flow_control_and_replenishment() {
        let config = MuxConfig {
            initial_send_window: 10,
            initial_recv_window: 12,
            max_window_size: 1024,
            max_send_queue_bytes: 1024,
            max_send_queue_chunks: 16,
            max_frame_payload: 64,
            max_open_streams: 16,
        };
        let mut mux = StreamMux::new(config);
        let s1 = mux.open_stream(StreamPriority::Interactive).expect("s1");
        let s2 = mux.open_stream(StreamPriority::Bulk).expect("s2");

        // Enqueue 16 bytes on s1 (window is only 10) and 4 bytes on s2.
        mux.enqueue_send(s1, b"0123456789abcdef".to_vec())
            .expect("enqueue s1");
        mux.enqueue_send(s2, b"bulk".to_vec()).expect("enqueue s2");

        // First frame from s1 is capped at 10 bytes, exhausting its send_window.
        let first = mux.poll_outbound().expect("first");
        assert_eq!(first.header.stream_id, s1);
        assert_eq!(first.payload, b"0123456789");
        assert_eq!(mux.send_window(s1), Some(0));

        // s1 is blocked on window == 0, so lower-priority s2 makes progress without HoL blocking.
        let second = mux.poll_outbound().expect("second");
        assert_eq!(second.header.stream_id, s2);
        assert_eq!(second.payload, b"bulk");

        // Nothing left sendable until credits are granted to s1.
        assert!(mux.poll_outbound().is_none());

        // Grant 6 credits to s1 -> remaining 6 bytes flush immediately.
        let new_win = mux.grant_credits(s1, 6).expect("grant credits");
        assert_eq!(new_win, 6);
        let third = mux.poll_outbound().expect("third");
        assert_eq!(third.header.stream_id, s1);
        assert_eq!(third.payload, b"abcdef");
        assert_eq!(mux.send_window(s1), Some(0));

        // Inbound flow-control enforcement and replenishment.
        let inbound_ok = Frame::new(FrameKind::StreamData, frame_flags::FLAG_NONE, s1, vec![1; 10]);
        assert!(matches!(
            mux.on_inbound_frame(inbound_ok),
            Ok(MuxEvent::Data { stream_id, .. }) if stream_id == s1
        ));
        assert_eq!(mux.recv_window(s1), Some(2));

        // Exceeding remaining recv_window (2) must fail with FlowControlViolation.
        let inbound_too_big =
            Frame::new(FrameKind::StreamData, frame_flags::FLAG_NONE, s1, vec![2; 5]);
        assert_eq!(
            mux.on_inbound_frame(inbound_too_big),
            Err(MuxError::FlowControlViolation {
                stream_id: s1,
                received: 5,
                available_window: 2
            })
        );

        // Replenishing recv_window emits a WindowUpdate control frame.
        assert_eq!(mux.replenish_recv_window(s1, 10), Ok(12));
        let wu = mux.poll_outbound().expect("window update frame");
        assert_eq!(wu.header.kind, FrameKind::WindowUpdate);
        assert_eq!(wu.header.stream_id, s1);
        assert_eq!(wu.payload, 10u32.to_be_bytes().to_vec());
    }

    #[test]
    fn half_close_and_reset_lifecycle() {
        let mut mux = StreamMux::with_default_config();
        let s1 = mux.open_stream(StreamPriority::Interactive).expect("s1");

        // Local queues data, then half-closes locally: data flushes before FIN.
        mux.enqueue_send(s1, b"final-bytes".to_vec()).expect("enqueue");
        assert_eq!(mux.close_local(s1), Ok(StreamState::HalfClosedLocal));

        // Further local sends must be rejected.
        assert_eq!(
            mux.enqueue_send(s1, b"nope".to_vec()),
            Err(MuxError::StreamClosed {
                stream_id: s1,
                state: StreamState::HalfClosedLocal
            })
        );

        let data_frame = mux.poll_outbound().expect("data before fin");
        assert_eq!(data_frame.header.kind, FrameKind::StreamData);
        assert_eq!(data_frame.payload, b"final-bytes");

        let fin_frame = mux.poll_outbound().expect("fin frame");
        assert_eq!(fin_frame.header.kind, FrameKind::StreamClose);
        assert!(fin_frame.header.has_flag(frame_flags::FLAG_END_STREAM));
        assert!(!fin_frame.header.has_flag(frame_flags::FLAG_RESET));

        // While HalfClosedLocal, inbound data is still accepted.
        let inbound = Frame::new(FrameKind::StreamData, frame_flags::FLAG_NONE, s1, b"reply".to_vec());
        assert!(mux.on_inbound_frame(inbound).is_ok());

        // Remote FIN transitions HalfClosedLocal -> Closed.
        let remote_fin = Frame::stream_close(s1, false);
        assert_eq!(
            mux.on_inbound_frame(remote_fin),
            Ok(MuxEvent::StreamClosed { stream_id: s1 })
        );
        assert_eq!(mux.stream_state(s1), Some(StreamState::Closed));

        // Reset lifecycle: drops queued bytes and emits immediate RST control frame.
        let s2 = mux.open_stream(StreamPriority::Bulk).expect("s2");
        mux.enqueue_send(s2, b"discard-me".to_vec()).expect("enqueue s2");
        mux.reset_stream(s2).expect("reset s2");
        assert_eq!(mux.stream_state(s2), Some(StreamState::Reset));
        assert_eq!(mux.stream_info(s2).expect("info").queued_send_bytes, 0);

        let rst = mux.poll_outbound().expect("rst frame");
        assert_eq!(rst.header.kind, FrameKind::StreamClose);
        assert_eq!(rst.header.stream_id, s2);
        assert!(rst.header.has_flag(frame_flags::FLAG_RESET));
        assert!(mux.poll_outbound().is_none());

        // Pruning removes both terminal streams.
        assert_eq!(mux.prune_terminal_streams(), 2);
        assert_eq!(mux.total_stream_count(), 0);
    }

    #[test]
    fn enforces_bounded_send_queue_and_max_streams() {
        let config = MuxConfig {
            max_send_queue_bytes: 16,
            max_send_queue_chunks: 2,
            max_open_streams: 2,
            ..MuxConfig::default()
        };
        let mut mux = StreamMux::new(config);
        let s1 = mux.open_stream(StreamPriority::Interactive).expect("s1");
        let _s2 = mux.open_stream(StreamPriority::Bulk).expect("s2");

        // Third concurrent stream rejected.
        assert_eq!(
            mux.open_stream(StreamPriority::Control),
            Err(MuxError::MaxStreamsReached { max: 2 })
        );

        // Byte limit rejected.
        mux.enqueue_send(s1, vec![0u8; 10]).expect("10 bytes");
        assert_eq!(
            mux.enqueue_send(s1, vec![0u8; 7]),
            Err(MuxError::SendQueueFull {
                stream_id: s1,
                queued_bytes: 10,
                limit_bytes: 16
            })
        );

        // Chunk limit rejected.
        mux.enqueue_send(s1, vec![0u8; 2]).expect("2 bytes");
        assert_eq!(
            mux.enqueue_send(s1, vec![0u8; 1]),
            Err(MuxError::SendQueueChunkLimit {
                stream_id: s1,
                queued_chunks: 2,
                limit_chunks: 2
            })
        );
    }
}
