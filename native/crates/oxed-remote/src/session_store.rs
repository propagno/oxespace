//! Authenticated remote session & pairing store (`oxed-remote`).
//!
//! Features:
//! - Short-lived pairing codes with expiration, single-use consumption, and max-attempt lockout.
//! - Constant-time pairing code and HMAC-SHA256 session token verification (`subtle::ConstantTimeEq`).
//! - Per-client deterministic sliding-window rate limiter.
//! - Idle and absolute TTL session eviction.
//! - Device metadata tracking and per-session / per-device revocation.
//! - Bounded audit log ring buffer (`AuditEvent`).

use crate::hmac_sha256;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use subtle::ConstantTimeEq;

/// Configuration for [`RemoteSessionStore`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteSessionConfig {
    pub pairing_ttl_ms: u64,
    pub max_pending_pairings: usize,
    pub max_pairing_attempts: u32,
    pub pairing_lockout_ms: u64,
    pub session_idle_ttl_ms: u64,
    pub session_absolute_ttl_ms: u64,
    pub rate_limit_max_requests: usize,
    pub rate_limit_window_ms: u64,
    pub max_audit_events: usize,
}

impl Default for RemoteSessionConfig {
    fn default() -> Self {
        Self {
            pairing_ttl_ms: 120_000,                  // 2 minutes
            max_pending_pairings: 8,
            max_pairing_attempts: 5,
            pairing_lockout_ms: 300_000,              // 5 minutes
            session_idle_ttl_ms: 15 * 60 * 1_000,     // 15 minutes
            session_absolute_ttl_ms: 24 * 3_600_000,  // 24 hours
            rate_limit_max_requests: 60,
            rate_limit_window_ms: 60_000,             // 1 minute
            max_audit_events: 512,
        }
    }
}

/// Client device metadata associated with an authenticated remote session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceMetadata {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub app_version: String,
    pub client_addr: Option<String>,
}

/// Public metadata returned when a pairing code is issued.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuedPairingCode {
    pub pairing_id: String,
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
    pub max_attempts: u32,
}

/// Public snapshot of an active remote session (never exposes raw token bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub session_id: String,
    pub device: DeviceMetadata,
    pub created_at_ms: u64,
    pub last_active_at_ms: u64,
    pub idle_expires_at_ms: u64,
    pub absolute_expires_at_ms: u64,
}

/// Newly minted session and its bearer token returned once at pairing completion.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuedRemoteSession {
    pub session: SessionSnapshot,
    pub token: String,
}

/// Summary of entries evicted during [`RemoteSessionStore::evict_expired`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EvictionReport {
    pub expired_pairings: usize,
    pub idle_expired_sessions: usize,
    pub absolute_expired_sessions: usize,
    pub expired_lockouts: usize,
    pub pruned_rate_limiters: usize,
}

/// Security and lifecycle error variants for pairing and session verification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteSessionError {
    InvalidPairingCodeFormat,
    PairingSlotsFull,
    DuplicatePairingId,
    InvalidOrExpiredPairingCode,
    ClientLockedOut { retry_after_ms: u64 },
    RateLimited { retry_after_ms: u64 },
    InvalidToken,
    SessionRevoked,
    IdleExpired,
    AbsoluteExpired,
}

/// Classification of bounded security audit log events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditEventKind {
    PairingIssued,
    PairingSucceeded,
    PairingFailed,
    PairingLockedOut,
    SessionVerified,
    SessionRejected,
    SessionRevoked,
    SessionEvictedIdle,
    SessionEvictedAbsolute,
    RateLimited,
}

/// A single entry in the bounded audit log ring buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditEvent {
    pub seq: u64,
    pub timestamp_ms: u64,
    pub kind: AuditEventKind,
    pub client_id: Option<String>,
    pub device_id: Option<String>,
    pub session_id: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone)]
struct PendingPairingEntry {
    code_digest: [u8; 32],
    expires_at_ms: u64,
    failed_attempts: u32,
}

#[derive(Debug, Clone)]
struct SessionRecord {
    session_id: String,
    device: DeviceMetadata,
    nonce: u64,
    token_mac: [u8; 32],
    created_at_ms: u64,
    last_active_at_ms: u64,
    idle_expires_at_ms: u64,
    absolute_expires_at_ms: u64,
    revoked: bool,
}

impl SessionRecord {
    fn to_snapshot(&self) -> SessionSnapshot {
        SessionSnapshot {
            session_id: self.session_id.clone(),
            device: self.device.clone(),
            created_at_ms: self.created_at_ms,
            last_active_at_ms: self.last_active_at_ms,
            idle_expires_at_ms: self.idle_expires_at_ms,
            absolute_expires_at_ms: self.absolute_expires_at_ms,
        }
    }

    fn mac_payload(&self) -> String {
        format!(
            "{}:{}:{}:{}",
            self.session_id, self.device.device_id, self.created_at_ms, self.nonce
        )
    }
}

/// Authenticated remote session and pairing store with isolated signing key,
/// sliding-window rate limiting, TTL eviction, and bounded audit logging.
#[derive(Debug)]
pub struct RemoteSessionStore {
    signing_key: Vec<u8>,
    config: RemoteSessionConfig,
    next_session_seq: u64,
    next_audit_seq: u64,
    pending_pairings: BTreeMap<String, PendingPairingEntry>,
    client_failed_attempts: BTreeMap<String, u32>,
    client_lockouts: BTreeMap<String, u64>,
    sessions: BTreeMap<String, SessionRecord>,
    rate_windows: BTreeMap<String, VecDeque<u64>>,
    audit_ring: VecDeque<AuditEvent>,
    total_audit_events: u64,
}

impl RemoteSessionStore {
    /// Creates a new `RemoteSessionStore` with the given daemon-isolated signing key
    /// and configuration.
    pub fn new(signing_key: Vec<u8>, mut config: RemoteSessionConfig) -> Self {
        config.max_pending_pairings = config.max_pending_pairings.max(1);
        config.max_pairing_attempts = config.max_pairing_attempts.max(1);
        config.rate_limit_max_requests = config.rate_limit_max_requests.max(1);
        config.rate_limit_window_ms = config.rate_limit_window_ms.max(1);
        config.max_audit_events = config.max_audit_events.max(1);

        Self {
            signing_key,
            config,
            next_session_seq: 1,
            next_audit_seq: 1,
            pending_pairings: BTreeMap::new(),
            client_failed_attempts: BTreeMap::new(),
            client_lockouts: BTreeMap::new(),
            sessions: BTreeMap::new(),
            rate_windows: BTreeMap::new(),
            audit_ring: VecDeque::new(),
            total_audit_events: 0,
        }
    }

    /// Returns the active configuration.
    pub fn config(&self) -> &RemoteSessionConfig {
        &self.config
    }

    /// Registers a short-lived pairing code. Only the SHA-256 digest of the normalized
    /// code is retained in memory.
    pub fn issue_pairing_code(
        &mut self,
        pairing_id: impl Into<String>,
        raw_code: &str,
        now_ms: u64,
    ) -> Result<IssuedPairingCode, RemoteSessionError> {
        let normalized = normalize_code(raw_code)?;
        let pairing_id = pairing_id.into();
        if pairing_id.is_empty() {
            return Err(RemoteSessionError::InvalidPairingCodeFormat);
        }

        self.prune_expired_pairings(now_ms);

        if self.pending_pairings.contains_key(&pairing_id) {
            return Err(RemoteSessionError::DuplicatePairingId);
        }
        if self.pending_pairings.len() >= self.config.max_pending_pairings {
            return Err(RemoteSessionError::PairingSlotsFull);
        }

        let expires_at_ms = now_ms.saturating_add(self.config.pairing_ttl_ms);
        let code_digest = sha256_bytes(normalized.as_bytes());
        self.pending_pairings.insert(
            pairing_id.clone(),
            PendingPairingEntry {
                code_digest,
                expires_at_ms,
                failed_attempts: 0,
            },
        );

        self.push_audit(
            now_ms,
            AuditEventKind::PairingIssued,
            None,
            None,
            None,
            format!("pairing_id={pairing_id} expires_at_ms={expires_at_ms}"),
        );

        Ok(IssuedPairingCode {
            pairing_id,
            created_at_ms: now_ms,
            expires_at_ms,
            max_attempts: self.config.max_pairing_attempts,
        })
    }

    /// Consumes a valid pairing code in constant time and mints a new authenticated session.
    /// Enforces rate limiting, expiration, single-use consumption, and max-attempt lockout.
    pub fn complete_pairing(
        &mut self,
        client_id: &str,
        raw_code: &str,
        device: DeviceMetadata,
        now_ms: u64,
    ) -> Result<IssuedRemoteSession, RemoteSessionError> {
        if let Err(retry_after_ms) = self.check_rate_limit(client_id, now_ms) {
            self.push_audit(
                now_ms,
                AuditEventKind::RateLimited,
                Some(client_id.to_string()),
                Some(device.device_id.clone()),
                None,
                format!("pairing rate limited retry_after_ms={retry_after_ms}"),
            );
            return Err(RemoteSessionError::RateLimited { retry_after_ms });
        }

        if let Some(&lockout_until) = self.client_lockouts.get(client_id) {
            if now_ms < lockout_until {
                let retry_after_ms = lockout_until.saturating_sub(now_ms);
                self.push_audit(
                    now_ms,
                    AuditEventKind::PairingLockedOut,
                    Some(client_id.to_string()),
                    Some(device.device_id.clone()),
                    None,
                    format!("client locked out retry_after_ms={retry_after_ms}"),
                );
                return Err(RemoteSessionError::ClientLockedOut { retry_after_ms });
            }
            self.client_lockouts.remove(client_id);
        }

        self.prune_expired_pairings(now_ms);

        let (format_valid, provided_digest) = match normalize_code(raw_code) {
            Ok(norm) => (true, sha256_bytes(norm.as_bytes())),
            Err(_) => (false, [0u8; 32]),
        };

        // Constant-time scan across all active pending pairings without early exit.
        let mut matched_id: Option<String> = None;
        for (id, entry) in &self.pending_pairings {
            let eq = bool::from(entry.code_digest.ct_eq(&provided_digest));
            if format_valid && eq {
                matched_id = Some(id.clone());
            }
        }

        if let Some(pairing_id) = matched_id {
            // Single-use consumption.
            self.pending_pairings.remove(&pairing_id);
            self.client_failed_attempts.remove(client_id);

            let seq = self.next_session_seq;
            self.next_session_seq = self.next_session_seq.saturating_add(1);
            let session_id = format!("sess-{seq:08x}");

            let absolute_expires_at_ms =
                now_ms.saturating_add(self.config.session_absolute_ttl_ms);
            let idle_expires_at_ms = now_ms
                .saturating_add(self.config.session_idle_ttl_ms)
                .min(absolute_expires_at_ms);

            let payload = format!("{session_id}:{}:{now_ms}:{seq}", device.device_id);
            let token_mac = hmac_sha256(&self.signing_key, payload.as_bytes());
            let token = format!("{session_id}.{}", hex::encode(token_mac));

            let record = SessionRecord {
                session_id: session_id.clone(),
                device: device.clone(),
                nonce: seq,
                token_mac,
                created_at_ms: now_ms,
                last_active_at_ms: now_ms,
                idle_expires_at_ms,
                absolute_expires_at_ms,
                revoked: false,
            };
            let snapshot = record.to_snapshot();
            self.sessions.insert(session_id.clone(), record);

            self.push_audit(
                now_ms,
                AuditEventKind::PairingSucceeded,
                Some(client_id.to_string()),
                Some(device.device_id),
                Some(session_id),
                format!("pairing_id={pairing_id} consumed"),
            );

            return Ok(IssuedRemoteSession {
                session: snapshot,
                token,
            });
        }

        // Failed pairing attempt: increment both pending pairing attempt counters and client counter.
        let max_attempts = self.config.max_pairing_attempts;
        self.pending_pairings.retain(|_, entry| {
            entry.failed_attempts = entry.failed_attempts.saturating_add(1);
            entry.failed_attempts < max_attempts
        });

        let attempts = self
            .client_failed_attempts
            .entry(client_id.to_string())
            .or_insert(0);
        *attempts = attempts.saturating_add(1);
        let current_attempts = *attempts;

        if current_attempts >= max_attempts {
            self.client_failed_attempts.remove(client_id);
            let lockout_until = now_ms.saturating_add(self.config.pairing_lockout_ms);
            self.client_lockouts
                .insert(client_id.to_string(), lockout_until);
            self.push_audit(
                now_ms,
                AuditEventKind::PairingLockedOut,
                Some(client_id.to_string()),
                Some(device.device_id),
                None,
                format!(
                    "max attempts ({max_attempts}) reached; locked out for {}ms",
                    self.config.pairing_lockout_ms
                ),
            );
            return Err(RemoteSessionError::ClientLockedOut {
                retry_after_ms: self.config.pairing_lockout_ms,
            });
        }

        self.push_audit(
            now_ms,
            AuditEventKind::PairingFailed,
            Some(client_id.to_string()),
            Some(device.device_id),
            None,
            format!("attempt {current_attempts}/{max_attempts} failed"),
        );

        Err(RemoteSessionError::InvalidOrExpiredPairingCode)
    }

    /// Verifies a bearer session token in constant time, enforces per-client rate limiting,
    /// checks idle and absolute TTLs, and slides the idle deadline forward on success.
    pub fn verify_session(
        &mut self,
        token: &str,
        client_id: &str,
        now_ms: u64,
    ) -> Result<SessionSnapshot, RemoteSessionError> {
        if let Err(retry_after_ms) = self.check_rate_limit(client_id, now_ms) {
            self.push_audit(
                now_ms,
                AuditEventKind::RateLimited,
                Some(client_id.to_string()),
                None,
                None,
                format!("session verify rate limited retry_after_ms={retry_after_ms}"),
            );
            return Err(RemoteSessionError::RateLimited { retry_after_ms });
        }

        let Some((session_id, sig_hex)) = token.split_once('.') else {
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRejected,
                Some(client_id.to_string()),
                None,
                None,
                "malformed_token".to_string(),
            );
            return Err(RemoteSessionError::InvalidToken);
        };

        let Ok(sig_bytes) = hex::decode(sig_hex) else {
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRejected,
                Some(client_id.to_string()),
                None,
                Some(session_id.to_string()),
                "invalid_token_hex".to_string(),
            );
            return Err(RemoteSessionError::InvalidToken);
        };

        if sig_bytes.len() != 32 {
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRejected,
                Some(client_id.to_string()),
                None,
                Some(session_id.to_string()),
                "invalid_token_length".to_string(),
            );
            return Err(RemoteSessionError::InvalidToken);
        }

        let mut provided_mac = [0u8; 32];
        provided_mac.copy_from_slice(&sig_bytes);

        let Some(record) = self.sessions.get(session_id) else {
            // Perform a dummy HMAC computation to keep timing uniform on unknown session IDs.
            let dummy = hmac_sha256(&self.signing_key, session_id.as_bytes());
            let _ = dummy.ct_eq(&provided_mac);
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRejected,
                Some(client_id.to_string()),
                None,
                Some(session_id.to_string()),
                "unknown_session".to_string(),
            );
            return Err(RemoteSessionError::InvalidToken);
        };

        let expected_mac = hmac_sha256(&self.signing_key, record.mac_payload().as_bytes());
        let mac_valid = bool::from(
            expected_mac.ct_eq(&provided_mac) & record.token_mac.ct_eq(&provided_mac),
        );

        if !mac_valid {
            let device_id = record.device.device_id.clone();
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRejected,
                Some(client_id.to_string()),
                Some(device_id),
                Some(session_id.to_string()),
                "invalid_signature".to_string(),
            );
            return Err(RemoteSessionError::InvalidToken);
        }

        if record.revoked {
            let device_id = record.device.device_id.clone();
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRejected,
                Some(client_id.to_string()),
                Some(device_id),
                Some(session_id.to_string()),
                "session_revoked".to_string(),
            );
            return Err(RemoteSessionError::SessionRevoked);
        }

        if now_ms >= record.absolute_expires_at_ms {
            let removed = self.sessions.remove(session_id);
            let device_id = removed.map(|r| r.device.device_id);
            self.push_audit(
                now_ms,
                AuditEventKind::SessionEvictedAbsolute,
                Some(client_id.to_string()),
                device_id,
                Some(session_id.to_string()),
                "absolute_ttl_expired".to_string(),
            );
            return Err(RemoteSessionError::AbsoluteExpired);
        }

        if now_ms >= record.idle_expires_at_ms {
            let removed = self.sessions.remove(session_id);
            let device_id = removed.map(|r| r.device.device_id);
            self.push_audit(
                now_ms,
                AuditEventKind::SessionEvictedIdle,
                Some(client_id.to_string()),
                device_id,
                Some(session_id.to_string()),
                "idle_ttl_expired".to_string(),
            );
            return Err(RemoteSessionError::IdleExpired);
        }

        let idle_ttl = self.config.session_idle_ttl_ms;
        let record_mut = self
            .sessions
            .get_mut(session_id)
            .expect("session verified present above");
        record_mut.last_active_at_ms = now_ms;
        record_mut.idle_expires_at_ms = now_ms
            .saturating_add(idle_ttl)
            .min(record_mut.absolute_expires_at_ms);
        let snapshot = record_mut.to_snapshot();

        self.push_audit(
            now_ms,
            AuditEventKind::SessionVerified,
            Some(client_id.to_string()),
            Some(snapshot.device.device_id.clone()),
            Some(snapshot.session_id.clone()),
            "verified".to_string(),
        );

        Ok(snapshot)
    }

    /// Checks and records a request against the per-client sliding-window rate limiter.
    /// Returns `Ok(remaining_requests)` if allowed, or `Err(retry_after_ms)` if throttled.
    pub fn check_rate_limit(&mut self, client_id: &str, now_ms: u64) -> Result<usize, u64> {
        let window_ms = self.config.rate_limit_window_ms;
        let max_requests = self.config.rate_limit_max_requests;

        let window = self
            .rate_windows
            .entry(client_id.to_string())
            .or_default();

        while let Some(&oldest) = window.front() {
            if oldest.saturating_add(window_ms) <= now_ms {
                window.pop_front();
            } else {
                break;
            }
        }

        if window.len() >= max_requests {
            let oldest = window.front().copied().unwrap_or(now_ms);
            let retry_after_ms = oldest
                .saturating_add(window_ms)
                .saturating_sub(now_ms)
                .max(1);
            return Err(retry_after_ms);
        }

        window.push_back(now_ms);
        Ok(max_requests.saturating_sub(window.len()))
    }

    /// Revokes a single session by ID. Returns `true` if the session existed and was active.
    pub fn revoke_session(&mut self, session_id: &str, now_ms: u64) -> bool {
        let Some(record) = self.sessions.get_mut(session_id) else {
            return false;
        };
        if record.revoked {
            return false;
        }
        record.revoked = true;
        let device_id = record.device.device_id.clone();
        self.push_audit(
            now_ms,
            AuditEventKind::SessionRevoked,
            None,
            Some(device_id),
            Some(session_id.to_string()),
            "revoked_by_session_id".to_string(),
        );
        true
    }

    /// Revokes all active sessions belonging to `device_id`. Returns count revoked.
    pub fn revoke_device(&mut self, device_id: &str, now_ms: u64) -> usize {
        let mut revoked_ids = Vec::new();
        for (id, record) in &mut self.sessions {
            if record.device.device_id == device_id && !record.revoked {
                record.revoked = true;
                revoked_ids.push(id.clone());
            }
        }
        for id in &revoked_ids {
            self.push_audit(
                now_ms,
                AuditEventKind::SessionRevoked,
                None,
                Some(device_id.to_string()),
                Some(id.clone()),
                "revoked_by_device_id".to_string(),
            );
        }
        revoked_ids.len()
    }

    /// Evicts expired pairing codes, idle/absolute expired sessions, expired lockouts,
    /// and stale rate-limit windows.
    pub fn evict_expired(&mut self, now_ms: u64) -> EvictionReport {
        let mut report = EvictionReport {
            expired_pairings: self.prune_expired_pairings(now_ms),
            ..EvictionReport::default()
        };

        let mut to_evict: Vec<(String, String, bool)> = Vec::new();
        for (id, record) in &self.sessions {
            if now_ms >= record.absolute_expires_at_ms {
                to_evict.push((id.clone(), record.device.device_id.clone(), true));
            } else if now_ms >= record.idle_expires_at_ms {
                to_evict.push((id.clone(), record.device.device_id.clone(), false));
            }
        }

        for (id, device_id, is_absolute) in to_evict {
            self.sessions.remove(&id);
            if is_absolute {
                report.absolute_expired_sessions += 1;
                self.push_audit(
                    now_ms,
                    AuditEventKind::SessionEvictedAbsolute,
                    None,
                    Some(device_id),
                    Some(id),
                    "evicted_absolute_ttl".to_string(),
                );
            } else {
                report.idle_expired_sessions += 1;
                self.push_audit(
                    now_ms,
                    AuditEventKind::SessionEvictedIdle,
                    None,
                    Some(device_id),
                    Some(id),
                    "evicted_idle_ttl".to_string(),
                );
            }
        }

        let lockouts_before = self.client_lockouts.len();
        self.client_lockouts.retain(|_, &mut until| until > now_ms);
        report.expired_lockouts = lockouts_before - self.client_lockouts.len();

        let window_ms = self.config.rate_limit_window_ms;
        let rate_before = self.rate_windows.len();
        self.rate_windows.retain(|_, window| {
            while let Some(&oldest) = window.front() {
                if oldest.saturating_add(window_ms) <= now_ms {
                    window.pop_front();
                } else {
                    break;
                }
            }
            !window.is_empty()
        });
        report.pruned_rate_limiters = rate_before - self.rate_windows.len();

        report
    }

    /// Lists all non-revoked sessions in deterministic session-ID order.
    pub fn list_sessions(&self) -> Vec<SessionSnapshot> {
        self.sessions
            .values()
            .filter(|r| !r.revoked)
            .map(SessionRecord::to_snapshot)
            .collect()
    }

    /// Lists all non-revoked sessions belonging to `device_id`.
    pub fn sessions_for_device(&self, device_id: &str) -> Vec<SessionSnapshot> {
        self.sessions
            .values()
            .filter(|r| !r.revoked && r.device.device_id == device_id)
            .map(SessionRecord::to_snapshot)
            .collect()
    }

    /// Returns the number of currently active (non-revoked) sessions.
    pub fn active_session_count(&self) -> usize {
        self.sessions.values().filter(|r| !r.revoked).count()
    }

    /// Returns the number of currently pending pairing codes.
    pub fn pending_pairing_count(&self) -> usize {
        self.pending_pairings.len()
    }

    /// Returns all events currently retained in the bounded audit log ring buffer (oldest first).
    pub fn audit_log(&self) -> Vec<AuditEvent> {
        self.audit_ring.iter().cloned().collect()
    }

    /// Returns up to `limit` most recent audit events (oldest-to-newest within that slice).
    pub fn recent_audit_events(&self, limit: usize) -> Vec<AuditEvent> {
        let len = self.audit_ring.len();
        let skip = len.saturating_sub(limit);
        self.audit_ring.iter().skip(skip).cloned().collect()
    }

    /// Returns the cumulative count of audit events emitted since store creation.
    pub fn total_audit_events(&self) -> u64 {
        self.total_audit_events
    }

    fn prune_expired_pairings(&mut self, now_ms: u64) -> usize {
        let before = self.pending_pairings.len();
        self.pending_pairings
            .retain(|_, entry| entry.expires_at_ms > now_ms);
        before - self.pending_pairings.len()
    }

    fn push_audit(
        &mut self,
        timestamp_ms: u64,
        kind: AuditEventKind,
        client_id: Option<String>,
        device_id: Option<String>,
        session_id: Option<String>,
        detail: String,
    ) {
        let seq = self.next_audit_seq;
        self.next_audit_seq = self.next_audit_seq.saturating_add(1);
        self.total_audit_events = self.total_audit_events.saturating_add(1);

        if self.audit_ring.len() >= self.config.max_audit_events {
            self.audit_ring.pop_front();
        }
        self.audit_ring.push_back(AuditEvent {
            seq,
            timestamp_ms,
            kind,
            client_id,
            device_id,
            session_id,
            detail,
        });
    }
}

/// Normalizes a pairing code by removing separators (`-`, whitespace) and uppercasing ASCII
/// alphanumeric characters. Requires at least 6 alphanumeric characters.
fn normalize_code(raw: &str) -> Result<String, RemoteSessionError> {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_uppercase());
        } else if matches!(ch, '-' | ' ' | '\t' | '\r' | '\n') {
            continue;
        } else {
            return Err(RemoteSessionError::InvalidPairingCodeFormat);
        }
    }
    if out.len() < 6 {
        return Err(RemoteSessionError::InvalidPairingCodeFormat);
    }
    Ok(out)
}

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(input);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_device(id: &str) -> DeviceMetadata {
        DeviceMetadata {
            device_id: id.to_string(),
            device_name: format!("Phone {id}"),
            platform: "ios".to_string(),
            app_version: "1.4.0".to_string(),
            client_addr: Some("192.168.1.42".to_string()),
        }
    }

    fn test_store() -> RemoteSessionStore {
        RemoteSessionStore::new(
            b"super-secret-daemon-signing-key-32b!".to_vec(),
            RemoteSessionConfig {
                pairing_ttl_ms: 60_000,
                max_pending_pairings: 4,
                max_pairing_attempts: 3,
                pairing_lockout_ms: 120_000,
                session_idle_ttl_ms: 10_000,
                session_absolute_ttl_ms: 25_000,
                rate_limit_max_requests: 5,
                rate_limit_window_ms: 1_000,
                max_audit_events: 8,
            },
        )
    }

    #[test]
    fn pairing_code_is_single_use_and_expires_after_ttl() {
        let mut store = test_store();
        store.issue_pairing_code("p1", "123-456", 1_000).unwrap();
        store.issue_pairing_code("p2", "654-321", 1_000).unwrap();

        // Grouped / ungrouped normalization succeeds once
        let issued = store
            .complete_pairing("client-a", "123456", test_device("dev-1"), 5_000)
            .unwrap();
        assert_eq!(issued.session.device.device_id, "dev-1");
        assert_eq!(store.active_session_count(), 1);

        // Replaying the same code fails (single-use)
        assert_eq!(
            store.complete_pairing("client-a", "123-456", test_device("dev-1"), 6_000),
            Err(RemoteSessionError::InvalidOrExpiredPairingCode)
        );

        // Second code expires at 1_000 + 60_000 = 61_000
        assert_eq!(
            store.complete_pairing("client-b", "654-321", test_device("dev-2"), 61_000),
            Err(RemoteSessionError::InvalidOrExpiredPairingCode)
        );
        assert_eq!(store.pending_pairing_count(), 0);
    }

    #[test]
    fn enforces_max_attempt_lockout_and_recovers_after_cooldown() {
        let mut store = test_store();
        store.issue_pairing_code("p1", "999-888", 1_000).unwrap();

        assert_eq!(
            store.complete_pairing("attacker", "000-000", test_device("bad"), 2_000),
            Err(RemoteSessionError::InvalidOrExpiredPairingCode)
        );
        assert_eq!(
            store.complete_pairing("attacker", "111-111", test_device("bad"), 3_000),
            Err(RemoteSessionError::InvalidOrExpiredPairingCode)
        );
        // 3rd failed attempt triggers lockout (120_000ms) and invalidates the pending code
        assert_eq!(
            store.complete_pairing("attacker", "222-222", test_device("bad"), 4_000),
            Err(RemoteSessionError::ClientLockedOut {
                retry_after_ms: 120_000
            })
        );
        assert_eq!(store.pending_pairing_count(), 0);

        // Even with a fresh valid code, locked-out client is rejected during cooldown
        store.issue_pairing_code("p2", "777-666", 10_000).unwrap();
        assert_eq!(
            store.complete_pairing("attacker", "777-666", test_device("bad"), 20_000),
            Err(RemoteSessionError::ClientLockedOut {
                retry_after_ms: 104_000
            })
        );

        // After lockout expires (4_000 + 120_000 = 124_000), client can pair again
        store.issue_pairing_code("p3", "555-444", 125_000).unwrap();
        assert!(store
            .complete_pairing("attacker", "555-444", test_device("good"), 126_000)
            .is_ok());
    }

    #[test]
    fn verifies_tokens_in_constant_time_and_enforces_idle_and_absolute_ttl() {
        let mut store = test_store();
        store.issue_pairing_code("p1", "111-222", 1_000).unwrap();
        let issued = store
            .complete_pairing("client-1", "111-222", test_device("dev-1"), 1_000)
            .unwrap();

        // Tampered token fails (flip last hex nibble deterministically)
        let last_ch = issued.token.chars().last().unwrap();
        let flipped = if last_ch == '0' { '1' } else { '0' };
        let tampered = format!("{}{}", &issued.token[..issued.token.len() - 1], flipped);
        assert_eq!(
            store.verify_session(&tampered, "client-1", 2_000),
            Err(RemoteSessionError::InvalidToken)
        );

        // Valid verification at t=8_000 slides idle deadline from 11_000 -> 18_000
        let snap1 = store
            .verify_session(&issued.token, "client-1", 8_000)
            .unwrap();
        assert_eq!(snap1.idle_expires_at_ms, 18_000);
        assert_eq!(snap1.absolute_expires_at_ms, 26_000);

        // Valid verification at t=17_999 slides idle deadline, capped at absolute 26_000
        let snap2 = store
            .verify_session(&issued.token, "client-1", 17_999)
            .unwrap();
        assert_eq!(snap2.idle_expires_at_ms, 26_000);

        // At t=26_000 absolute TTL expires even though idle was recently refreshed
        assert_eq!(
            store.verify_session(&issued.token, "client-1", 26_000),
            Err(RemoteSessionError::AbsoluteExpired)
        );
        assert_eq!(store.active_session_count(), 0);

        // Separate session expires on idle TTL without activity
        store.issue_pairing_code("p2", "333-444", 30_000).unwrap();
        let issued2 = store
            .complete_pairing("client-2", "333-444", test_device("dev-2"), 30_000)
            .unwrap();
        assert_eq!(
            store.verify_session(&issued2.token, "client-2", 40_000),
            Err(RemoteSessionError::IdleExpired)
        );
    }

    #[test]
    fn enforces_per_client_sliding_window_rate_limiter() {
        let mut store = test_store(); // 5 requests per 1_000ms
        for i in 0..5 {
            assert_eq!(store.check_rate_limit("c1", 10_000 + i * 100), Ok(4 - i as usize));
        }
        // 6th request within window is throttled
        assert_eq!(store.check_rate_limit("c1", 10_500), Err(500));
        // Independent client is unaffected
        assert_eq!(store.check_rate_limit("c2", 10_500), Ok(4));
        // Once oldest timestamp (10_000) falls outside window at 11_000, c1 is allowed again
        assert_eq!(store.check_rate_limit("c1", 11_000), Ok(0));
    }

    #[test]
    fn evicts_expired_state_tracks_devices_and_bounds_audit_ring_buffer() {
        let mut store = test_store(); // max_audit_events = 8
        store.issue_pairing_code("p1", "101-202", 1_000).unwrap();
        let s1 = store
            .complete_pairing("c1", "101-202", test_device("dev-a"), 1_000)
            .unwrap();
        store.issue_pairing_code("p2", "303-404", 2_000).unwrap();
        let s2 = store
            .complete_pairing("c2", "303-404", test_device("dev-a"), 2_000)
            .unwrap();
        store.issue_pairing_code("p3", "505-606", 2_000).unwrap();

        assert_eq!(store.sessions_for_device("dev-a").len(), 2);
        assert!(store.revoke_session(&s1.session.session_id, 3_000));
        assert_eq!(
            store.verify_session(&s1.token, "c1", 3_100),
            Err(RemoteSessionError::SessionRevoked)
        );

        // Keep s2 alive until t=11_500; s1 (idle expiry 11_000) is evicted as idle at t=12_000
        assert!(store.verify_session(&s2.token, "c2", 11_500).is_ok());
        let idle_evicted = store.evict_expired(12_000);
        assert_eq!(idle_evicted.idle_expired_sessions, 1);
        assert_eq!(idle_evicted.absolute_expired_sessions, 0);

        // Advance past p3 pairing TTL (62_000) and s2 absolute TTL (27_000)
        let evicted = store.evict_expired(70_000);
        assert_eq!(evicted.expired_pairings, 1);
        assert_eq!(evicted.absolute_expired_sessions, 1);
        assert_eq!(store.active_session_count(), 0);

        // Audit ring buffer is strictly bounded to max_audit_events (8) while total count grows
        assert!(store.total_audit_events() > 8);
        assert_eq!(store.audit_log().len(), 8);
        assert_eq!(store.recent_audit_events(3).len(), 3);
    }
}
