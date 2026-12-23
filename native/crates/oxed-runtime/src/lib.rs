//! Native runtime engines for OXESpace (Wave H):
//! - Zero-spawn Docker/Podman Engine API client over local Named Pipe (`\\.\pipe\docker_engine`) or Unix socket (`/var/run/docker.sock`)
//! - Native 5-field Cron expression validator & next-run calculator
//! - High-throughput SSE/NDJSON stream batch parser

pub mod agents;
pub mod cron_eval;
pub mod cron_runner;
pub mod docker_full;
pub mod docker_socket;
pub mod env_audit;
pub mod env_resolver;
pub mod journal_wal;
pub mod log_ring;
pub mod metrics_calc;
pub mod pane_layout;
pub mod stream_batch;
pub mod supervisor;
pub mod watcher;

pub use agents::classify_agent_screen;
pub use cron_eval::evaluate_cron;
pub use cron_runner::CronRunnerEngine;
pub use docker_full::{
    assert_container_id, build_container_action_request, parse_containers_json, ContainerAction,
    ContainerPort, FullDockerContainer,
};
pub use docker_socket::list_docker_containers;
pub use env_audit::parse_env_file;
pub use env_resolver::{
    deduplicate_path, expand_env_vars, resolve_shell_env, EnvMergeOptions, EnvPlatform,
    ExpandResult, ResolvedEnv,
};
pub use journal_wal::{crc32_ieee, JournalWal};
pub use log_ring::{
    classify_severity, strip_ansi, LogEntry, LogFilter, LogPage, LogSeverity, LogStream,
    StructuredLogRing,
};
pub use metrics_calc::compute_latency_stats;
pub use pane_layout::{
    FocusDirection, LayoutError, PaneNode, PaneRect, PaneTree, SplitDirection, MAX_SPLIT_RATIO,
    MIN_SPLIT_RATIO,
};
pub use stream_batch::parse_sse_batch;
pub use supervisor::{
    evaluate_readiness_probe, BackoffPolicy, ProbeEvaluation, ProbeObservation, ProcessSupervisor,
    ReadinessProbe, RestartPolicy, ServicePhase, ServiceSpec, ServiceState, SupervisorAction,
    SupervisorError,
};
pub use watcher::{diff_workspace_trees, snapshot_workspace_tree};
