//! Multi-signal AI context ranker.
//!
//! Fuses five orthogonal relevance signals into a deterministic top-K ranking
//! with full per-signal [`ScoreBreakdown`] explanations:
//! 1. Text relevance (`0.0..=1.0`)
//! 2. Recency exponential decay parameterized by `half_life_secs`
//! 3. Git-dirty / modified workspace boost
//! 4. Import-graph hop proximity (`1.0 / (1.0 + hops)`)
//! 5. Symbol-match boost (`0.0..=1.0`)

use serde::{Deserialize, Serialize};

/// Default recency half-life: 24 hours in seconds.
pub const DEFAULT_HALF_LIFE_SECS: f64 = 86_400.0;

/// A candidate file or artifact to score for AI context assembly.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContextCandidate {
    /// Canonical workspace-relative path (also used as the final deterministic tie-breaker).
    pub path: String,
    /// Normalized text relevance score in `[0.0, 1.0]` (clamped during ranking).
    pub text_relevance: f64,
    /// Last modification timestamp in Unix epoch seconds (`None` if unknown).
    pub modified_epoch_secs: Option<u64>,
    /// Whether the file has uncommitted changes in git.
    pub is_git_dirty: bool,
    /// Shortest hop distance from active focus file(s) in the import graph
    /// (`Some(0)` = focus file, `Some(1)` = direct import/dependent, `None` = disconnected).
    pub import_hops: Option<usize>,
    /// Symbol-match strength in `[0.0, 1.0]` (clamped during ranking).
    pub symbol_match: f64,
}

/// Configurable signal weights and decay parameters for [`rank_context_candidates`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RankingWeights {
    /// Weight applied to text relevance.
    pub text_relevance: f64,
    /// Weight applied to recency exponential decay.
    pub recency: f64,
    /// Weight applied to the git-dirty boost.
    pub git_dirty: f64,
    /// Weight applied to import-graph proximity (`1 / (1 + hops)`).
    pub import_proximity: f64,
    /// Weight applied to symbol-match strength.
    pub symbol_match: f64,
    /// Half-life in seconds for recency exponential decay.
    pub half_life_secs: f64,
}

impl Default for RankingWeights {
    fn default() -> Self {
        Self {
            text_relevance: 0.40,
            recency: 0.15,
            git_dirty: 0.15,
            import_proximity: 0.15,
            symbol_match: 0.15,
            half_life_secs: DEFAULT_HALF_LIFE_SECS,
        }
    }
}

/// Per-signal raw values and normalized weighted contributions explaining a candidate's score.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScoreBreakdown {
    /// Clamped text relevance signal in `[0.0, 1.0]`.
    pub text_signal: f64,
    /// Exponential recency decay signal in `[0.0, 1.0]`.
    pub recency_signal: f64,
    /// Git-dirty signal (`1.0` if dirty, `0.0` otherwise).
    pub git_dirty_signal: f64,
    /// Import-graph proximity signal (`1.0 / (1.0 + hops)` or `0.0` if disconnected).
    pub import_proximity_signal: f64,
    /// Clamped symbol-match signal in `[0.0, 1.0]`.
    pub symbol_match_signal: f64,
    /// Normalized weighted contribution of text relevance to the final score.
    pub text_contribution: f64,
    /// Normalized weighted contribution of recency decay to the final score.
    pub recency_contribution: f64,
    /// Normalized weighted contribution of git-dirty boost to the final score.
    pub git_dirty_contribution: f64,
    /// Normalized weighted contribution of import proximity to the final score.
    pub import_proximity_contribution: f64,
    /// Normalized weighted contribution of symbol-match boost to the final score.
    pub symbol_match_contribution: f64,
}

/// A ranked context item with its 1-based rank, fused score, and signal breakdown.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RankedContextItem {
    /// 1-based rank position in the returned top-K list.
    pub rank: usize,
    /// Workspace-relative path of the candidate.
    pub path: String,
    /// Fused final score in `[0.0, 1.0]` equal to the sum of all five contributions.
    pub score: f64,
    /// Detailed per-signal breakdown explaining `score`.
    pub breakdown: ScoreBreakdown,
}

/// Computes exponential recency decay `0.5^(age / half_life_secs)` in `[0.0, 1.0]`.
///
/// - Returns `0.0` when `modified_epoch_secs` is `None`.
/// - Clamps future timestamps (`modified > now`) to age `0` (score `1.0`).
/// - Handles non-positive or non-finite `half_life_secs` safely without NaN.
pub fn recency_decay(
    modified_epoch_secs: Option<u64>,
    now_epoch_secs: u64,
    half_life_secs: f64,
) -> f64 {
    let Some(modified) = modified_epoch_secs else {
        return 0.0;
    };
    let age_secs = now_epoch_secs.saturating_sub(modified) as f64;
    if age_secs == 0.0 {
        return 1.0;
    }
    if !half_life_secs.is_finite() || half_life_secs <= 0.0 {
        return 0.0;
    }
    let decay = 0.5_f64.powf(age_secs / half_life_secs);
    clamp_unit(decay)
}

/// Computes import-graph proximity `1.0 / (1.0 + hops)` (or `0.0` if disconnected).
pub fn import_hop_score(hops: Option<usize>) -> f64 {
    match hops {
        Some(h) => 1.0 / (1.0 + h as f64),
        None => 0.0,
    }
}

/// Scores, sorts, and returns the deterministic top-`top_k` candidates.
///
/// Ordering rules (all strictly total and deterministic):
/// 1. `score` descending
/// 2. `breakdown.text_signal` descending
/// 3. `breakdown.import_proximity_signal` descending
/// 4. `path` ascending (lexicographical)
pub fn rank_context_candidates(
    candidates: &[ContextCandidate],
    weights: &RankingWeights,
    now_epoch_secs: u64,
    top_k: usize,
) -> Vec<RankedContextItem> {
    if top_k == 0 || candidates.is_empty() {
        return Vec::new();
    }

    let w_text = sanitize_weight(weights.text_relevance);
    let w_recency = sanitize_weight(weights.recency);
    let w_dirty = sanitize_weight(weights.git_dirty);
    let w_import = sanitize_weight(weights.import_proximity);
    let w_symbol = sanitize_weight(weights.symbol_match);
    let total_weight = w_text + w_recency + w_dirty + w_import + w_symbol;

    let (nw_text, nw_recency, nw_dirty, nw_import, nw_symbol) = if total_weight > 0.0 {
        (
            w_text / total_weight,
            w_recency / total_weight,
            w_dirty / total_weight,
            w_import / total_weight,
            w_symbol / total_weight,
        )
    } else {
        (0.0, 0.0, 0.0, 0.0, 0.0)
    };

    let mut ranked: Vec<RankedContextItem> = candidates
        .iter()
        .map(|candidate| {
            let text_signal = clamp_unit(candidate.text_relevance);
            let recency_signal = recency_decay(
                candidate.modified_epoch_secs,
                now_epoch_secs,
                weights.half_life_secs,
            );
            let git_dirty_signal = if candidate.is_git_dirty { 1.0 } else { 0.0 };
            let import_proximity_signal = import_hop_score(candidate.import_hops);
            let symbol_match_signal = clamp_unit(candidate.symbol_match);

            let text_contribution = text_signal * nw_text;
            let recency_contribution = recency_signal * nw_recency;
            let git_dirty_contribution = git_dirty_signal * nw_dirty;
            let import_proximity_contribution = import_proximity_signal * nw_import;
            let symbol_match_contribution = symbol_match_signal * nw_symbol;

            let score = clamp_unit(
                text_contribution
                    + recency_contribution
                    + git_dirty_contribution
                    + import_proximity_contribution
                    + symbol_match_contribution,
            );

            RankedContextItem {
                rank: 0,
                path: candidate.path.clone(),
                score,
                breakdown: ScoreBreakdown {
                    text_signal,
                    recency_signal,
                    git_dirty_signal,
                    import_proximity_signal,
                    symbol_match_signal,
                    text_contribution,
                    recency_contribution,
                    git_dirty_contribution,
                    import_proximity_contribution,
                    symbol_match_contribution,
                },
            }
        })
        .collect();

    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.breakdown.text_signal.total_cmp(&a.breakdown.text_signal))
            .then_with(|| {
                b.breakdown
                    .import_proximity_signal
                    .total_cmp(&a.breakdown.import_proximity_signal)
            })
            .then_with(|| a.path.cmp(&b.path))
    });

    ranked.truncate(top_k);
    for (idx, item) in ranked.iter_mut().enumerate() {
        item.rank = idx + 1;
    }
    ranked
}

fn clamp_unit(value: f64) -> f64 {
    if !value.is_finite() {
        0.0
    } else {
        value.clamp(0.0, 1.0)
    }
}

fn sanitize_weight(weight: f64) -> f64 {
    if !weight.is_finite() || weight < 0.0 {
        0.0
    } else {
        weight
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_700_000_000;

    fn approx_eq(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn recency_decay_follows_half_life() {
        let half_life = 3_600.0; // 1 hour
        assert!(approx_eq(recency_decay(Some(NOW), NOW, half_life), 1.0));
        assert!(approx_eq(
            recency_decay(Some(NOW - 3_600), NOW, half_life),
            0.5
        ));
        assert!(approx_eq(
            recency_decay(Some(NOW - 7_200), NOW, half_life),
            0.25
        ));
        assert!(approx_eq(
            recency_decay(Some(NOW + 500), NOW, half_life),
            1.0
        ));
        assert!(approx_eq(recency_decay(None, NOW, half_life), 0.0));
        assert!(approx_eq(recency_decay(Some(NOW - 10), NOW, 0.0), 0.0));
    }

    #[test]
    fn import_hop_distance_formula() {
        assert!(approx_eq(import_hop_score(Some(0)), 1.0));
        assert!(approx_eq(import_hop_score(Some(1)), 0.5));
        assert!(approx_eq(import_hop_score(Some(2)), 1.0 / 3.0));
        assert!(approx_eq(import_hop_score(Some(3)), 0.25));
        assert!(approx_eq(import_hop_score(None), 0.0));
    }

    #[test]
    fn multi_signal_fusion_and_breakdown_sum() {
        let weights = RankingWeights {
            text_relevance: 0.40,
            recency: 0.15,
            git_dirty: 0.15,
            import_proximity: 0.15,
            symbol_match: 0.15,
            half_life_secs: 3_600.0,
        };

        let candidates = vec![
            ContextCandidate {
                path: "src/low_text_but_hot.rs".to_string(),
                text_relevance: 0.50,
                modified_epoch_secs: Some(NOW),
                is_git_dirty: true,
                import_hops: Some(0),
                symbol_match: 1.0,
            },
            ContextCandidate {
                path: "src/high_text_cold.rs".to_string(),
                text_relevance: 0.95,
                modified_epoch_secs: Some(NOW - 36_000),
                is_git_dirty: false,
                import_hops: None,
                symbol_match: 0.0,
            },
            ContextCandidate {
                path: "src/mid_neighbor.rs".to_string(),
                text_relevance: 0.70,
                modified_epoch_secs: Some(NOW - 3_600),
                is_git_dirty: false,
                import_hops: Some(1),
                symbol_match: 0.5,
            },
        ];

        let ranked = rank_context_candidates(&candidates, &weights, NOW, 10);
        assert_eq!(ranked.len(), 3);
        assert_eq!(ranked[0].path, "src/low_text_but_hot.rs");
        assert_eq!(ranked[0].rank, 1);
        assert_eq!(ranked[1].path, "src/mid_neighbor.rs");
        assert_eq!(ranked[1].rank, 2);
        assert_eq!(ranked[2].path, "src/high_text_cold.rs");
        assert_eq!(ranked[2].rank, 3);

        // Expected score for `src/low_text_but_hot.rs`:
        // 0.50*0.40 + 1.0*0.15 + 1.0*0.15 + 1.0*0.15 + 1.0*0.15 = 0.80
        assert!(approx_eq(ranked[0].score, 0.80));

        // Every item's breakdown contributions must sum to its final score.
        for item in &ranked {
            let b = &item.breakdown;
            let sum = b.text_contribution
                + b.recency_contribution
                + b.git_dirty_contribution
                + b.import_proximity_contribution
                + b.symbol_match_contribution;
            assert!(approx_eq(item.score, sum));
        }
    }

    #[test]
    fn deterministic_tie_breaking_and_top_k_truncation() {
        let weights = RankingWeights::default();
        let candidates = vec![
            ContextCandidate {
                path: "src/z_file.rs".to_string(),
                text_relevance: 0.8,
                modified_epoch_secs: Some(NOW),
                is_git_dirty: true,
                import_hops: Some(1),
                symbol_match: 0.5,
            },
            ContextCandidate {
                path: "src/a_file.rs".to_string(),
                text_relevance: 0.8,
                modified_epoch_secs: Some(NOW),
                is_git_dirty: true,
                import_hops: Some(1),
                symbol_match: 0.5,
            },
            ContextCandidate {
                path: "src/m_file.rs".to_string(),
                text_relevance: 0.8,
                modified_epoch_secs: Some(NOW),
                is_git_dirty: true,
                import_hops: Some(1),
                symbol_match: 0.5,
            },
        ];

        let top_two = rank_context_candidates(&candidates, &weights, NOW, 2);
        assert_eq!(top_two.len(), 2);
        assert_eq!(top_two[0].path, "src/a_file.rs");
        assert_eq!(top_two[0].rank, 1);
        assert_eq!(top_two[1].path, "src/m_file.rs");
        assert_eq!(top_two[1].rank, 2);

        // Reversed input order produces identical output.
        let mut reversed = candidates.clone();
        reversed.reverse();
        let top_two_rev = rank_context_candidates(&reversed, &weights, NOW, 2);
        assert_eq!(top_two, top_two_rev);
    }

    #[test]
    fn handles_non_finite_and_out_of_range_inputs() {
        let weights = RankingWeights {
            text_relevance: 2.0,
            recency: -1.0,
            git_dirty: f64::NAN,
            import_proximity: 2.0,
            symbol_match: 0.0,
            half_life_secs: f64::INFINITY,
        };
        let candidates = vec![ContextCandidate {
            path: "src/edge.rs".to_string(),
            text_relevance: 1.5,
            modified_epoch_secs: Some(NOW - 100),
            is_git_dirty: true,
            import_hops: Some(0),
            symbol_match: f64::NAN,
        }];

        let ranked = rank_context_candidates(&candidates, &weights, NOW, 5);
        assert_eq!(ranked.len(), 1);
        assert!(approx_eq(ranked[0].breakdown.text_signal, 1.0));
        assert!(approx_eq(ranked[0].breakdown.symbol_match_signal, 0.0));
        // Normalized weights: text = 0.5, import = 0.5 => 1.0*0.5 + 1.0*0.5 = 1.0.
        assert!(approx_eq(ranked[0].score, 1.0));

        // top_k = 0 returns empty vec.
        assert!(rank_context_candidates(&candidates, &weights, NOW, 0).is_empty());
    }

    #[test]
    fn serde_camel_case_roundtrip() {
        let weights = RankingWeights::default();
        let candidate = ContextCandidate {
            path: "src/lib.rs".to_string(),
            text_relevance: 0.9,
            modified_epoch_secs: Some(NOW),
            is_git_dirty: true,
            import_hops: Some(1),
            symbol_match: 0.75,
        };
        let ranked = rank_context_candidates(&[candidate.clone()], &weights, NOW, 1);

        let cand_json = serde_json::to_string(&candidate).expect("serialize candidate");
        assert!(cand_json.contains("textRelevance"));
        assert!(cand_json.contains("isGitDirty"));
        assert!(cand_json.contains("importHops"));

        let item_json = serde_json::to_string(&ranked[0]).expect("serialize ranked item");
        assert!(item_json.contains("importProximityContribution"));
        let decoded: RankedContextItem =
            serde_json::from_str(&item_json).expect("deserialize ranked item");
        assert_eq!(ranked[0].rank, decoded.rank);
        assert_eq!(ranked[0].path, decoded.path);
        assert!((ranked[0].score - decoded.score).abs() < 1e-12);
        assert!(
            (ranked[0].breakdown.symbol_match_contribution
                - decoded.breakdown.symbol_match_contribution)
                .abs()
                < 1e-12
        );
    }
}
