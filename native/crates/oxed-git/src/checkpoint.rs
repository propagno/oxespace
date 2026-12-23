//! Count changes between pre/post images, without loading repository state or
//! constructing a patch. Mirrors shared/lineDiff.ts (including terminal LF).

use std::collections::HashMap;

const MAX_EDITS: usize = 2_000;
const MAX_LINES: usize = 131_072;
const FILTER_LINES: std::ops::RangeInclusive<usize> = 256..=65_536;

// As in countLineChanges, values absent from the other image cannot belong
// to an LCS. Keep all occurrences of shared values in their original order.
fn filter_candidates<'a>(a: &mut Vec<&'a str>, b: &mut Vec<&'a str>) {
    let mut shared = HashMap::new();
    for &line in a.iter() {
        shared.insert(line, false);
    }
    b.retain(|line| match shared.get_mut(line) {
        Some(seen) => {
            *seen = true;
            true
        }
        None => false,
    });
    a.retain(|line| shared[line]);
}

/// A work limit spans the request. Exceeding it requires a local retry.
/// Exceeding MAX_EDITS instead means the count is unavailable by design.
pub struct CountBudget {
    steps: usize,
    bytes: usize,
}

impl Default for CountBudget {
    fn default() -> Self {
        Self {
            steps: 5_000_000,
            bytes: 64 * 1024 * 1024,
        }
    }
}

impl CountBudget {
    fn same(&mut self, a: &str, b: &str) -> Result<bool, &'static str> {
        self.bytes = self
            .bytes
            .checked_sub(a.len().min(b.len()) + 1)
            .ok_or("comparison budget exceeded")?;
        Ok(a == b)
    }

    /// Returns (additions, deletions). Empty text represents one empty line.
    pub fn count(
        &mut self,
        before: &str,
        after: &str,
    ) -> Result<Option<(usize, usize)>, &'static str> {
        let mut a: Vec<_> = before.split('\n').take(MAX_LINES + 1).collect();
        let mut b: Vec<_> = after.split('\n').take(MAX_LINES + 1).collect();
        if a.len() + b.len() > MAX_LINES {
            return Err("line limit exceeded");
        }
        let mut start = 0;
        let (mut end_a, mut end_b) = (a.len(), b.len());
        while start < end_a && start < end_b && a[start] == b[start] {
            start += 1;
        }
        while start < end_a && start < end_b && a[end_a - 1] == b[end_b - 1] {
            end_a -= 1;
            end_b -= 1;
        }
        let (n, m) = (end_a - start, end_b - start);
        if n == 0 || m == 0 {
            return Ok(Some((m, n)));
        }
        if n.abs_diff(m) > MAX_EDITS {
            return Ok(None);
        }
        a.truncate(end_a);
        b.truncate(end_b);
        if FILTER_LINES.contains(&(n + m)) {
            a.drain(..start);
            b.drain(..start);
            filter_candidates(&mut a, &mut b);
            start = 0;
        }
        let (a, b) = (&a[start..], &b[start..]);
        let mandatory = n + m - a.len() - b.len();
        if mandatory > MAX_EDITS {
            return Ok(None);
        }
        if a.is_empty() && b.is_empty() {
            return Ok(Some((m, n)));
        }
        // Myers frontier. Counts use the original signed length delta.
        let limit = (MAX_EDITS - mandatory).min(a.len() + b.len());
        let offset = limit + 1;
        let mut v = vec![0usize; 2 * limit + 3];
        for d in 0..=limit {
            self.steps = self
                .steps
                .checked_sub(d + 1)
                .ok_or("edit budget exceeded")?;
            for k in (offset - d..=offset + d).step_by(2) {
                let mut x = if k == offset - d || (k != offset + d && v[k - 1] < v[k + 1]) {
                    v[k + 1]
                } else {
                    v[k - 1] + 1
                };
                let mut y = x + offset - k;
                while x < a.len() && y < b.len() && self.same(a[x], b[y])? {
                    x += 1;
                    y += 1;
                }
                v[k] = x;
                if x >= a.len() && y >= b.len() {
                    let edits = d + mandatory;
                    return Ok(Some(((edits + m - n) / 2, (edits + n - m) / 2)));
                }
            }
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_lcs_oracle_for_short_repeated_lines() {
        let inputs: Vec<_> = (1..64)
            .map(|i| {
                format!("{i:b}")
                    .chars()
                    .map(|c| if c == '1' { "ação🚀\r" } else { "" })
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .collect();
        let mut budget = CountBudget::default();
        for left in &inputs {
            for right in &inputs {
                let a: Vec<_> = left.split('\n').collect();
                let b: Vec<_> = right.split('\n').collect();
                let mut lcs = [[0usize; 7]; 7];
                for (i, x) in a.iter().enumerate() {
                    for (j, y) in b.iter().enumerate() {
                        lcs[i + 1][j + 1] = if x == y {
                            lcs[i][j] + 1
                        } else {
                            lcs[i + 1][j].max(lcs[i][j + 1])
                        };
                    }
                }
                let common = lcs[a.len()][b.len()];
                assert_eq!(
                    budget.count(left, right),
                    Ok(Some((b.len() - common, a.len() - common)))
                );
            }
        }
    }

    #[test]
    fn unrelated_rewrites_do_not_starve_later_files_in_the_same_request() {
        let mut budget = CountBudget::default();
        for _ in 0..3 {
            assert_eq!(
                budget.count(&"x\n".repeat(1001), &"y\n".repeat(1001)),
                Ok(None)
            );
        }
        assert_eq!(budget.count("olá", "🚀"), Ok(Some((1, 1))));
    }

    #[test]
    fn counts_filtered_edits_at_limit_and_preserves_repeated_shared_lines() {
        let mut budget = CountBudget::default();
        let before = format!("prefix\n{}é\n🚀\né\nsuffix", "x\n".repeat(999));
        let after = format!("prefix\n{}é\né\nsuffix", "y\n".repeat(1000));
        assert_eq!(budget.count(&before, &after), Ok(Some((1000, 1000))));
        let over = after.replacen("y\n", "y\ny\n", 1);
        assert_eq!(budget.count(&before, &over), Ok(None));
    }

    #[test]
    fn distinguishes_missing_counts_from_retryable_errors() {
        let mut budget = CountBudget::default();
        assert_eq!(budget.count("a", "a\n"), Ok(Some((1, 0))));
        assert_eq!(budget.count("a", &"x\n".repeat(2001)), Ok(None));
        assert_eq!(budget.count("", &"x\n".repeat(2001)), Ok(Some((2001, 0))));
        budget.steps = 0;
        assert!(budget.count("a", "b").is_err());
    }
}
