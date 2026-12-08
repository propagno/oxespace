//! Native transcript discovery & full-text search over Claude Code and Codex `.jsonl` logs (Wave 4).
//! Moves synchronous main-thread scanning out of Electron (`session-search/index.ts`).

use crate::protocol::{NativeSessionFile, TranscriptSearchHit};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_SNIPPET_CHARS: usize = 220;
const MAX_SEARCH_FILES: usize = 1_500;

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn list_dir_entries(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.filter_map(|e| e.ok().map(|entry| entry.path())).collect()
}

/// Discovers native Claude (`<root>/<project>/*.jsonl`) and Codex (`<root>/YYYY/MM/DD/*.jsonl`)
/// transcript files sorted newest-first by `mtimeMs`.
pub fn discover_native_sessions(
    claude_root: Option<&str>,
    codex_root: Option<&str>,
) -> Vec<NativeSessionFile> {
    let mut found = Vec::new();

    if let Some(root) = claude_root.filter(|s| !s.is_empty()) {
        for project_dir in list_dir_entries(Path::new(root)) {
            if !project_dir.is_dir() {
                continue;
            }
            for file in list_dir_entries(&project_dir) {
                if file.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                    if let Ok(meta) = fs::metadata(&file) {
                        if meta.is_file() {
                            found.push(NativeSessionFile {
                                agent: "claude".to_string(),
                                path: file.to_string_lossy().to_string(),
                                size: meta.len(),
                                mtime_ms: mtime_ms(&meta),
                            });
                        }
                    }
                }
            }
        }
    }

    if let Some(root) = codex_root.filter(|s| !s.is_empty()) {
        for year in list_dir_entries(Path::new(root)) {
            if !year.is_dir() {
                continue;
            }
            for month in list_dir_entries(&year) {
                if !month.is_dir() {
                    continue;
                }
                for day in list_dir_entries(&month) {
                    if !day.is_dir() {
                        continue;
                    }
                    for file in list_dir_entries(&day) {
                        if file.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                            if let Ok(meta) = fs::metadata(&file) {
                                if meta.is_file() {
                                    found.push(NativeSessionFile {
                                        agent: "codex".to_string(),
                                        path: file.to_string_lossy().to_string(),
                                        size: meta.len(),
                                        mtime_ms: mtime_ms(&meta),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    found.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    found
}

fn extract_uuid_from_filename(path: &str) -> String {
    let fname = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if fname.len() >= 36 {
        let candidate = &fname[fname.len() - 36..];
        let parts: Vec<&str> = candidate.split('-').collect();
        if parts.len() == 5
            && parts[0].len() == 8
            && parts[1].len() == 4
            && parts[2].len() == 4
            && parts[3].len() == 4
            && parts[4].len() == 12
            && parts
                .iter()
                .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return candidate.to_ascii_lowercase();
        }
    }
    fname.to_string()
}

fn extract_text_from_jsonl_line(line: &str) -> Option<(String, Option<String>)> {
    let val: serde_json::Value = serde_json::from_str(line).ok()?;
    let cwd = val
        .get("cwd")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    // Claude format: { message: { content: "..." | [{ type: "text", text: "..." }] } }
    if let Some(content) = val.get("message").and_then(|m| m.get("content")) {
        if let Some(s) = content.as_str() {
            return Some((s.to_string(), cwd));
        }
        if let Some(arr) = content.as_array() {
            let mut parts = Vec::new();
            for item in arr {
                if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                    parts.push(t);
                }
            }
            if !parts.is_empty() {
                return Some((parts.join(" "), cwd));
            }
        }
    }
    // Codex format: { payload: { content: [{ text: "..." }] } } or { text: "..." }
    if let Some(arr) = val
        .get("payload")
        .and_then(|p| p.get("content"))
        .and_then(|c| c.as_array())
    {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(t);
            }
        }
        if !parts.is_empty() {
            return Some((parts.join(" "), cwd));
        }
    }
    if let Some(t) = val.get("text").and_then(|v| v.as_str()) {
        return Some((t.to_string(), cwd));
    }
    None
}

fn make_snippet(text: &str, needle: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let idx = lower.find(needle).unwrap_or(0);
    let mut start = idx.saturating_sub(60);
    while start > 0 && !text.is_char_boundary(start) {
        start -= 1;
    }
    let slice = &text[start..];
    let compact: String = slice
        .chars()
        .take(MAX_SNIPPET_CHARS)
        .map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c })
        .collect();
    compact.trim().to_string()
}

/// Streams `.jsonl` transcripts in Rust and returns up to `limit` hits matching all query terms.
pub fn search_transcripts(
    query: &str,
    claude_root: Option<&str>,
    codex_root: Option<&str>,
    limit: usize,
) -> Vec<TranscriptSearchHit> {
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|t| t.trim().to_ascii_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    if terms.is_empty() || limit == 0 {
        return Vec::new();
    }
    let max_hits = limit.min(200);
    let files = discover_native_sessions(claude_root, codex_root);
    let mut hits = Vec::new();

    for entry in files.into_iter().take(MAX_SEARCH_FILES) {
        if hits.len() >= max_hits {
            break;
        }
        let Ok(file) = File::open(&entry.path) else {
            continue;
        };
        let reader = BufReader::new(file);
        let mut session_cwd: Option<String> = None;
        let mut matched_snippet: Option<String> = None;
        let mut match_count: usize = 0;

        for line_res in reader.lines() {
            let Ok(line) = line_res else {
                break;
            };
            if line.is_empty() {
                continue;
            }
            let lower_raw = line.to_ascii_lowercase();
            let has_any_term = terms.iter().any(|t| lower_raw.contains(t.as_str()));
            if !has_any_term && session_cwd.is_some() {
                continue;
            }
            if let Some((text, cwd)) = extract_text_from_jsonl_line(&line) {
                if session_cwd.is_none() {
                    session_cwd = cwd;
                }
                let lower_text = text.to_ascii_lowercase();
                if terms.iter().all(|t| lower_text.contains(t.as_str())) {
                    match_count += 1;
                    if matched_snippet.is_none() {
                        matched_snippet = Some(make_snippet(&text, &terms[0]));
                    }
                }
            }
        }

        if let Some(snippet) = matched_snippet {
            hits.push(TranscriptSearchHit {
                agent: entry.agent,
                session_id: extract_uuid_from_filename(&entry.path),
                path: entry.path,
                cwd: session_cwd,
                snippet,
                matches: match_count,
                updated_at: entry.mtime_ms,
            });
        }
    }

    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_and_searches_claude_and_codex_transcripts() {
        let base = std::env::temp_dir().join(format!("oxe-sessions-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let claude_proj = base.join("claude/proj-a");
        let codex_day = base.join("codex/2026/12/08");
        fs::create_dir_all(&claude_proj).unwrap();
        fs::create_dir_all(&codex_day).unwrap();

        let claude_file = claude_proj.join("11111111-2222-3333-4444-555555555555.jsonl");
        fs::write(
            &claude_file,
            "{\"cwd\":\"/repo/a\",\"message\":{\"content\":\"Implemented Rust Job Object daemon\"}}\n",
        )
        .unwrap();

        let codex_file = codex_day.join("rollout-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl");
        fs::write(
            &codex_file,
            "{\"payload\":{\"content\":[{\"text\":\"Fixed Linux chmod executable bit\"}]}}\n",
        )
        .unwrap();

        let discovered = discover_native_sessions(
            Some(base.join("claude").to_str().unwrap()),
            Some(base.join("codex").to_str().unwrap()),
        );
        assert_eq!(discovered.len(), 2);

        let hits = search_transcripts(
            "rust job object",
            Some(base.join("claude").to_str().unwrap()),
            Some(base.join("codex").to_str().unwrap()),
            10,
        );
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].agent, "claude");
        assert_eq!(hits[0].session_id, "11111111-2222-3333-4444-555555555555");
        assert!(hits[0].snippet.contains("Rust Job Object"));

        let _ = fs::remove_dir_all(&base);
    }
}
