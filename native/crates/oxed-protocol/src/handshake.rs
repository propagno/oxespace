//! Daemon protocol handshake and authentication challenge-response state machine.
//!
//! Enforces:
//! - Inclusive protocol version compatibility range (`min_version..=max_version`)
//! - Constant-time token and challenge-proof verification via [`crate::tokens_equal`]
//! - Bounded sliding-window replay-nonce protection ([`NonceWindow`])
//! - Consecutive failed-attempt tracking with permanent [`HandshakeState::LockedOut`]
//! - Bidirectional feature flag negotiation ([`handshake_features`])

use std::collections::{HashSet, VecDeque};
use std::fmt;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{tokens_equal, PTY_DAEMON_PROTOCOL_VERSION};

/// Bitmask constants for negotiated daemon protocol features.
pub mod handshake_features {
    /// No optional features enabled.
    pub const NONE: u32 = 0;
    /// Length-prefixed binary framed wire codec (`crate::codec`).
    pub const BINARY_FRAMING: u32 = 1 << 0;
    /// Virtual stream multiplexing (`crate::mux`).
    pub const STREAM_MUX: u32 = 1 << 1;
    /// LZ77/RLE block payload compression (`crate::rle_lz`).
    pub const LZ_COMPRESSION: u32 = 1 << 2;
    /// Two-step SHA-256 challenge-response authentication.
    pub const CHALLENGE_AUTH: u32 = 1 << 3;
    /// Credit-based per-stream flow control window updates.
    pub const FLOW_CONTROL: u32 = 1 << 4;
    /// All standard features supported by this build.
    pub const ALL_STANDARD: u32 =
        BINARY_FRAMING | STREAM_MUX | LZ_COMPRESSION | CHALLENGE_AUTH | FLOW_CONTROL;
}

/// Bounded FIFO sliding window of recently observed client nonces to prevent replay attacks.
#[derive(Debug, Clone)]
pub struct NonceWindow {
    capacity: usize,
    order: VecDeque<String>,
    seen: HashSet<String>,
}

impl NonceWindow {
    /// Creates a new replay-protection window holding up to `capacity` nonces.
    ///
    /// A `capacity` of `0` disables nonce retention (no nonces are remembered).
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            order: VecDeque::with_capacity(capacity.min(1024)),
            seen: HashSet::with_capacity(capacity.min(1024)),
        }
    }

    /// Returns `true` if `nonce` is currently present in the window.
    pub fn contains(&self, nonce: &str) -> bool {
        self.seen.contains(nonce)
    }

    /// Returns the number of nonces currently tracked in the window.
    pub fn len(&self) -> usize {
        self.seen.len()
    }

    /// Returns `true` if the window contains no nonces.
    pub fn is_empty(&self) -> bool {
        self.seen.is_empty()
    }

    /// Returns the configured maximum capacity of the window.
    pub fn capacity(&self) -> usize {
        self.capacity
    }

    /// Records `nonce` if not already present, evicting the oldest entry when full.
    ///
    /// Returns `true` if `nonce` was fresh and accepted, or `false` if it was a replay.
    pub fn record(&mut self, nonce: &str) -> bool {
        if self.seen.contains(nonce) {
            return false;
        }
        if self.capacity == 0 {
            return true;
        }
        if self.order.len() >= self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.seen.remove(&oldest);
            }
        }
        let owned = nonce.to_string();
        self.order.push_back(owned.clone());
        self.seen.insert(owned);
        true
    }
}

/// Server-side authentication and protocol negotiation policy for [`HandshakeFsm`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthPolicy {
    /// Minimum accepted protocol version (inclusive).
    pub min_version: u32,
    /// Maximum accepted protocol version (inclusive).
    pub max_version: u32,
    /// Expected shared secret token (verified in constant time via [`crate::tokens_equal`]).
    pub expected_token: String,
    /// Maximum consecutive failed authentication attempts before permanent lockout.
    pub max_auth_attempts: u32,
    /// Maximum number of recent nonces retained in the replay-protection window.
    pub nonce_window_size: usize,
    /// Minimum required byte length of `ClientHello::client_nonce` when nonces are required.
    pub min_nonce_len: usize,
    /// Whether `ClientHello::client_nonce` must be non-empty and meet `min_nonce_len`.
    pub require_nonce: bool,
    /// Whether the handshake must complete a two-step challenge-response before authenticating.
    pub require_challenge_response: bool,
    /// Bitmask of features supported by the daemon ([`handshake_features`]).
    pub supported_features: u32,
    /// Bitmask of features the daemon mandates the client to support.
    pub required_features: u32,
}

impl AuthPolicy {
    /// Constructs a policy with secure defaults for `expected_token`.
    pub fn new(expected_token: impl Into<String>) -> Self {
        Self {
            min_version: PTY_DAEMON_PROTOCOL_VERSION,
            max_version: PTY_DAEMON_PROTOCOL_VERSION,
            expected_token: expected_token.into(),
            max_auth_attempts: 5,
            nonce_window_size: 1024,
            min_nonce_len: 8,
            require_nonce: true,
            require_challenge_response: false,
            supported_features: handshake_features::ALL_STANDARD,
            required_features: handshake_features::NONE,
        }
    }

    /// Sets the inclusive supported protocol version range.
    pub fn with_version_range(mut self, min_version: u32, max_version: u32) -> Self {
        self.min_version = min_version;
        self.max_version = max_version;
        self
    }

    /// Sets the maximum consecutive failed authentication attempts before lockout.
    pub fn with_max_auth_attempts(mut self, max_auth_attempts: u32) -> Self {
        self.max_auth_attempts = max_auth_attempts;
        self
    }

    /// Sets the replay-nonce sliding window capacity.
    pub fn with_nonce_window(mut self, nonce_window_size: usize) -> Self {
        self.nonce_window_size = nonce_window_size;
        self
    }

    /// Enables or disables mandatory challenge-response verification.
    pub fn with_challenge_response(mut self, require: bool) -> Self {
        self.require_challenge_response = require;
        self
    }

    /// Configures supported and required feature bitmasks.
    pub fn with_features(mut self, supported: u32, required: u32) -> Self {
        self.supported_features = supported;
        self.required_features = required;
        self
    }

    /// Validates internal policy invariants.
    pub fn validate(&self) -> Result<(), HandshakeError> {
        if self.expected_token.is_empty() {
            return Err(HandshakeError::InvalidPolicy(
                "expected_token must not be empty".into(),
            ));
        }
        if self.min_version == 0 || self.min_version > self.max_version {
            return Err(HandshakeError::InvalidPolicy(format!(
                "invalid version range {}..={}",
                self.min_version, self.max_version
            )));
        }
        if self.max_auth_attempts == 0 {
            return Err(HandshakeError::InvalidPolicy(
                "max_auth_attempts must be at least 1".into(),
            ));
        }
        if (self.required_features & !self.supported_features) != 0 {
            return Err(HandshakeError::InvalidPolicy(
                "required_features must be a subset of supported_features".into(),
            ));
        }
        Ok(())
    }
}

/// Initial handshake message sent by a client to the daemon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientHello {
    /// Protocol version proposed by the client.
    pub protocol_version: u32,
    /// Shared daemon authentication token.
    pub token: String,
    /// Unique per-handshake client nonce for replay protection and challenge derivation.
    pub client_nonce: String,
    /// Optional human-readable client identifier (e.g. `"oxespace-desktop"`).
    #[serde(default)]
    pub client_id: String,
    /// Optional features the client would like to enable ([`handshake_features`]).
    #[serde(default)]
    pub requested_features: u32,
    /// Features the client requires; handshake fails if the daemon does not support all of them.
    #[serde(default)]
    pub required_features: u32,
}

/// Server challenge issued during two-step challenge-response authentication.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerChallenge {
    pub negotiated_version: u32,
    pub negotiated_features: u32,
    pub client_nonce: String,
    pub server_nonce: String,
}

/// Client proof answering a [`ServerChallenge`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientAuthResponse {
    pub client_nonce: String,
    pub server_nonce: String,
    /// Lowercase hex SHA-256 proof computed by [`compute_challenge_response`].
    pub proof_hex: String,
}

/// Successful handshake completion message returned by the daemon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerWelcome {
    pub negotiated_version: u32,
    pub negotiated_features: u32,
    /// Deterministic 16-hex-char session fingerprint derived from version and nonces.
    pub session_fingerprint: String,
    /// Server nonce associated with this authenticated session (empty for single-step hello).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub server_nonce: String,
}

/// Lifecycle state of [`HandshakeFsm`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandshakeState {
    /// Waiting for an initial [`ClientHello`].
    AwaitingHello,
    /// [`ClientHello`] validated; awaiting [`ClientAuthResponse`] for the issued challenge.
    AwaitingChallengeResponse { challenge: ServerChallenge },
    /// Peer has completed authentication and protocol negotiation.
    Authenticated { welcome: ServerWelcome },
    /// Peer exceeded `max_auth_attempts` and is permanently locked out.
    LockedOut { attempts: u32 },
}

impl HandshakeState {
    /// Returns `true` when the handshake has succeeded.
    #[inline]
    pub fn is_authenticated(&self) -> bool {
        matches!(self, Self::Authenticated { .. })
    }

    /// Returns `true` when the state machine is permanently locked out.
    #[inline]
    pub fn is_locked_out(&self) -> bool {
        matches!(self, Self::LockedOut { .. })
    }

    /// Returns the negotiated protocol version once established.
    pub fn negotiated_version(&self) -> Option<u32> {
        match self {
            Self::AwaitingChallengeResponse { challenge } => Some(challenge.negotiated_version),
            Self::Authenticated { welcome } => Some(welcome.negotiated_version),
            Self::AwaitingHello | Self::LockedOut { .. } => None,
        }
    }

    /// Returns the negotiated feature bitmask once established.
    pub fn negotiated_features(&self) -> Option<u32> {
        match self {
            Self::AwaitingChallengeResponse { challenge } => Some(challenge.negotiated_features),
            Self::Authenticated { welcome } => Some(welcome.negotiated_features),
            Self::AwaitingHello | Self::LockedOut { .. } => None,
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::AwaitingHello => "AwaitingHello",
            Self::AwaitingChallengeResponse { .. } => "AwaitingChallengeResponse",
            Self::Authenticated { .. } => "Authenticated",
            Self::LockedOut { .. } => "LockedOut",
        }
    }
}

/// Errors returned by [`HandshakeFsm`] and [`AuthPolicy::validate`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandshakeError {
    /// Policy configuration violated an invariant.
    InvalidPolicy(String),
    /// Operation is not valid in the current [`HandshakeState`].
    InvalidState {
        expected: &'static str,
        actual: &'static str,
    },
    /// Client protocol version lies outside `min_version..=max_version`.
    UnsupportedVersion {
        client_version: u32,
        min_version: u32,
        max_version: u32,
    },
    /// One or more required features could not be negotiated.
    MissingRequiredFeatures { missing_mask: u32 },
    /// Client or server nonce failed format/length validation.
    InvalidNonce { reason: &'static str },
    /// Client nonce was already observed inside the replay-protection window.
    NonceReplayed { nonce: String },
    /// Shared authentication token did not match (checked in constant time).
    InvalidToken,
    /// Two-step challenge-response is required by policy.
    ChallengeRequired,
    /// Challenge response nonces did not match the active [`ServerChallenge`].
    ChallengeNonceMismatch,
    /// Challenge proof digest did not match the expected SHA-256 response.
    InvalidChallengeProof,
    /// Maximum failed authentication attempts reached; peer is locked out.
    LockedOut { attempts: u32, max_attempts: u32 },
}

impl fmt::Display for HandshakeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPolicy(msg) => write!(f, "invalid auth policy: {msg}"),
            Self::InvalidState { expected, actual } => {
                write!(
                    f,
                    "invalid handshake state: expected {expected}, currently {actual}"
                )
            }
            Self::UnsupportedVersion {
                client_version,
                min_version,
                max_version,
            } => write!(
                f,
                "unsupported protocol version {client_version} (supported range: {min_version}..={max_version})"
            ),
            Self::MissingRequiredFeatures { missing_mask } => {
                write!(
                    f,
                    "missing required protocol features (bitmask 0x{missing_mask:08x})"
                )
            }
            Self::InvalidNonce { reason } => write!(f, "invalid handshake nonce: {reason}"),
            Self::NonceReplayed { nonce } => write!(f, "replayed handshake nonce: {nonce}"),
            Self::InvalidToken => write!(f, "invalid daemon authentication token"),
            Self::ChallengeRequired => {
                write!(f, "challenge-response handshake is required by auth policy")
            }
            Self::ChallengeNonceMismatch => {
                write!(f, "challenge response nonces do not match active challenge")
            }
            Self::InvalidChallengeProof => {
                write!(f, "invalid challenge-response authentication proof")
            }
            Self::LockedOut {
                attempts,
                max_attempts,
            } => write!(
                f,
                "handshake locked out after {attempts}/{max_attempts} failed authentication attempts"
            ),
        }
    }
}

impl std::error::Error for HandshakeError {}

/// Computes the deterministic lowercase-hex SHA-256 proof for a challenge-response exchange.
pub fn compute_challenge_response(token: &str, client_nonce: &str, server_nonce: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"oxed-auth-v1\0");
    hasher.update(token.as_bytes());
    hasher.update(b"\0");
    hasher.update(client_nonce.as_bytes());
    hasher.update(b"\0");
    hasher.update(server_nonce.as_bytes());
    hex::encode(hasher.finalize())
}

fn compute_session_fingerprint(
    negotiated_version: u32,
    negotiated_features: u32,
    client_nonce: &str,
    server_nonce: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"oxed-session-v1\0");
    hasher.update(negotiated_version.to_be_bytes());
    hasher.update(negotiated_features.to_be_bytes());
    hasher.update(client_nonce.as_bytes());
    hasher.update(b"\0");
    hasher.update(server_nonce.as_bytes());
    hex::encode(hasher.finalize())[..16].to_string()
}

/// Finite state machine driving daemon protocol version negotiation, feature negotiation,
/// replay-nonce tracking, constant-time token auth, and attempt lockout.
#[derive(Debug, Clone)]
pub struct HandshakeFsm {
    policy: AuthPolicy,
    state: HandshakeState,
    failed_attempts: u32,
    nonces: NonceWindow,
}

impl HandshakeFsm {
    /// Creates a new handshake state machine after validating `policy`.
    pub fn new(policy: AuthPolicy) -> Result<Self, HandshakeError> {
        policy.validate()?;
        let window_size = policy.nonce_window_size;
        Ok(Self {
            policy,
            state: HandshakeState::AwaitingHello,
            failed_attempts: 0,
            nonces: NonceWindow::new(window_size),
        })
    }

    /// Returns the current [`HandshakeState`].
    pub fn state(&self) -> &HandshakeState {
        &self.state
    }

    /// Returns the active [`AuthPolicy`].
    pub fn policy(&self) -> &AuthPolicy {
        &self.policy
    }

    /// Returns the number of consecutive failed authentication attempts recorded so far.
    pub fn failed_attempts(&self) -> u32 {
        self.failed_attempts
    }

    /// Returns how many authentication failures remain before lockout.
    pub fn remaining_attempts(&self) -> u32 {
        self.policy
            .max_auth_attempts
            .saturating_sub(self.failed_attempts)
    }

    /// Returns the number of nonces currently held in the replay-protection window.
    pub fn seen_nonce_count(&self) -> usize {
        self.nonces.len()
    }

    /// Returns `true` if `nonce` is currently tracked in the replay-protection window.
    pub fn is_nonce_seen(&self, nonce: &str) -> bool {
        self.nonces.contains(nonce)
    }

    /// Resets the state to [`HandshakeState::AwaitingHello`] for a new session on the same
    /// FSM while preserving the replay-nonce window and lockout state.
    pub fn reset_for_rehandshake(&mut self) -> Result<(), HandshakeError> {
        self.ensure_not_locked_out()?;
        self.state = HandshakeState::AwaitingHello;
        Ok(())
    }

    /// Processes a single-roundtrip [`ClientHello`] and transitions directly to
    /// [`HandshakeState::Authenticated`] on success.
    ///
    /// Returns [`HandshakeError::ChallengeRequired`] if `policy.require_challenge_response` is `true`.
    pub fn handle_client_hello(
        &mut self,
        hello: &ClientHello,
    ) -> Result<ServerWelcome, HandshakeError> {
        self.ensure_not_locked_out()?;
        if !matches!(self.state, HandshakeState::AwaitingHello) {
            return Err(HandshakeError::InvalidState {
                expected: "AwaitingHello",
                actual: self.state.label(),
            });
        }
        if self.policy.require_challenge_response {
            return Err(HandshakeError::ChallengeRequired);
        }

        let (negotiated_version, negotiated_features) = self.validate_hello(hello)?;

        if !hello.client_nonce.is_empty() {
            self.nonces.record(&hello.client_nonce);
        }

        self.failed_attempts = 0;
        let welcome = ServerWelcome {
            negotiated_version,
            negotiated_features,
            session_fingerprint: compute_session_fingerprint(
                negotiated_version,
                negotiated_features,
                &hello.client_nonce,
                "",
            ),
            server_nonce: String::new(),
        };
        self.state = HandshakeState::Authenticated {
            welcome: welcome.clone(),
        };
        Ok(welcome)
    }

    /// Step 1 of two-step challenge-response authentication: validates [`ClientHello`] and
    /// issues a [`ServerChallenge`] bound to `server_nonce`.
    pub fn begin_challenge_handshake(
        &mut self,
        hello: &ClientHello,
        server_nonce: impl Into<String>,
    ) -> Result<ServerChallenge, HandshakeError> {
        self.ensure_not_locked_out()?;
        if !matches!(self.state, HandshakeState::AwaitingHello) {
            return Err(HandshakeError::InvalidState {
                expected: "AwaitingHello",
                actual: self.state.label(),
            });
        }

        let server_nonce = server_nonce.into();
        if server_nonce.len() < self.policy.min_nonce_len.max(1)
            || !server_nonce.bytes().all(is_valid_nonce_byte)
        {
            return Err(HandshakeError::InvalidNonce {
                reason: "server_nonce is empty, too short, or contains invalid characters",
            });
        }

        let (negotiated_version, negotiated_features) = self.validate_hello(hello)?;

        if !hello.client_nonce.is_empty() {
            self.nonces.record(&hello.client_nonce);
        }

        let challenge = ServerChallenge {
            negotiated_version,
            negotiated_features,
            client_nonce: hello.client_nonce.clone(),
            server_nonce,
        };
        self.state = HandshakeState::AwaitingChallengeResponse {
            challenge: challenge.clone(),
        };
        Ok(challenge)
    }

    /// Step 2 of two-step challenge-response authentication: verifies [`ClientAuthResponse`]
    /// in constant time and transitions to [`HandshakeState::Authenticated`].
    pub fn verify_challenge_response(
        &mut self,
        response: &ClientAuthResponse,
    ) -> Result<ServerWelcome, HandshakeError> {
        self.ensure_not_locked_out()?;

        let challenge = match &self.state {
            HandshakeState::AwaitingChallengeResponse { challenge } => challenge.clone(),
            other => {
                return Err(HandshakeError::InvalidState {
                    expected: "AwaitingChallengeResponse",
                    actual: other.label(),
                });
            }
        };

        if response.client_nonce != challenge.client_nonce
            || response.server_nonce != challenge.server_nonce
        {
            self.state = HandshakeState::AwaitingHello;
            return Err(self.record_auth_failure(HandshakeError::ChallengeNonceMismatch));
        }

        let expected_proof = compute_challenge_response(
            &self.policy.expected_token,
            &challenge.client_nonce,
            &challenge.server_nonce,
        );

        if !tokens_equal(&expected_proof, &response.proof_hex) {
            self.state = HandshakeState::AwaitingHello;
            return Err(self.record_auth_failure(HandshakeError::InvalidChallengeProof));
        }

        self.failed_attempts = 0;
        let welcome = ServerWelcome {
            negotiated_version: challenge.negotiated_version,
            negotiated_features: challenge.negotiated_features,
            session_fingerprint: compute_session_fingerprint(
                challenge.negotiated_version,
                challenge.negotiated_features,
                &challenge.client_nonce,
                &challenge.server_nonce,
            ),
            server_nonce: challenge.server_nonce,
        };
        self.state = HandshakeState::Authenticated {
            welcome: welcome.clone(),
        };
        Ok(welcome)
    }

    fn ensure_not_locked_out(&self) -> Result<(), HandshakeError> {
        if let HandshakeState::LockedOut { attempts } = self.state {
            return Err(HandshakeError::LockedOut {
                attempts,
                max_attempts: self.policy.max_auth_attempts,
            });
        }
        Ok(())
    }

    fn validate_hello(&mut self, hello: &ClientHello) -> Result<(u32, u32), HandshakeError> {
        // 1. Protocol version range check.
        if hello.protocol_version < self.policy.min_version
            || hello.protocol_version > self.policy.max_version
        {
            return Err(HandshakeError::UnsupportedVersion {
                client_version: hello.protocol_version,
                min_version: self.policy.min_version,
                max_version: self.policy.max_version,
            });
        }

        // 2. Bidirectional feature negotiation.
        let missing_on_server = hello.required_features & !self.policy.supported_features;
        if missing_on_server != 0 {
            return Err(HandshakeError::MissingRequiredFeatures {
                missing_mask: missing_on_server,
            });
        }

        let client_offered = hello.requested_features | hello.required_features;
        let negotiated_features = client_offered & self.policy.supported_features;
        let missing_on_client = self.policy.required_features & !negotiated_features;
        if missing_on_client != 0 {
            return Err(HandshakeError::MissingRequiredFeatures {
                missing_mask: missing_on_client,
            });
        }

        // 3. Nonce format and replay-window validation.
        if self.policy.require_nonce {
            if hello.client_nonce.len() < self.policy.min_nonce_len {
                return Err(self.record_auth_failure(HandshakeError::InvalidNonce {
                    reason: "client_nonce is shorter than min_nonce_len",
                }));
            }
            if !hello.client_nonce.bytes().all(is_valid_nonce_byte) {
                return Err(self.record_auth_failure(HandshakeError::InvalidNonce {
                    reason: "client_nonce contains disallowed characters",
                }));
            }
        } else if !hello.client_nonce.is_empty()
            && !hello.client_nonce.bytes().all(is_valid_nonce_byte)
        {
            return Err(self.record_auth_failure(HandshakeError::InvalidNonce {
                reason: "client_nonce contains disallowed characters",
            }));
        }

        if !hello.client_nonce.is_empty() && self.nonces.contains(&hello.client_nonce) {
            return Err(self.record_auth_failure(HandshakeError::NonceReplayed {
                nonce: hello.client_nonce.clone(),
            }));
        }

        // 4. Constant-time shared token verification.
        if !tokens_equal(&self.policy.expected_token, &hello.token) {
            return Err(self.record_auth_failure(HandshakeError::InvalidToken));
        }

        Ok((hello.protocol_version, negotiated_features))
    }

    fn record_auth_failure(&mut self, cause: HandshakeError) -> HandshakeError {
        self.failed_attempts = self.failed_attempts.saturating_add(1);
        if self.failed_attempts >= self.policy.max_auth_attempts {
            self.state = HandshakeState::LockedOut {
                attempts: self.failed_attempts,
            };
            HandshakeError::LockedOut {
                attempts: self.failed_attempts,
                max_attempts: self.policy.max_auth_attempts,
            }
        } else {
            cause
        }
    }
}

#[inline]
fn is_valid_nonce_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_hello(version: u32, token: &str, nonce: &str) -> ClientHello {
        ClientHello {
            protocol_version: version,
            token: token.to_string(),
            client_nonce: nonce.to_string(),
            client_id: "oxespace-test-client".to_string(),
            requested_features: handshake_features::BINARY_FRAMING
                | handshake_features::LZ_COMPRESSION
                | handshake_features::STREAM_MUX,
            required_features: handshake_features::BINARY_FRAMING,
        }
    }

    #[test]
    fn valid_single_step_handshake_and_feature_negotiation() {
        let policy = AuthPolicy::new("s3cr3t-daemon-token-99")
            .with_version_range(1, 3)
            .with_features(
                handshake_features::BINARY_FRAMING | handshake_features::LZ_COMPRESSION,
                handshake_features::BINARY_FRAMING,
            );

        let mut fsm = HandshakeFsm::new(policy).expect("valid policy");
        assert_eq!(fsm.state(), &HandshakeState::AwaitingHello);

        let hello = sample_hello(2, "s3cr3t-daemon-token-99", "nonce-alpha-0001");
        let welcome = fsm.handle_client_hello(&hello).expect("handshake succeeds");

        assert_eq!(welcome.negotiated_version, 2);
        // STREAM_MUX was requested by client but not supported by daemon, so masked out.
        assert_eq!(
            welcome.negotiated_features,
            handshake_features::BINARY_FRAMING | handshake_features::LZ_COMPRESSION
        );
        assert_eq!(welcome.session_fingerprint.len(), 16);
        assert!(fsm.state().is_authenticated());
        assert_eq!(fsm.state().negotiated_version(), Some(2));
        assert!(fsm.is_nonce_seen("nonce-alpha-0001"));
        assert_eq!(fsm.failed_attempts(), 0);
    }

    #[test]
    fn valid_two_step_challenge_response_handshake() {
        let secret = "top-secret-oxed-token";
        let policy = AuthPolicy::new(secret).with_challenge_response(true);
        let mut fsm = HandshakeFsm::new(policy).expect("valid policy");

        let hello = sample_hello(1, secret, "client-nonce-12345");

        // Direct single-step hello must be rejected when challenge-response is required.
        assert_eq!(
            fsm.handle_client_hello(&hello),
            Err(HandshakeError::ChallengeRequired)
        );

        let challenge = fsm
            .begin_challenge_handshake(&hello, "server-nonce-98765")
            .expect("challenge issued");
        assert_eq!(challenge.negotiated_version, 1);
        assert_eq!(challenge.client_nonce, "client-nonce-12345");
        assert_eq!(challenge.server_nonce, "server-nonce-98765");

        let proof_hex =
            compute_challenge_response(secret, &challenge.client_nonce, &challenge.server_nonce);
        let response = ClientAuthResponse {
            client_nonce: challenge.client_nonce,
            server_nonce: challenge.server_nonce,
            proof_hex,
        };

        let welcome = fsm
            .verify_challenge_response(&response)
            .expect("challenge proof verified");
        assert!(fsm.state().is_authenticated());
        assert_eq!(welcome.server_nonce, "server-nonce-98765");
        assert_eq!(welcome.session_fingerprint.len(), 16);
    }

    #[test]
    fn rejects_protocol_version_mismatch() {
        let policy = AuthPolicy::new("valid-token").with_version_range(2, 4);
        let mut fsm = HandshakeFsm::new(policy).expect("valid policy");

        let too_old = sample_hello(1, "valid-token", "nonce-ver-0001");
        assert_eq!(
            fsm.handle_client_hello(&too_old),
            Err(HandshakeError::UnsupportedVersion {
                client_version: 1,
                min_version: 2,
                max_version: 4,
            })
        );

        let too_new = sample_hello(5, "valid-token", "nonce-ver-0002");
        assert_eq!(
            fsm.handle_client_hello(&too_new),
            Err(HandshakeError::UnsupportedVersion {
                client_version: 5,
                min_version: 2,
                max_version: 4,
            })
        );

        // Version mismatch should not consume auth attempts; valid version still succeeds.
        assert_eq!(fsm.failed_attempts(), 0);
        let ok_hello = sample_hello(3, "valid-token", "nonce-ver-0003");
        let welcome = fsm.handle_client_hello(&ok_hello).expect("version 3 valid");
        assert_eq!(welcome.negotiated_version, 3);
    }

    #[test]
    fn rejects_replayed_nonce_and_enforces_sliding_window() {
        let policy = AuthPolicy::new("valid-token")
            .with_nonce_window(2)
            .with_max_auth_attempts(5);
        let mut fsm = HandshakeFsm::new(policy).expect("valid policy");

        // First handshake succeeds with nonce-1.
        fsm.handle_client_hello(&sample_hello(1, "valid-token", "nonce-0001"))
            .expect("first handshake");
        fsm.reset_for_rehandshake().expect("reset");

        // Replaying nonce-1 must be rejected.
        let err = fsm
            .handle_client_hello(&sample_hello(1, "valid-token", "nonce-0001"))
            .expect_err("replay must fail");
        assert_eq!(
            err,
            HandshakeError::NonceReplayed {
                nonce: "nonce-0001".to_string(),
            }
        );
        assert_eq!(fsm.failed_attempts(), 1);

        // Fresh nonce-2 and nonce-3 fill and advance the 2-slot sliding window, evicting nonce-1.
        fsm.handle_client_hello(&sample_hello(1, "valid-token", "nonce-0002"))
            .expect("nonce-2");
        fsm.reset_for_rehandshake().expect("reset");
        fsm.handle_client_hello(&sample_hello(1, "valid-token", "nonce-0003"))
            .expect("nonce-3");
        fsm.reset_for_rehandshake().expect("reset");

        assert_eq!(fsm.seen_nonce_count(), 2);
        assert!(!fsm.is_nonce_seen("nonce-0001"));
        assert!(fsm.is_nonce_seen("nonce-0002"));
        assert!(fsm.is_nonce_seen("nonce-0003"));
    }

    #[test]
    fn locks_out_after_max_failed_auth_attempts() {
        let policy = AuthPolicy::new("correct-token").with_max_auth_attempts(3);
        let mut fsm = HandshakeFsm::new(policy).expect("valid policy");

        assert_eq!(
            fsm.handle_client_hello(&sample_hello(1, "wrong-token-1", "nonce-fail-01")),
            Err(HandshakeError::InvalidToken)
        );
        assert_eq!(fsm.remaining_attempts(), 2);

        assert_eq!(
            fsm.handle_client_hello(&sample_hello(1, "wrong-token-2", "nonce-fail-02")),
            Err(HandshakeError::InvalidToken)
        );
        assert_eq!(fsm.remaining_attempts(), 1);

        // Third failure triggers permanent lockout.
        assert_eq!(
            fsm.handle_client_hello(&sample_hello(1, "wrong-token-3", "nonce-fail-03")),
            Err(HandshakeError::LockedOut {
                attempts: 3,
                max_attempts: 3,
            })
        );
        assert!(fsm.state().is_locked_out());
        assert_eq!(fsm.remaining_attempts(), 0);

        // Even valid credentials must now be rejected.
        assert_eq!(
            fsm.handle_client_hello(&sample_hello(1, "correct-token", "nonce-good-04")),
            Err(HandshakeError::LockedOut {
                attempts: 3,
                max_attempts: 3,
            })
        );
    }

    #[test]
    fn rejects_missing_required_features_and_bad_challenge_proof() {
        let policy = AuthPolicy::new("tok-12345")
            .with_features(
                handshake_features::BINARY_FRAMING,
                handshake_features::BINARY_FRAMING,
            )
            .with_max_auth_attempts(2);
        let mut fsm = HandshakeFsm::new(policy).expect("valid policy");

        // Client requires LZ_COMPRESSION which daemon does not support.
        let mut hello = sample_hello(1, "tok-12345", "nonce-feat-01");
        hello.required_features = handshake_features::LZ_COMPRESSION;
        assert_eq!(
            fsm.handle_client_hello(&hello),
            Err(HandshakeError::MissingRequiredFeatures {
                missing_mask: handshake_features::LZ_COMPRESSION,
            })
        );

        // Invalid challenge proof increments failure counter and returns to AwaitingHello.
        let good_hello = sample_hello(1, "tok-12345", "nonce-feat-02");
        let challenge = fsm
            .begin_challenge_handshake(&good_hello, "srv-nonce-0001")
            .expect("challenge");
        let bad_resp = ClientAuthResponse {
            client_nonce: challenge.client_nonce,
            server_nonce: challenge.server_nonce,
            proof_hex: "00".repeat(32),
        };
        assert_eq!(
            fsm.verify_challenge_response(&bad_resp),
            Err(HandshakeError::InvalidChallengeProof)
        );
        assert_eq!(fsm.state(), &HandshakeState::AwaitingHello);
        assert_eq!(fsm.failed_attempts(), 1);
    }

    #[test]
    fn rejects_invalid_policy_and_serializes_wire_messages() {
        assert!(matches!(
            HandshakeFsm::new(AuthPolicy::new("")),
            Err(HandshakeError::InvalidPolicy(_))
        ));
        assert!(matches!(
            HandshakeFsm::new(AuthPolicy::new("tok").with_version_range(3, 1)),
            Err(HandshakeError::InvalidPolicy(_))
        ));
        assert!(matches!(
            HandshakeFsm::new(AuthPolicy::new("tok").with_max_auth_attempts(0)),
            Err(HandshakeError::InvalidPolicy(_))
        ));

        let hello = sample_hello(1, "tok", "nonce-json-01");
        let json = serde_json::to_string(&hello).expect("serialize ClientHello");
        let parsed: ClientHello = serde_json::from_str(&json).expect("deserialize ClientHello");
        assert_eq!(parsed, hello);
    }
}
