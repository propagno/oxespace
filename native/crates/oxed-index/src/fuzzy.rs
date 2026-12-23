//! Ultra-fast `fzf`-style fuzzy subsequence matcher with camelCase, path-boundary,
//! prefix, and consecutive-run bonuses (`oxed-index`).

use oxed_protocol::{FuzzyMatchEntry, FuzzyRankResult};

/// Scores and ranks candidate strings against `query`, returning top `limit` matches with highlight indices.
pub fn fuzzy_rank(query: &str, candidates: &[String], limit: Option<usize>) -> FuzzyRankResult {
    let cap = limit.unwrap_or(50).clamp(1, 1_000);
    let q_trimmed = query.trim();
    if q_trimmed.is_empty() {
        let matches = candidates
            .iter()
            .take(cap)
            .enumerate()
            .map(|(idx, text)| FuzzyMatchEntry {
                index: idx,
                text: text.clone(),
                score: 0,
                positions: Vec::new(),
            })
            .collect();
        return FuzzyRankResult { matches };
    }

    let q_chars: Vec<char> = q_trimmed.chars().map(|c| c.to_ascii_lowercase()).collect();
    let mut scored: Vec<FuzzyMatchEntry> = candidates
        .iter()
        .enumerate()
        .filter_map(|(idx, cand)| {
            let (score, positions) = score_candidate(&q_chars, cand)?;
            Some(FuzzyMatchEntry {
                index: idx,
                text: cand.clone(),
                score,
                positions,
            })
        })
        .collect();

    scored.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.text.len().cmp(&b.text.len()))
            .then_with(|| a.text.cmp(&b.text))
    });
    scored.truncate(cap);

    FuzzyRankResult { matches: scored }
}

fn score_candidate(q: &[char], candidate: &str) -> Option<(i32, Vec<usize>)> {
    let full = score_slice(q, candidate, 0);
    if let Some((dir, base)) = candidate.rsplit_once(['/', '\\']) {
        let base_char_offset = dir.chars().count() + 1;
        if let Some((base_score, base_pos)) = score_slice(q, base, base_char_offset) {
            let boosted = base_score + 25;
            return match full {
                Some((fs, fp)) if fs > boosted => Some((fs, fp)),
                _ => Some((boosted, base_pos)),
            };
        }
    }
    full
}

fn score_slice(q: &[char], slice: &str, char_offset: usize) -> Option<(i32, Vec<usize>)> {
    let c_chars: Vec<char> = slice.chars().collect();
    if q.len() > c_chars.len() {
        return None;
    }

    let mut positions = Vec::with_capacity(q.len());
    let mut qi = 0usize;
    let mut score: i32 = 0;
    let mut consecutive: i32 = 0;

    for (ci, &ch) in c_chars.iter().enumerate() {
        if qi >= q.len() {
            break;
        }
        if ch.to_ascii_lowercase() == q[qi] {
            positions.push(ci + char_offset);
            score += 10;

            if ci == 0 {
                score += 20; // exact start of segment/basename
            } else {
                let prev = c_chars[ci - 1];
                if matches!(prev, '/' | '\\' | '-' | '_' | '.' | ' ') {
                    score += 16; // word/path segment boundary
                } else if prev.is_ascii_lowercase() && ch.is_ascii_uppercase() {
                    score += 14; // camelCase boundary
                }
            }

            if positions.len() >= 2 {
                let prev_pos = positions[positions.len() - 2];
                let cur_pos = ci + char_offset;
                if cur_pos == prev_pos + 1 {
                    consecutive += 1;
                    score += 8 * consecutive;
                } else {
                    consecutive = 0;
                    score -= (cur_pos - prev_pos).min(12) as i32;
                }
            }
            qi += 1;
        }
    }

    if qi != q.len() {
        return None;
    }

    // Prefer shorter candidates on equal match quality
    score -= (c_chars.len().saturating_sub(q.len()) / 4) as i32;
    Some((score, positions))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_boundary_and_prefix_matches_higher() {
        let items = vec![
            "electron/main/services/terminal/daemon-pty.ts".to_string(),
            "src/components/DatePicker.tsx".to_string(),
            "docs/random_notes_about_pty.md".to_string(),
        ];
        let res = fuzzy_rank("dpty", &items, Some(10));
        assert!(!res.matches.is_empty());
        assert_eq!(res.matches[0].text, "electron/main/services/terminal/daemon-pty.ts");
        assert_eq!(res.matches[0].positions.len(), 4);
    }
}
