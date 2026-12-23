//! Embedded ripgrep file search (`grep-searcher` + `ignore`) and parallel native transcript discovery/search.

pub mod context_ranker;
pub mod dep_graph;
pub mod diagnostics_parser;
pub mod files;
pub mod glob_matcher;
pub mod markdown;
pub mod sessions;
pub mod symbols;
pub mod thread_extract;
pub mod usage;

pub use context_ranker::{
    import_hop_score, rank_context_candidates, recency_decay, ContextCandidate, RankedContextItem,
    RankingWeights, ScoreBreakdown, DEFAULT_HALF_LIFE_SECS,
};
pub use dep_graph::{
    build_import_graph, compute_blast_radius, detect_cycles, topological_layers, BlastRadiusEntry,
    BlastRadiusReport, ImportEdge, ImportGraph, ImportKind,
};
pub use diagnostics_parser::{
    parse_diagnostics, DiagnosticEntry, DiagnosticReport, DiagnosticSeverity, DiagnosticTool,
};
pub use files::{list_workspace_files, search_workspace_files};
pub use glob_matcher::{GlobPattern, IgnoreMatcher, IgnoreRule, MatchOutcome};
pub use markdown::parse_markdown_outline;
pub use sessions::{discover_native_sessions, search_transcripts, search_transcripts_until};
pub use symbols::index_workspace_symbols;
pub use thread_extract::{
    extract_github_pr_refs, extract_linked_prs_from_events, extract_thread_media_from_events,
};
pub use usage::aggregate_usage;
