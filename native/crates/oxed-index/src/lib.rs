//! Native fuzzy subsequence ranker (`fzf`-style), Okapi BM25 full-text document search engine,
//! in-memory trigram inverted index, structural code chunker, cross-file symbol graph,
//! and dual-bounded weighted LRU cache (`oxed-index`).

pub mod bm25;
pub mod code_chunker;
pub mod fuzzy;
pub mod lru_cache;
pub mod symbol_graph;
pub mod trigram;

pub use bm25::bm25_search;
pub use code_chunker::{
    chunk_source_file, detect_language, estimate_tokens, pack_chunks_to_budget, ChunkKind,
    ChunkOptions, CodeChunk, PackedContext, SourceLanguage,
};
pub use fuzzy::fuzzy_rank;
pub use lru_cache::{CacheConfig, CacheStats, WeightedLruCache};
pub use symbol_graph::{RelatedFileHit, SymbolDef, SymbolGraph, SymbolKind, SymbolRef};
pub use trigram::{TrigramHit, TrigramIndex, TrigramStats};
