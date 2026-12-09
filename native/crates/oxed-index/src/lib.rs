//! Native fuzzy subsequence ranker (`fzf`-style) and Okapi BM25 full-text document search engine (`oxed-index`).

pub mod bm25;
pub mod fuzzy;

pub use bm25::bm25_search;
pub use fuzzy::fuzzy_rank;
