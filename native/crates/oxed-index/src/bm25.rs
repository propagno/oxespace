//! Okapi BM25 (`k1 = 1.5`, `b = 0.75`) full-text document & session ranker (`oxed-index`).

use oxed_protocol::{Bm25DocumentInput, Bm25HitEntry, Bm25SearchResult};
use std::collections::{HashMap, HashSet};

const K1: f64 = 1.5;
const B: f64 = 0.75;

/// Ranks documents against `query` using exact Okapi BM25 TF-IDF scoring.
pub fn bm25_search(
    query: &str,
    documents: &[Bm25DocumentInput],
    limit: Option<usize>,
) -> Bm25SearchResult {
    let cap = limit.unwrap_or(20).clamp(1, 500);
    let query_terms = tokenize(query);
    if query_terms.is_empty() || documents.is_empty() {
        return Bm25SearchResult { hits: Vec::new() };
    }
    let unique_query: Vec<String> = {
        let mut seen = HashSet::new();
        query_terms
            .into_iter()
            .filter(|t| seen.insert(t.clone()))
            .collect()
    };

    let n = documents.len() as f64;
    let mut doc_term_freqs: Vec<HashMap<String, usize>> = Vec::with_capacity(documents.len());
    let mut doc_lengths: Vec<usize> = Vec::with_capacity(documents.len());
    let mut df: HashMap<String, usize> = HashMap::new();

    for doc in documents {
        let tokens = tokenize(&doc.text);
        doc_lengths.push(tokens.len());
        let mut tf: HashMap<String, usize> = HashMap::new();
        for tok in tokens {
            *tf.entry(tok).or_insert(0) += 1;
        }
        for term in tf.keys() {
            if unique_query.contains(term) {
                *df.entry(term.clone()).or_insert(0) += 1;
            }
        }
        doc_term_freqs.push(tf);
    }

    let avg_dl = (doc_lengths.iter().sum::<usize>() as f64 / n).max(1.0);
    let mut hits = Vec::new();

    for (idx, doc) in documents.iter().enumerate() {
        let dl = doc_lengths[idx] as f64;
        let tf_map = &doc_term_freqs[idx];
        let mut score = 0.0f64;
        let mut matched_terms = Vec::new();

        for term in &unique_query {
            let tf = *tf_map.get(term).unwrap_or(&0) as f64;
            if tf <= 0.0 {
                continue;
            }
            matched_terms.push(term.clone());
            let doc_freq = *df.get(term).unwrap_or(&0) as f64;
            let idf = ((n - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln();
            let denom = tf + K1 * (1.0 - B + B * (dl / avg_dl));
            score += idf * (tf * (K1 + 1.0)) / denom;
        }

        if score > 0.0 {
            hits.push(Bm25HitEntry {
                id: doc.id.clone(),
                score: (score * 10_000.0).round() / 10_000.0,
                matched_terms,
            });
        }
    }

    hits.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| a.id.cmp(&b.id)));
    hits.truncate(cap);
    Bm25SearchResult { hits }
}

fn tokenize(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|s| s.len() >= 2)
        .map(|s| s.to_ascii_lowercase())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_most_relevant_document_first() {
        let docs = vec![
            Bm25DocumentInput {
                id: "doc-1".to_string(),
                text: "Rust PTY daemon with Windows Job Objects and VT100 screen".to_string(),
            },
            Bm25DocumentInput {
                id: "doc-2".to_string(),
                text: "PostgreSQL query editor and explain plan viewer".to_string(),
            },
            Bm25DocumentInput {
                id: "doc-3".to_string(),
                text: "Rust Rust Rust native daemon daemon Job Objects".to_string(),
            },
        ];
        let res = bm25_search("rust job objects", &docs, Some(5));
        assert_eq!(res.hits.len(), 2);
        assert!(res.hits[0].score >= res.hits[1].score);
        assert!(res.hits.iter().all(|h| h.id != "doc-2"));
    }
}
