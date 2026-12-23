//! Native transcript discovery & full-text search over Claude Code and Codex `.jsonl` logs (Wave 4).
//! Moves synchronous main-thread scanning out of Electron (`session-search/index.ts`).

use oxed_protocol::{NativeSessionFile, TranscriptSearchHit};
use rayon::prelude::*;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_SNIPPET_CHARS: usize = 220;
const MAX_SEARCH_FILES: usize = 1_500;
// Same bound as the desktop FTS reader. A base64 log entry must not turn
// into an unbounded allocation or hide the next record.
const MAX_RECORD_BYTES: u64 = 8 * 1024 * 1024;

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
    rd.filter_map(|e| e.ok().map(|entry| entry.path()))
        .collect()
}

/// Discovers native Claude (`<root>/<project>/*.jsonl`) and Codex (`<root>/YYYY/MM/DD/*.jsonl`)
/// transcript files in parallel (via rayon), sorted newest-first by `mtimeMs`.
pub fn discover_native_sessions(
    claude_root: Option<&str>,
    codex_root: Option<&str>,
) -> Vec<NativeSessionFile> {
    let mut dirs_to_scan: Vec<(&'static str, PathBuf)> = Vec::new();

    if let Some(root) = claude_root.filter(|s| !s.is_empty()) {
        for project_dir in list_dir_entries(Path::new(root)) {
            if project_dir.is_dir() {
                dirs_to_scan.push(("claude", project_dir));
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
                    if day.is_dir() {
                        dirs_to_scan.push(("codex", day));
                    }
                }
            }
        }
    }

    let mut found: Vec<NativeSessionFile> = dirs_to_scan
        .into_par_iter()
        .flat_map(|(agent, dir)| {
            let Ok(rd) = fs::read_dir(&dir) else {
                return Vec::new();
            };
            rd.filter_map(|entry| {
                let entry = entry.ok()?;
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                    return None;
                }
                let meta = entry.metadata().ok()?;
                if !meta.is_file() {
                    return None;
                }
                Some(NativeSessionFile {
                    agent: agent.to_string(),
                    path: path.to_string_lossy().to_string(),
                    size: meta.len(),
                    mtime_ms: mtime_ms(&meta),
                })
            })
            .collect::<Vec<_>>()
        })
        .collect();

    found.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    found
}

fn extract_uuid_from_filename(path: &str) -> String {
    let fname = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if fname.len() >= 36 {
        let Some(candidate) = fname.get(fname.len() - 36..) else {
            return fname.to_string();
        };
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
        .map(|c| {
            if c == '\n' || c == '\r' || c == '\t' {
                ' '
            } else {
                c
            }
        })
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
    search_transcripts_until(query, claude_root, codex_root, limit, || false)
}

/// Stop scanning when the requester disconnects. No partial response is
/// delivered to a different client and the daemon can release its read slot.
pub fn search_transcripts_until(
    query: &str,
    claude_root: Option<&str>,
    codex_root: Option<&str>,
    limit: usize,
    cancelled: impl Fn() -> bool,
) -> Vec<TranscriptSearchHit> {
    if cancelled() {
        return Vec::new();
    }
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
        if cancelled() || hits.len() >= max_hits {
            break;
        }
        let Ok(file) = File::open(&entry.path) else {
            continue;
        };
        let mut reader = BufReader::new(file);
        let mut session_cwd: Option<String> = None;
        let mut matched_snippet: Option<String> = None;
        let mut match_count: usize = 0;

        let mut bytes = Vec::new();
        let mut lower_raw = String::new();
        loop {
            if cancelled() {
                return Vec::new();
            }
            bytes.clear();
            let read = reader
                .by_ref()
                .take(MAX_RECORD_BYTES)
                .read_until(b'\n', &mut bytes);
            match read {
                Ok(0) | Err(_) => break,
                Ok(n) if n as u64 == MAX_RECORD_BYTES && !bytes.ends_with(b"\n") => {
                    // Drain this one record in bounded pieces, checking shutdown in between.
                    loop {
                        if cancelled() {
                            return Vec::new();
                        }
                        bytes.clear();
                        match reader.by_ref().take(65536).read_until(b'\n', &mut bytes) {
                            Ok(0) | Err(_) => break,
                            Ok(_) if bytes.ends_with(b"\n") => break,
                            _ => {}
                        }
                    }
                    bytes = Vec::new();
                    continue;
                }
                Ok(_) => {}
            }
            let Ok(line) = std::str::from_utf8(&bytes) else {
                break;
            };
            if session_cwd.is_some() {
                lower_raw.clear();
                lower_raw.push_str(line);
                lower_raw.make_ascii_lowercase();
                if !terms.iter().any(|t| lower_raw.contains(t.as_str())) {
                    continue;
                }
            }
            if let Some((text, cwd)) = extract_text_from_jsonl_line(line) {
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
    fn preserves_non_uuid_filenames_with_a_multibyte_suffix_boundary() {
        let stem = format!("á{}", "a".repeat(35));
        assert_eq!(extract_uuid_from_filename(&format!("{stem}.jsonl")), stem);
    }

    #[test]
    fn cooperatively_stops_in_a_long_record_and_reaches_the_next_message_when_connected() {
        use std::cell::Cell;
        let base = std::env::temp_dir().join(format!("oxe-cancel-{}", std::process::id()));
        let project = base.join("test");
        fs::create_dir_all(&project).unwrap();
        let path = project.join("large.jsonl");
        let mut data = vec![b'x'; MAX_RECORD_BYTES as usize + 128 * 1024];
        data.extend_from_slice(b"\n{\"cwd\":\"/test\",\"text\":\"Tail Marker\"}\r\n");
        fs::write(&path, data).unwrap();
        let checks = Cell::new(0);
        let cancelled = search_transcripts_until("marker", base.to_str(), None, 2, || {
            checks.set(checks.get() + 1);
            checks.get() == 4
        });
        assert!(cancelled.is_empty());
        assert_eq!(checks.get(), 4);
        let found = search_transcripts("marker", base.to_str(), None, 2);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].snippet, "Tail Marker");
        fs::remove_file(path).unwrap();
        fs::remove_dir(project).unwrap();
        fs::remove_dir(base).unwrap();
    }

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
