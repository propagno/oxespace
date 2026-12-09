//! Native runtime engines for OXESpace (Wave H):
//! - Zero-spawn Docker/Podman Engine API client over local Named Pipe (`\\.\pipe\docker_engine`) or Unix socket (`/var/run/docker.sock`)
//! - Native 5-field Cron expression validator & next-run calculator
//! - High-throughput SSE/NDJSON stream batch parser

pub mod agents;
pub mod cron_eval;
pub mod docker_socket;
pub mod env_audit;
pub mod metrics_calc;
pub mod stream_batch;
pub mod watcher;

pub use agents::classify_agent_screen;
pub use cron_eval::evaluate_cron;
pub use env_audit::parse_env_file;
pub use metrics_calc::compute_latency_stats;
pub use watcher::{diff_workspace_trees, snapshot_workspace_tree};
pub use docker_socket::list_docker_containers;
pub use stream_batch::parse_sse_batch;
