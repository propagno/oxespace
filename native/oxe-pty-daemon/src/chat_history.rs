//! Conservative candidate selection for the saved conversation event inspector.
//! No database access, session identifier, filesystem path or persistent index.
//! The caller remains authoritative for timestamps, paging and final matching.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Query {
    rows: Vec<String>,
    include: Vec<String>,
    exclude: Vec<String>,
}

pub fn run(input: Value) -> Result<Value, String> {
    let query: Query = serde_json::from_value(input).map_err(|_| "Invalid history query")?;
    let terms = query.include.iter().chain(&query.exclude);
    if query.rows.len() > 20_000
        || query.rows.iter().map(String::len).sum::<usize>() > 1024 * 1024
        || query.include.len() + query.exclude.len() > 32
        || terms.clone().map(String::len).sum::<usize>() > 2048
        || terms.clone().any(String::is_empty)
    {
        return Err("History query outside bounds".into());
    }
    let candidates: Vec<_> = query
        .rows
        .iter()
        .enumerate()
        .filter_map(|(index, row)| {
            let keep = matches_row(row, &query).unwrap_or(true);
            keep.then_some(index)
        })
        .collect();
    Ok(json!({ "version": 1, "candidates": candidates }))
}

// Restrict the fast path to Latin-1, where JS UTF-16 clipping and Unicode
// lowercase agree with scalar counts. Keep unfamiliar rows for JS evaluation.
fn clip(text: &str, limit: usize) -> String {
    let mut chars = text
        .split(|ch: char| matches!(ch, '\t'..='\r' | ' ' | '\u{a0}'))
        .filter(|part| !part.is_empty())
        .flat_map(|part| std::iter::once(' ').chain(part.chars()))
        .skip(1);
    let mut label: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        label.pop();
        label.push('…');
    }
    label
}

fn matches_row(raw: &str, query: &Query) -> Option<bool> {
    let event: Value = serde_json::from_str(raw).ok()?;
    let kind = event.get("type")?.as_str()?;
    let mut search = match kind {
        "message" | "delta" | "reasoning" => {
            let text = event.get("text")?.as_str()?;
            let label = clip(text, 160);
            if kind == "message" {
                let role = event.get("role")?.as_str()?;
                format!("message\n{role}: {label}\n\n{text}")
            } else {
                format!("{kind}\n{label}\n\n{text}")
            }
        }
        "tool" => {
            let name = event.get("name")?.as_str()?;
            let detail = event.get("detail")?.as_str()?;
            let state = event.get("state")?.as_str()?;
            let output = match event.get("output") {
                Some(Value::Null) | None => "",
                Some(output) => output.as_str()?,
            };
            if name.trim() != name {
                return None;
            }
            let label = format!("{name} {}", clip(detail, 100));
            let label = label.trim_matches(' ');
            format!("tool\n{label}\n{state}\n{name}\n{detail}\n{output}")
        }
        _ => return None,
    };
    // Longer rows use JS's 100,000 UTF-16 code-unit cut. Do not approximate it.
    if search.len() > 100_000 {
        return None;
    }
    if search.is_ascii() {
        search.make_ascii_lowercase();
    } else {
        if search.chars().any(|c| c > '\u{ff}' && c != '…') {
            return None;
        }
        search = search.to_lowercase();
    }
    Some(
        (query.include.is_empty() || query.include.iter().any(|term| search.contains(term)))
            && !query.exclude.iter().any(|term| search.contains(term)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<String> {
        [
            json!({"type":"message","role":"user","text":"AÇÃO   rápida"}),
            json!({"type":"message","role":"assistant","text":"answer"}),
            json!({"type":"tool","name":"Bash","state":"failed","detail":"test","output":"lint"}),
            json!({"type":"completed","status":"completed"}),
            json!({"type":"reasoning","text":"🚀"}),
        ]
        .iter()
        .map(Value::to_string)
        .collect()
    }

    #[test]
    fn history_keeps_unknown_kinds_and_complex_unicode_for_exact_filtering() {
        let result = run(
            json!({"rows": sample(), "include": ["ação rápida", "failed"], "exclude": ["lint"]}),
        )
        .unwrap();
        assert_eq!(result["candidates"], json!([0, 3, 4]));
        let result = run(json!({"rows": sample(), "include": [], "exclude": ["message"]})).unwrap();
        assert_eq!(result["candidates"], json!([2, 3, 4]));
        assert_eq!(clip(" a\tb\u{a0}c ", 5), "a b c");
        assert_eq!(clip(" a\tb\u{a0}c d", 5), "a b …");
    }

    #[test]
    fn history_rejects_oversize_and_keeps_malformed_rows() {
        assert!(
            run(json!({"rows": ["x".repeat(1024*1024+1)], "include": [], "exclude": []})).is_err()
        );
        let result = run(json!({"rows": ["{", "[]"], "include": ["zzz"], "exclude": []})).unwrap();
        assert_eq!(result["candidates"], json!([0, 1]));
    }

    #[test]
    #[ignore = "opt-in history microbenchmark"]
    fn history_bench() {
        let row =
            json!({"type":"message","role":"assistant","text":"ordinary response"}).to_string();
        let input = json!({"rows": vec![row; 5000], "include": ["missing"], "exclude": []});
        let start = std::time::Instant::now();
        for _ in 0..20 {
            let result = run(input.clone()).unwrap();
            assert_eq!(result["candidates"], json!([]));
        }
        eprintln!("20 x 5000 rows, local Rust only: {:?}", start.elapsed());
    }
}
