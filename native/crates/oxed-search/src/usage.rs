//! Parallel token & cost usage aggregator over Claude Code and Codex `.jsonl` transcripts (Wave D2).

use crate::sessions::discover_native_sessions;
use oxed_protocol::{ModelUsageBucket, UsageAggregateResult};
use rayon::prelude::*;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader};

#[derive(Default)]
struct FileUsageAccum {
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    by_model: BTreeMap<String, (u64, u64, u64, u64)>,
}

fn scan_file_usage(path: &str) -> FileUsageAccum {
    let mut acc = FileUsageAccum::default();
    let Ok(file) = File::open(path) else {
        return acc;
    };
    let reader = BufReader::with_capacity(32 * 1024, file);
    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("usage") && !line.contains("token") {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let usage = val
            .get("message")
            .and_then(|m| m.get("usage"))
            .or_else(|| val.get("usage"))
            .or_else(|| val.get("payload").and_then(|p| p.get("info")).and_then(|i| i.get("last_token_usage")));
        let Some(u) = usage else {
            continue;
        };
        let input = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
        let output = u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
        let cache_read = u
            .get("cache_read_input_tokens")
            .or_else(|| u.get("cached_input_tokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let cache_write = u
            .get("cache_creation_input_tokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if input == 0 && output == 0 && cache_read == 0 && cache_write == 0 {
            continue;
        }
        let model = val
            .get("message")
            .and_then(|m| m.get("model"))
            .or_else(|| val.get("model"))
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string();

        acc.input_tokens += input;
        acc.output_tokens += output;
        acc.cache_read_tokens += cache_read;
        acc.cache_write_tokens += cache_write;
        let entry = acc.by_model.entry(model).or_default();
        entry.0 += input;
        entry.1 += output;
        entry.2 += cache_read;
        entry.3 += cache_write;
    }
    acc
}

/// Aggregates token usage across all Claude & Codex transcript files modified since `since_ms` in parallel (`rayon`).
pub fn aggregate_usage(
    claude_root: Option<&str>,
    codex_root: Option<&str>,
    since_ms: Option<u64>,
) -> UsageAggregateResult {
    let min_mtime = since_ms.unwrap_or(0);
    let files: Vec<_> = discover_native_sessions(claude_root, codex_root)
        .into_iter()
        .filter(|f| f.mtime_ms >= min_mtime)
        .collect();
    let sessions_scanned = files.len();

    let partials: Vec<FileUsageAccum> = files
        .par_iter()
        .map(|f| scan_file_usage(&f.path))
        .collect();

    let mut total_input = 0u64;
    let mut total_output = 0u64;
    let mut total_cache_read = 0u64;
    let mut total_cache_write = 0u64;
    let mut merged_models: BTreeMap<String, (u64, u64, u64, u64)> = BTreeMap::new();

    for p in partials {
        total_input += p.input_tokens;
        total_output += p.output_tokens;
        total_cache_read += p.cache_read_tokens;
        total_cache_write += p.cache_write_tokens;
        for (model, (i, o, cr, cw)) in p.by_model {
            let e = merged_models.entry(model).or_default();
            e.0 += i;
            e.1 += o;
            e.2 += cr;
            e.3 += cw;
        }
    }

    let models = merged_models
        .into_iter()
        .map(|(model, (input_tokens, output_tokens, cache_read_tokens, cache_write_tokens))| {
            ModelUsageBucket {
                model,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_write_tokens,
            }
        })
        .collect();

    UsageAggregateResult {
        sessions_scanned,
        input_tokens: total_input,
        output_tokens: total_output,
        cache_read_tokens: total_cache_read,
        cache_write_tokens: total_cache_write,
        models,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn aggregates_tokens_in_parallel_across_claude_sessions() {
        let base = std::env::temp_dir().join(format!("oxed-usage-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let proj = base.join("claude").join("proj-a");
        fs::create_dir_all(&proj).unwrap();
        fs::write(
            proj.join("s1.jsonl"),
            "{\"message\":{\"model\":\"claude-sonnet-4\",\"usage\":{\"input_tokens\":100,\"output_tokens\":50,\"cache_read_input_tokens\":20}}}\n",
        )
        .unwrap();

        let res = aggregate_usage(Some(base.join("claude").to_str().unwrap()), None, None);
        assert_eq!(res.sessions_scanned, 1);
        assert_eq!(res.input_tokens, 100);
        assert_eq!(res.output_tokens, 50);
        assert_eq!(res.cache_read_tokens, 20);
        assert_eq!(res.models.len(), 1);
        assert_eq!(res.models[0].model, "claude-sonnet-4");

        let _ = fs::remove_dir_all(&base);
    }
}
