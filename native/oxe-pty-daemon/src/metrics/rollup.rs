//! Pure procfs parsing, exercised on every host.
#[derive(Debug, PartialEq)]
pub(super) struct Counters {
    pub pss: u64,
    pub private: u64,
    pub swap_pss: Option<u64>,
}

pub(super) fn parse(text: &str) -> Option<Counters> {
    let (mut pss, mut clean, mut dirty, mut swap_pss) = (None, None, None, None);
    for line in text.lines() {
        let mut words = line.split_ascii_whitespace();
        let field = match words.next() {
            Some("Pss:") => &mut pss,
            Some("Private_Clean:") => &mut clean,
            Some("Private_Dirty:") => &mut dirty,
            Some("SwapPss:") => &mut swap_pss,
            _ => continue,
        };
        let bytes = words.next()?.parse::<u64>().ok()?.checked_mul(1024)?;
        if words.next()? != "kB" || words.next().is_some() || field.replace(bytes).is_some() {
            return None;
        }
    }
    // Hugetlb counters are separate from RSS and PSS. Keep the same scope here.
    Some(Counters {
        pss: pss?,
        private: clean?.checked_add(dirty?)?,
        swap_pss,
    })
}

/// Field 22 of /proc/<pid>/stat. The comm field may contain parentheses,
/// whitespace, newlines or invalid UTF-8. Never log or decode the process name.
pub(super) fn start_ticks(stat: &[u8]) -> Option<u64> {
    let end = stat.iter().rposition(|b| *b == b')')?;
    std::str::from_utf8(&stat[end + 1..])
        .ok()?
        .split_ascii_whitespace()
        .nth(19)?
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_only_exact_counters_and_distinguishes_missing_swap() {
        let text = "Rss: 77 kB\nPss_Anon: 22 kB\nPss: 10 kB\nPrivate_Clean: 3 kB\nPrivate_Dirty: 2 kB\nPrivate_Hugetlb: 1 kB\n";
        assert_eq!(
            parse(text),
            Some(Counters {
                pss: 10240,
                private: 5120,
                swap_pss: None
            })
        );
        assert_eq!(
            parse(&format!("{text}SwapPss: 0 kB")).unwrap().swap_pss,
            Some(0)
        );
        assert_eq!(
            parse(&format!("{text}SwapPss: 9 kB")).unwrap().swap_pss,
            Some(9216)
        );
        assert_eq!(parse(&format!("{text}Pss: 11 kB")), None);
    }

    #[test]
    fn rejects_truncated_and_overflowed_counters() {
        assert_eq!(parse("Pss: 0 kB"), None);
        for bad in ["0 B", "-1 kB", "1", "10 kB bad", "18446744073709551615 kB"] {
            assert_eq!(
                parse(&format!(
                    "Pss: {bad}\nPrivate_Clean: 1 kB\nPrivate_Dirty: 0 kB"
                )),
                None
            );
        }
        assert_eq!(
            parse("Pss: 1 kB\nPrivate_Clean: 18014398509481983 kB\nPrivate_Dirty: 1 kB"),
            None
        );
    }

    #[test]
    fn extracts_start_even_for_non_utf8_comm() {
        assert_eq!(
            start_ticks(b"42 (x) y\xff) S 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 6438 23"),
            Some(6438)
        );
        assert_eq!(start_ticks(b"42 (x) S 1"), None);
    }
}
