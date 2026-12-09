//! Isolated-memory ephemeral session token keyring (`oxed-remote`).
//! Access tokens expire strictly at their issued deadline and never extend themselves.

use crate::hmac_sha256;
use std::collections::HashSet;
use subtle::ConstantTimeEq;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuedToken {
    pub device_id: String,
    pub expires_at_ms: u64,
    pub token: String,
}

#[derive(Debug)]
pub struct SessionKeyRing {
    secret_key: Vec<u8>,
    revoked_devices: HashSet<String>,
}

impl SessionKeyRing {
    pub fn new(secret_key: Vec<u8>) -> Self {
        Self {
            secret_key,
            revoked_devices: HashSet::new(),
        }
    }

    pub fn issue_token(&self, device_id: &str, now_ms: u64, ttl_ms: u64) -> IssuedToken {
        let expires_at_ms = now_ms.saturating_add(ttl_ms);
        let payload = format!("{device_id}:{expires_at_ms}");
        let sig = hex::encode(hmac_sha256(&self.secret_key, payload.as_bytes()));
        IssuedToken {
            device_id: device_id.to_string(),
            expires_at_ms,
            token: format!("{payload}.{sig}"),
        }
    }

    pub fn revoke_device(&mut self, device_id: &str) {
        self.revoked_devices.insert(device_id.to_string());
    }

    pub fn verify_token(&self, token: &str, now_ms: u64) -> Result<String, &'static str> {
        let (payload, sig) = token.rsplit_once('.').ok_or("malformed_token")?;
        let expected = hex::encode(hmac_sha256(&self.secret_key, payload.as_bytes()));
        if expected.len() != sig.len() || !bool::from(expected.as_bytes().ct_eq(sig.as_bytes())) {
            return Err("invalid_signature");
        }
        let (device_id, exp_str) = payload.rsplit_once(':').ok_or("malformed_payload")?;
        if self.revoked_devices.contains(device_id) {
            return Err("device_revoked");
        }
        let expires_at_ms: u64 = exp_str.parse().map_err(|_| "invalid_expiry")?;
        if now_ms >= expires_at_ms {
            return Err("token_expired");
        }
        Ok(device_id.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issues_verifies_expires_and_revokes_tokens() {
        let mut ring = SessionKeyRing::new(b"in-memory-ephemeral-signing-key".to_vec());
        let issued = ring.issue_token("phone-1", 1_000, 5_000);

        assert_eq!(ring.verify_token(&issued.token, 5_999), Ok("phone-1".to_string()));
        assert_eq!(ring.verify_token(&issued.token, 6_000), Err("token_expired"));

        ring.revoke_device("phone-1");
        assert_eq!(ring.verify_token(&issued.token, 2_000), Err("device_revoked"));
    }
}
