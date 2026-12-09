//! Embedded ripgrep file search (`grep-searcher` + `ignore`) and parallel native transcript discovery/search.

pub mod files;
pub mod markdown;
pub mod sessions;
pub mod symbols;
pub mod usage;

pub use files::{list_workspace_files, search_workspace_files};
pub use markdown::parse_markdown_outline;
pub use sessions::{discover_native_sessions, search_transcripts};
pub use symbols::index_workspace_symbols;
pub use usage::aggregate_usage;
