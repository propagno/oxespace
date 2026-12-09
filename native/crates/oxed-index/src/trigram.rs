//! In-memory trigram inverted index (`oxed-index`) for sub-millisecond substring
//! and case-insensitive pre-filtering across large workspaces.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const MAX_SNIPPET_CHARS: usize = 160;
const SNIPPET_CONTEXT_BEFORE: usize = 60;

/// A single substring match returned by [`TrigramIndex::query_substring`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrigramHit {
    /// Document identifier (typically a workspace-relative file path).
    pub doc_id: String,
    /// 1-based line number where the match begins.
    pub line: usize,
    /// 1-based character column where the match begins.
    pub column: usize,
    /// Bounded, UTF-8 safe line snippet containing the match.
    pub snippet: String,
}

/// Summary statistics for a [`TrigramIndex`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrigramStats {
    /// Total number of indexed documents.
    pub doc_count: usize,
    /// Number of distinct 3-byte trigrams currently stored.
    pub unique_trigrams: usize,
    /// Total number of `(trigram, doc_id)` posting entries across all lists.
    pub total_postings: usize,
}

#[derive(Debug, Clone)]
struct StoredDoc {
    doc_id: String,
    content: String,
    trigrams: Vec<[u8; 3]>,
}

/// In-memory trigram inverted index supporting incremental document upsert/removal
/// and fast smallest-first posting list intersection.
#[derive(Debug, Default, Clone)]
pub struct TrigramIndex {
    next_id: u32,
    id_by_doc: HashMap<String, u32>,
    docs: HashMap<u32, StoredDoc>,
    postings: HashMap<[u8; 3], Vec<u32>>,
    total_postings: usize,
}

impl TrigramIndex {
    /// Creates an empty trigram index.
    pub fn new() -> Self {
        Self::default()
    }

    /// Inserts or replaces a document in the index, incrementally updating posting lists.
    pub fn upsert_document(&mut self, doc_id: impl Into<String>, content: impl Into<String>) {
        let doc_id = doc_id.into();
        let content = content.into();

        if self.id_by_doc.contains_key(&doc_id) {
            self.remove_document(&doc_id);
        }

        let internal_id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);

        let folded = fold_lower(&content);
        let trigrams = extract_unique_trigrams(folded.as_bytes());

        for &tri in &trigrams {
            let list = self.postings.entry(tri).or_default();
            insert_sorted_unique(list, internal_id);
        }
        self.total_postings += trigrams.len();

        self.id_by_doc.insert(doc_id.clone(), internal_id);
        self.docs.insert(
            internal_id,
            StoredDoc {
                doc_id,
                content,
                trigrams,
            },
        );
    }

    /// Removes a document from the index, pruning any empty posting lists.
    /// Returns `true` if the document existed and was removed.
    pub fn remove_document(&mut self, doc_id: &str) -> bool {
        let Some(internal_id) = self.id_by_doc.remove(doc_id) else {
            return false;
        };
        let Some(stored) = self.docs.remove(&internal_id) else {
            return false;
        };

        for tri in stored.trigrams {
            let mut remove_key = false;
            if let Some(list) = self.postings.get_mut(&tri) {
                if let Ok(pos) = list.binary_search(&internal_id) {
                    list.remove(pos);
                    self.total_postings = self.total_postings.saturating_sub(1);
                }
                remove_key = list.is_empty();
            }
            if remove_key {
                self.postings.remove(&tri);
            }
        }

        true
    }

    /// Returns `true` if `doc_id` is currently indexed.
    pub fn contains_document(&self, doc_id: &str) -> bool {
        self.id_by_doc.contains_key(doc_id)
    }

    /// Removes all documents and postings from the index.
    pub fn clear(&mut self) {
        self.id_by_doc.clear();
        self.docs.clear();
        self.postings.clear();
        self.total_postings = 0;
        self.next_id = 0;
    }

    /// Returns current document, trigram, and posting statistics.
    pub fn stats(&self) -> TrigramStats {
        TrigramStats {
            doc_count: self.docs.len(),
            unique_trigrams: self.postings.len(),
            total_postings: self.total_postings,
        }
    }

    /// Queries the index for exact or case-insensitive substring matches.
    ///
    /// - Queries shorter than 3 folded UTF-8 bytes fall back to a linear scan over indexed docs.
    /// - Queries of 3+ bytes intersect posting lists smallest-first before verifying matches.
    pub fn query_substring(
        &self,
        needle: &str,
        case_sensitive: bool,
        limit: usize,
    ) -> Vec<TrigramHit> {
        if needle.is_empty() || limit == 0 || self.docs.is_empty() {
            return Vec::new();
        }

        let folded_needle = fold_lower(needle);
        let mut candidate_ids: Vec<u32> = if folded_needle.len() < 3 {
            self.docs.keys().copied().collect()
        } else {
            let query_trigrams = extract_unique_trigrams(folded_needle.as_bytes());
            let mut lists: Vec<&[u32]> = Vec::with_capacity(query_trigrams.len());
            for tri in &query_trigrams {
                match self.postings.get(tri) {
                    Some(list) if !list.is_empty() => lists.push(list.as_slice()),
                    _ => return Vec::new(),
                }
            }
            // Smallest-first posting list intersection minimizes work on common trigrams.
            lists.sort_unstable_by_key(|list| list.len());

            let mut acc = lists[0].to_vec();
            for list in &lists[1..] {
                acc = intersect_sorted(&acc, list);
                if acc.is_empty() {
                    return Vec::new();
                }
            }
            acc
        };

        // Deterministic document ordering by doc_id.
        candidate_ids.sort_by(|a, b| {
            let da = self.docs.get(a).map(|d| d.doc_id.as_str()).unwrap_or("");
            let db = self.docs.get(b).map(|d| d.doc_id.as_str()).unwrap_or("");
            da.cmp(db)
        });

        let multiline = needle.contains('\n');
        let mut hits = Vec::new();

        for internal_id in candidate_ids {
            if hits.len() >= limit {
                break;
            }
            let Some(doc) = self.docs.get(&internal_id) else {
                continue;
            };

            if multiline {
                collect_multiline_hits(
                    doc,
                    needle,
                    &folded_needle,
                    case_sensitive,
                    limit,
                    &mut hits,
                );
            } else {
                collect_line_hits(
                    doc,
                    needle,
                    &folded_needle,
                    case_sensitive,
                    limit,
                    &mut hits,
                );
            }
        }

        hits
    }
}

/// Context-independent Unicode lowercase folding.
///
/// Because `char::to_lowercase` is applied per character independently of context,
/// this function is a string homomorphism (`fold(a + b) == fold(a) + fold(b)`),
/// guaranteeing that every trigram of `fold(needle)` is present in `fold(content)`
/// for both case-sensitive and case-insensitive substring queries.
fn fold_lower(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        for lc in ch.to_lowercase() {
            out.push(lc);
        }
    }
    out
}

/// Folds `text` to lowercase while recording for each byte of the folded string
/// the corresponding starting byte offset in `text`.
fn fold_lower_with_map(text: &str) -> (String, Vec<usize>) {
    let mut folded = String::with_capacity(text.len());
    let mut byte_map = Vec::with_capacity(text.len());
    for (orig_byte, ch) in text.char_indices() {
        for lc in ch.to_lowercase() {
            let mut buf = [0u8; 4];
            let encoded = lc.encode_utf8(&mut buf);
            folded.push_str(encoded);
            for _ in 0..encoded.len() {
                byte_map.push(orig_byte);
            }
        }
    }
    (folded, byte_map)
}

fn extract_unique_trigrams(bytes: &[u8]) -> Vec<[u8; 3]> {
    if bytes.len() < 3 {
        return Vec::new();
    }
    let mut trigrams: Vec<[u8; 3]> = bytes
        .windows(3)
        .map(|w| [w[0], w[1], w[2]])
        .collect();
    trigrams.sort_unstable();
    trigrams.dedup();
    trigrams
}

fn insert_sorted_unique(list: &mut Vec<u32>, value: u32) {
    if list.last().map_or(true, |&last| last < value) {
        list.push(value);
        return;
    }
    if let Err(pos) = list.binary_search(&value) {
        list.insert(pos, value);
    }
}

fn intersect_sorted(smaller: &[u32], larger: &[u32]) -> Vec<u32> {
    if smaller.is_empty() || larger.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(smaller.len().min(larger.len()));
    // Use binary search when one list is much larger than the other.
    if smaller.len().saturating_mul(8) < larger.len() {
        for &id in smaller {
            if larger.binary_search(&id).is_ok() {
                out.push(id);
            }
        }
        return out;
    }
    let (mut i, mut j) = (0usize, 0usize);
    while i < smaller.len() && j < larger.len() {
        match smaller[i].cmp(&larger[j]) {
            std::cmp::Ordering::Equal => {
                out.push(smaller[i]);
                i += 1;
                j += 1;
            }
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
        }
    }
    out
}

fn collect_line_hits(
    doc: &StoredDoc,
    needle: &str,
    folded_needle: &str,
    case_sensitive: bool,
    limit: usize,
    hits: &mut Vec<TrigramHit>,
) {
    for (idx, raw_line) in doc.content.lines().enumerate() {
        if hits.len() >= limit {
            break;
        }
        let line = raw_line.trim_end_matches('\r');
        let match_byte = find_in_line(line, needle, folded_needle, case_sensitive);
        if let Some(orig_byte) = match_byte {
            let column = line[..orig_byte].chars().count() + 1;
            hits.push(TrigramHit {
                doc_id: doc.doc_id.clone(),
                line: idx + 1,
                column,
                snippet: build_snippet(line, orig_byte),
            });
        }
    }
}

fn collect_multiline_hits(
    doc: &StoredDoc,
    needle: &str,
    folded_needle: &str,
    case_sensitive: bool,
    limit: usize,
    hits: &mut Vec<TrigramHit>,
) {
    if hits.len() >= limit {
        return;
    }
    let match_byte = if case_sensitive {
        doc.content.find(needle)
    } else if doc.content.is_ascii() && needle.is_ascii() {
        doc.content.to_ascii_lowercase().find(folded_needle)
    } else {
        let (folded, map) = fold_lower_with_map(&doc.content);
        folded.find(folded_needle).map(|pos| map[pos])
    };

    if let Some(orig_byte) = match_byte {
        let prefix = &doc.content[..orig_byte];
        let line_no = prefix.bytes().filter(|&b| b == b'\n').count() + 1;
        let line_start = prefix.rfind('\n').map(|p| p + 1).unwrap_or(0);
        let line_end = doc.content[line_start..]
            .find('\n')
            .map(|rel| line_start + rel)
            .unwrap_or(doc.content.len());
        let line = doc.content[line_start..line_end].trim_end_matches('\r');
        let rel_byte = (orig_byte - line_start).min(line.len());
        let column = line[..rel_byte].chars().count() + 1;
        hits.push(TrigramHit {
            doc_id: doc.doc_id.clone(),
            line: line_no,
            column,
            snippet: build_snippet(line, rel_byte),
        });
    }
}

fn find_in_line(
    line: &str,
    needle: &str,
    folded_needle: &str,
    case_sensitive: bool,
) -> Option<usize> {
    if case_sensitive {
        return line.find(needle);
    }
    if line.is_ascii() && needle.is_ascii() {
        return line.to_ascii_lowercase().find(folded_needle);
    }
    let (folded, map) = fold_lower_with_map(line);
    folded.find(folded_needle).map(|pos| map[pos])
}

/// Extracts a bounded, UTF-8 safe snippet centered near `match_byte`.
fn build_snippet(line: &str, match_byte: usize) -> String {
    let char_count = line.chars().count();
    if char_count <= MAX_SNIPPET_CHARS {
        return line.to_string();
    }

    let match_char_idx = line[..match_byte.min(line.len())].chars().count();
    let start_char = match_char_idx.saturating_sub(SNIPPET_CONTEXT_BEFORE);
    let end_char = (start_char + MAX_SNIPPET_CHARS).min(char_count);

    let start_byte = char_idx_to_byte(line, start_char);
    let end_byte = char_idx_to_byte(line, end_char);

    let mut snippet = String::new();
    if start_char > 0 {
        snippet.push_str("...");
    }
    snippet.push_str(&line[start_byte..end_byte]);
    if end_char < char_count {
        snippet.push_str("...");
    }
    snippet
}

fn char_idx_to_byte(s: &str, char_idx: usize) -> usize {
    s.char_indices()
        .nth(char_idx)
        .map(|(byte_idx, _)| byte_idx)
        .unwrap_or(s.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incremental_upsert_and_remove_updates_stats_and_queries() {
        let mut idx = TrigramIndex::new();
        assert_eq!(
            idx.stats(),
            TrigramStats {
                doc_count: 0,
                unique_trigrams: 0,
                total_postings: 0,
            }
        );

        idx.upsert_document("src/a.rs", "pub fn alpha_handler() -> bool { true }");
        idx.upsert_document("src/b.rs", "pub fn beta_handler() -> bool { false }");

        let stats_before = idx.stats();
        assert_eq!(stats_before.doc_count, 2);
        assert!(stats_before.unique_trigrams > 0);
        assert!(stats_before.total_postings >= stats_before.unique_trigrams);

        let hits = idx.query_substring("alpha_handler", true, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].doc_id, "src/a.rs");
        assert_eq!(hits[0].line, 1);
        assert_eq!(hits[0].column, 8);

        // Overwrite existing document with different content.
        idx.upsert_document("src/a.rs", "pub fn gamma_worker() -> usize { 42 }");
        assert_eq!(idx.stats().doc_count, 2);
        assert!(idx.query_substring("alpha_handler", true, 10).is_empty());
        let gamma_hits = idx.query_substring("gamma_worker", true, 10);
        assert_eq!(gamma_hits.len(), 1);
        assert_eq!(gamma_hits[0].doc_id, "src/a.rs");

        // Remove both documents and ensure posting lists are fully pruned.
        assert!(idx.remove_document("src/a.rs"));
        assert!(!idx.remove_document("src/a.rs"));
        assert!(idx.remove_document("src/b.rs"));
        assert_eq!(
            idx.stats(),
            TrigramStats {
                doc_count: 0,
                unique_trigrams: 0,
                total_postings: 0,
            }
        );
    }

    #[test]
    fn posting_list_intersection_filters_candidates_accurately() {
        let mut idx = TrigramIndex::new();
        for i in 0..50 {
            idx.upsert_document(
                format!("docs/common_{i:02}.txt"),
                "shared_prefix_common_token_and_more_text",
            );
        }
        idx.upsert_document(
            "docs/target.txt",
            "line 1\nshared_prefix_unique_needle_xyz\nline 3",
        );

        let hits = idx.query_substring("shared_prefix_unique_needle", true, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].doc_id, "docs/target.txt");
        assert_eq!(hits[0].line, 2);
        assert_eq!(hits[0].column, 1);
        assert!(hits[0].snippet.contains("unique_needle_xyz"));
    }

    #[test]
    fn case_sensitive_vs_case_insensitive_queries() {
        let mut idx = TrigramIndex::new();
        idx.upsert_document("src/service.ts", "export class WorkspaceManager {}\n");

        assert!(idx.query_substring("workspacemanager", true, 10).is_empty());
        let ci_hits = idx.query_substring("workspacemanager", false, 10);
        assert_eq!(ci_hits.len(), 1);
        assert_eq!(ci_hits[0].column, 14);
    }

    #[test]
    fn short_queries_use_linear_fallback_gracefully() {
        let mut idx = TrigramIndex::new();
        idx.upsert_document("a.txt", "x = 1\ny = 2");
        idx.upsert_document("b.txt", "z = 3\nxy = 4");

        let one_byte = idx.query_substring("x", true, 10);
        assert_eq!(one_byte.len(), 2);
        assert_eq!(one_byte[0].doc_id, "a.txt");
        assert_eq!(one_byte[1].doc_id, "b.txt");

        let two_bytes = idx.query_substring("XY", false, 10);
        assert_eq!(two_bytes.len(), 1);
        assert_eq!(two_bytes[0].doc_id, "b.txt");
        assert_eq!(two_bytes[0].line, 2);

        assert!(idx.query_substring("", false, 10).is_empty());
        assert!(idx.query_substring("x", false, 0).is_empty());
    }

    #[test]
    fn utf8_and_long_line_snippets_are_safe() {
        let mut idx = TrigramIndex::new();
        let long_prefix = "🚀".repeat(90);
        let long_suffix = "日本語".repeat(60);
        let content = format!("{long_prefix}CAFÉ_ÜBER_TARGET{long_suffix}");
        idx.upsert_document("unicode.md", content);

        // Case-insensitive search across accented UTF-8 characters.
        let hits = idx.query_substring("café_über", false, 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line, 1);
        assert_eq!(hits[0].column, 91);
        assert!(hits[0].snippet.contains("CAFÉ_ÜBER_TARGET"));
        assert!(hits[0].snippet.starts_with("..."));
        assert!(hits[0].snippet.ends_with("..."));

        // Case-sensitive search for CJK characters.
        let cjk_hits = idx.query_substring("日本語", true, 5);
        assert_eq!(cjk_hits.len(), 1);
        assert_eq!(cjk_hits[0].doc_id, "unicode.md");
    }

    #[test]
    fn respects_limit_and_multiline_queries() {
        let mut idx = TrigramIndex::new();
        idx.upsert_document("multi.rs", "fn a() {\n    let x = 1;\n}\nfn b() {\n    let x = 2;\n}");

        let limited = idx.query_substring("let x", true, 1);
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].line, 2);

        let multi = idx.query_substring("fn a() {\n    let x = 1;", true, 5);
        assert_eq!(multi.len(), 1);
        assert_eq!(multi[0].line, 1);
        assert_eq!(multi[0].column, 1);
    }
}
