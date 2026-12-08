//! Pairing session state machine (TTL expiration, slot limits, revocation) and native `tokio`
//! local TCP reverse proxy (`hosts-proxy` replacement) for OXESpace Remote Gateway (Wave F2).

use std::collections::HashMap;
use tokio::io::copy_bidirectional;
use tokio::net::{TcpListener, TcpStream};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingPairing {
    pub code: String,
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
}

/// Bounded pending-pairing store enforcing TTL expiry and single-use consumption.
pub struct PairingStore {
    max_slots: usize,
    entries: HashMap<String, PendingPairing>,
}

impl PairingStore {
    pub fn new(max_slots: usize) -> Self {
        Self {
            max_slots: max_slots.max(1),
            entries: HashMap::new(),
        }
    }

    pub fn prune_expired(&mut self, now_ms: u64) -> usize {
        let before = self.entries.len();
        self.entries.retain(|_, v| v.expires_at_ms > now_ms);
        before - self.entries.len()
    }

    pub fn issue(&mut self, code: String, now_ms: u64, ttl_ms: u64) -> Result<PendingPairing, String> {
        self.prune_expired(now_ms);
        if self.entries.len() >= self.max_slots {
            return Err("pairing_slots_full".into());
        }
        let item = PendingPairing {
            code: code.clone(),
            created_at_ms: now_ms,
            expires_at_ms: now_ms.saturating_add(ttl_ms),
        };
        self.entries.insert(code, item.clone());
        Ok(item)
    }

    pub fn consume(&mut self, code: &str, now_ms: u64) -> Result<PendingPairing, String> {
        self.prune_expired(now_ms);
        self.entries
            .remove(code)
            .ok_or_else(|| "pairing_expired_or_unknown".into())
    }
}

/// Starts a loopback-only native `tokio` TCP reverse proxy forwarding `127.0.0.1:0` -> `upstream_addr`.
/// Returns the bound local port and a shutdown handle. Zero Node.js buffer copies!
pub async fn start_local_tcp_proxy(
    upstream_addr: String,
) -> Result<(u16, tokio::sync::oneshot::Sender<()>), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind proxy listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound port: {e}"))?
        .port();
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::oneshot::channel::<()>();

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                accepted = listener.accept() => {
                    let Ok((mut inbound, _)) = accepted else { break };
                    let target = upstream_addr.clone();
                    tokio::spawn(async move {
                        if let Ok(mut outbound) = TcpStream::connect(&target).await {
                            let _ = copy_bidirectional(&mut inbound, &mut outbound).await;
                        }
                    });
                }
            }
        }
    });

    Ok((port, shutdown_tx))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_store_enforces_ttl_and_single_use() {
        let mut store = PairingStore::new(2);
        store.issue("CODE-1".into(), 1_000, 120_000).unwrap();
        store.issue("CODE-2".into(), 1_000, 120_000).unwrap();
        assert!(store.issue("CODE-3".into(), 2_000, 120_000).is_err());

        // Consume once succeeds, second time fails
        assert!(store.consume("CODE-1", 10_000).is_ok());
        assert!(store.consume("CODE-1", 10_000).is_err());

        // Expired entry fails
        assert!(store.consume("CODE-2", 200_000).is_err());
    }
}
