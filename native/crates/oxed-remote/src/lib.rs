//! Remote Gateway security & streaming core (Wave F — `oxed-remote`).
//! Keeps HMAC-SHA256 signing keys, constant-time token verification, per-device rate limiting,
//! and path/secret scrubbing isolated inside the native `oxed` process memory (outside V8 heap).

pub mod crypto_session;
pub mod delta_sync;
pub mod fingerprint;
pub mod gateway;
pub mod proxy;
pub mod reconnect_fsm;
pub mod session_store;
pub mod topic_router;
pub mod ws_server;
pub use crypto_session::{IssuedToken, SessionKeyRing};
pub use delta_sync::{
    apply_sync_packet, DeltaSyncConfig, DeltaSyncEngine, SnapshotReason, SyncApplyError,
    SyncMutation, SyncPacket, SyncStats,
};
pub use fingerprint::{
    format_fingerprint_hex, format_grouped_pairing_code, format_sha256_fingerprint,
    normalize_pairing_code, sha256_fingerprint_bytes, verify_challenge_nonce,
    verify_challenge_response, verify_pairing_code, verify_sha256_fingerprint,
};
pub use gateway::{
    compute_ws_accept_key, decode_ws_frame, encode_ws_frame, validate_ws_upgrade_request,
    SubscriptionRegistry, WsFrame,
};
pub use proxy::{start_local_tcp_proxy, PairingStore, PendingPairing};
pub use reconnect_fsm::{
    BufferedOutbound, EnqueueOutcome, OutboundPriority, ReconnectAction, ReconnectConfig,
    ReconnectFsm, ReconnectStats, TransportState,
};
pub use session_store::{
    AuditEvent, AuditEventKind, DeviceMetadata, EvictionReport, IssuedPairingCode,
    IssuedRemoteSession, RemoteSessionConfig, RemoteSessionError, RemoteSessionStore,
    SessionSnapshot,
};
pub use topic_router::{
    is_valid_topic, is_valid_topic_pattern, topic_matches, PublishReport, RoutedEvent,
    SubscriberScope, SubscriberStats, TopicRouter,
};
pub use ws_server::{
    start_ws_server, WsGatewayState, WsServerConfig, WsServerHandle, MAX_WS_PAYLOAD_BYTES,
};

use oxed_protocol::RemoteScrubResult;
use oxed_security::redact_secrets;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::Instant;
use subtle::ConstantTimeEq;

/// Constant-time HMAC-SHA256 implementation (RFC 2104) with zero external crypto bloat.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut k_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let mut hasher = Sha256::new();
        hasher.update(key);
        let digest = hasher.finalize();
        k_block[..32].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let out = outer.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&out);
    result
}

/// Signs a payload with the daemon-isolated HMAC key and returns lowercase hex signature.
pub fn sign_token_mac(key: &[u8], payload: &str) -> String {
    hex::encode(hmac_sha256(key, payload.as_bytes()))
}

/// Constant-time verification of a hex-encoded HMAC-SHA256 signature.
pub fn verify_token_mac(key: &[u8], payload: &str, signature_hex: &str) -> bool {
    let Ok(provided) = hex::decode(signature_hex) else {
        return false;
    };
    if provided.len() != 32 {
        return false;
    }
    let expected = hmac_sha256(key, payload.as_bytes());
    bool::from(expected.ct_eq(&provided))
}

/// Alias for [`DeviceRateLimiter`] used by remote gateway consumers.
pub type RateLimiter = DeviceRateLimiter;

/// Per-device sliding-window token bucket rate limiter (protects remote gateway commands).
pub struct DeviceRateLimiter {
    capacity: f64,
    refill_per_sec: f64,
    buckets: HashMap<String, (f64, Instant)>,
}

impl DeviceRateLimiter {
    pub fn new(capacity: f64, refill_per_sec: f64) -> Self {
        Self {
            capacity,
            refill_per_sec,
            buckets: HashMap::new(),
        }
    }

    pub fn allow(&mut self, device_id: &str) -> bool {
        let now = Instant::now();
        let entry = self
            .buckets
            .entry(device_id.to_string())
            .or_insert((self.capacity, now));
        let elapsed = now.duration_since(entry.1).as_secs_f64();
        entry.0 = (entry.0 + elapsed * self.refill_per_sec).min(self.capacity);
        entry.1 = now;
        if entry.0 >= 1.0 {
            entry.0 -= 1.0;
            true
        } else {
            false
        }
    }
}

/// Scrubs absolute workspace roots into relative paths (or `…`) and redacts secret tokens in one native pass.
pub fn scrub_remote_text(text: &str, roots: &[String]) -> RemoteScrubResult {
    let mut out = text.to_string();
    // Sort roots longest-first so nested workspaces match before parent paths.
    let mut sorted_roots: Vec<String> = roots
        .iter()
        .filter(|r| !r.is_empty())
        .map(|r| r.trim_end_matches(['/', '\\']).to_string())
        .collect();
    sorted_roots.sort_by_key(|r| std::cmp::Reverse(r.len()));

    for root in &sorted_roots {
        let forward = root.replace('\\', "/");
        let backward = root.replace('/', "\\");
        for variant in [format!("{forward}/"), format!("{backward}\\"), forward, backward] {
            if !variant.is_empty() && out.contains(&variant) {
                out = out.replace(&variant, "…/");
            }
        }
    }

    let redacted = redact_secrets(&out);
    RemoteScrubResult {
        text: redacted.text,
        redacted: redacted.redacted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_and_verifies_hmac_tokens_in_constant_time() {
        let key = b"isolated-daemon-signing-key-32-bytes!!";
        let sig = sign_token_mac(key, "device-1:1767225600");
        assert!(verify_token_mac(key, "device-1:1767225600", &sig));
        assert!(!verify_token_mac(key, "device-1:1767225601", &sig));
        assert!(!verify_token_mac(key, "device-1:1767225600", "deadbeef"));
    }

    #[test]
    fn enforces_per_device_rate_limiting() {
        let mut limiter = DeviceRateLimiter::new(2.0, 0.1);
        assert!(limiter.allow("phone-a"));
        assert!(limiter.allow("phone-a"));
        assert!(!limiter.allow("phone-a"));
        // Different device has its own bucket
        assert!(limiter.allow("phone-b"));
    }

    #[test]
    fn scrubs_workspace_paths_and_redacts_secrets() {
        let res = scrub_remote_text(
            "Error at C:\\Users\\dev\\repo\\src\\app.ts with token ghp_1234567890abcdefghij1234567890",
            &["C:\\Users\\dev\\repo".to_string()],
        );
        assert_eq!(res.redacted, 1);
        assert!(!res.text.contains("C:\\Users\\dev\\repo"));
        assert!(!res.text.contains("ghp_"));
        assert!(res.text.contains("…/src\\app.ts"));
        assert!(res.text.contains("[REDACTED]"));
    }
}
