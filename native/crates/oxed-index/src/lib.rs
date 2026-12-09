//! Native fuzzy subsequence ranker (`fzf`-style), Okapi BM25 full-text document search engine,
//! in-memory trigram inverted index, and structural code chunker (`oxed-index`).

pub mod bm25;
pub mod code_chunker;
pub mod fuzzy;
pub mod trigram;

pub use bm25::bm25_search;
pub use code_chunker::{
    chunk_source_file, detect_language, estimate_tokens, pack_chunks_to_budget, ChunkKind,
    ChunkOptions, CodeChunk, PackedContext, SourceLanguage,
};
pub use fuzzy::fuzzy_rank;
pub use trigram::{TrigramHit, TrigramIndex, TrigramStats};
