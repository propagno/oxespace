//! Native async loopback TCP tunnel manager (`tokio::io::copy_bidirectional`, Wave G2).

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

struct ActiveConnGuard(Arc<AtomicUsize>);

impl Drop for ActiveConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Handle to an active loopback TCP tunnel forwarding `127.0.0.1:<ephemeral>` to `target_addr`.
pub struct TcpTunnelHandle {
    local_addr: SocketAddr,
    target_addr: String,
    active_connections: Arc<AtomicUsize>,
    total_connections: Arc<AtomicUsize>,
    shutdown_flag: Arc<AtomicBool>,
    accept_task: Option<JoinHandle<()>>,
}

impl TcpTunnelHandle {
    /// Returns the local bound `127.0.0.1:<port>` socket address.
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// Returns the ephemeral local port bound by the tunnel.
    pub fn local_port(&self) -> u16 {
        self.local_addr.port()
    }

    /// Returns the configured target address (`host:port`).
    pub fn target_addr(&self) -> &str {
        &self.target_addr
    }

    /// Returns the number of currently active forwarded connections.
    pub fn active_connections(&self) -> usize {
        self.active_connections.load(Ordering::SeqCst)
    }

    /// Returns the cumulative number of connections accepted by the tunnel.
    pub fn total_connections(&self) -> usize {
        self.total_connections.load(Ordering::SeqCst)
    }

    /// Returns `true` once graceful shutdown has been initiated.
    pub fn is_shutdown(&self) -> bool {
        self.shutdown_flag.load(Ordering::SeqCst)
    }

    /// Stops accepting new connections and releases the local listener.
    pub fn shutdown(&mut self) {
        self.shutdown_flag.store(true, Ordering::SeqCst);
        if let Some(task) = self.accept_task.take() {
            task.abort();
        }
    }
}

impl Drop for TcpTunnelHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Starts a native async loopback TCP tunnel bound to `127.0.0.1:0` forwarding traffic to `target_addr`.
pub async fn start_tcp_tunnel(target_addr: impl Into<String>) -> Result<TcpTunnelHandle, String> {
    let target_addr = target_addr.into();
    if target_addr.trim().is_empty() {
        return Err("Tunnel target_addr must not be empty".to_string());
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind loopback tunnel listener: {e}"))?;
    let local_addr = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect tunnel local_addr: {e}"))?;

    let active_connections = Arc::new(AtomicUsize::new(0));
    let total_connections = Arc::new(AtomicUsize::new(0));
    let shutdown_flag = Arc::new(AtomicBool::new(false));

    let accept_active = Arc::clone(&active_connections);
    let accept_total = Arc::clone(&total_connections);
    let accept_shutdown = Arc::clone(&shutdown_flag);
    let accept_target = target_addr.clone();

    let accept_task = tokio::spawn(async move {
        while !accept_shutdown.load(Ordering::SeqCst) {
            match listener.accept().await {
                Ok((mut inbound, _peer)) => {
                    if accept_shutdown.load(Ordering::SeqCst) {
                        break;
                    }
                    accept_total.fetch_add(1, Ordering::SeqCst);
                    accept_active.fetch_add(1, Ordering::SeqCst);
                    let guard = ActiveConnGuard(Arc::clone(&accept_active));
                    let target = accept_target.clone();

                    tokio::spawn(async move {
                        let _guard = guard;
                        if let Ok(mut outbound) = TcpStream::connect(&target).await {
                            let _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await;
                        }
                    });
                }
                Err(_) => {
                    if accept_shutdown.load(Ordering::SeqCst) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            }
        }
    });

    Ok(TcpTunnelHandle {
        local_addr,
        target_addr,
        active_connections,
        total_connections,
        shutdown_flag,
        accept_task: Some(accept_task),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn loopback_tcp_tunnel_forwards_bidirectional_echo_and_tracks_connections() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("build tokio runtime");

        rt.block_on(async {
            // Start a real loopback echo server
            let echo_listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind echo server");
            let echo_addr = echo_listener.local_addr().expect("echo local_addr");

            let echo_task = tokio::spawn(async move {
                let (mut sock, _) = echo_listener.accept().await.expect("accept echo");
                let mut buf = [0u8; 256];
                let n = sock.read(&mut buf).await.expect("read echo");
                if n > 0 {
                    sock.write_all(&buf[..n]).await.expect("write echo");
                    sock.flush().await.expect("flush echo");
                }
            });

            // Start the tunnel pointing to the echo server
            let mut tunnel = start_tcp_tunnel(echo_addr.to_string())
                .await
                .expect("start_tcp_tunnel");
            assert_eq!(tunnel.target_addr(), echo_addr.to_string());
            assert_ne!(tunnel.local_port(), 0);
            assert!(!tunnel.is_shutdown());

            // Connect through the tunnel and verify echo roundtrip
            let mut client = TcpStream::connect(tunnel.local_addr())
                .await
                .expect("connect to tunnel");
            let payload = b"oxespace-native-tunnel-ping";
            client.write_all(payload).await.expect("write payload");
            client.flush().await.expect("flush payload");

            let mut echoed = vec![0u8; payload.len()];
            client.read_exact(&mut echoed).await.expect("read echoed");
            assert_eq!(echoed.as_slice(), payload);
            assert_eq!(tunnel.total_connections(), 1);

            drop(client);
            echo_task.await.expect("echo task join");

            // Wait briefly for forwarding task to observe EOF and decrement active counter
            for _ in 0..20 {
                if tunnel.active_connections() == 0 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert_eq!(tunnel.active_connections(), 0);

            tunnel.shutdown();
            assert!(tunnel.is_shutdown());
        });
    }

    #[test]
    fn rejects_empty_target_addr() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("build tokio runtime");

        rt.block_on(async {
            assert!(start_tcp_tunnel("   ").await.is_err());
        });
    }
}
