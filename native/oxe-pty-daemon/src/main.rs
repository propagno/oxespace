mod batcher;
mod chat_batch;
mod chat_git;
mod chat_history;
mod chat_resources;
#[cfg(any(test, all(windows, target_arch = "x86_64")))]
mod conpty_host;
mod da1;
pub use oxed_git as git_fast;
mod job;
mod metrics;
mod mode_tracker;
mod outbound;
pub use oxed_protocol as protocol;
mod pty;
mod ring_buffer;
mod rpc_remote;
mod rpc_wave2;
mod rpc_wave3;
mod rpc_wave4;
mod screen;
mod server;
pub use oxed_search as sessions;

use protocol::PTY_DAEMON_DEFAULT_IDLE_SHUTDOWN_MS;
use server::{run_server, ServerConfig};

#[tokio::main]
async fn main() {
    let endpoint = std::env::var("OXESPACE_PTY_DAEMON_ENDPOINT").unwrap_or_default();
    let token = std::env::var("OXESPACE_PTY_DAEMON_TOKEN").unwrap_or_default();
    let idle_shutdown_ms = std::env::var("OXESPACE_PTY_DAEMON_IDLE_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(PTY_DAEMON_DEFAULT_IDLE_SHUTDOWN_MS);

    #[cfg(all(windows, target_arch = "x86_64"))]
    conpty_host::prepare();
    let config = ServerConfig {
        endpoint,
        token,
        idle_shutdown_ms,
    };

    if let Err(err) = run_server(config).await {
        eprintln!("[oxe-pty-daemon] fatal: {err}");
        std::process::exit(1);
    }
}
