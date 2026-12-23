//! Pure Rust thread PR reference and media target extractors (`oxed-search`).
//!
//! Behavioral parity target for:
//! - `electron/main/services/pull-request/thread-pr-tracker.ts`
//! - `electron/main/services/media/thread-media-index.ts`

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const MAX_OUTPUT_SCAN_BYTES: usize = 16_000;
const MAX_MEDIA_PATH_LEN: usize = 512;

const MEDIA_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "avif", "svg", "bmp", "mp4", "webm", "mov", "mkv", "mp3",
    "wav", "ogg", "m4a",
];

const MEDIA_JSON_KEYS: &[&str] = &[
    "path",
    "file_path",
    "filePath",
    "Path",
    "target",
    "outputPath",
    "screenshotPath",
    "imagePath",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadAttachmentInput {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadToolFileInput {
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub attachments: Vec<ThreadAttachmentInput>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub output: Option<String>,
    #[serde(default)]
    pub turn_id: Option<String>,
    #[serde(default)]
    pub started_at: Option<u64>,
    #[serde(default)]
    pub completed_at: Option<u64>,
    #[serde(default)]
    pub files: Vec<ThreadToolFileInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrRef {
    pub repo: String,
    pub number: u64,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedMediaAttachment {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub bytes: u64,
    pub event_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedMediaToolTarget {
    pub target: String,
    pub event_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    pub tool_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedMediaMarkdownTarget {
    pub target: String,
    pub event_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedThreadMedia {
    pub turn_paths: Vec<String>,
    pub attachments: Vec<ExtractedMediaAttachment>,
    pub tool_targets: Vec<ExtractedMediaToolTarget>,
    pub markdown_targets: Vec<ExtractedMediaMarkdownTarget>,
}

/// Truncates `text` to at most `max_bytes`, backing up to a valid UTF-8 char boundary.
fn truncate_utf8_prefix(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn is_github_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')
}

/// Extracts GitHub PR references (`https?://github.com/<owner>/<repo>/pull/<n>`) from text.
/// Deduplicates case-insensitively by `owner/repo#n` and validates `n > 0`.
pub fn extract_github_pr_refs(text: &str) -> Vec<PrRef> {
    let bytes = text.as_bytes();
    if bytes.len() < b"http://github.com/a/b/pull/1".len() {
        return Vec::new();
    }

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut i = 0;

    while i < bytes.len() {
        let prefix_len = if bytes.len() - i >= 19
            && bytes[i..i + 19].eq_ignore_ascii_case(b"https://github.com/")
        {
            19
        } else if bytes.len() - i >= 18
            && bytes[i..i + 18].eq_ignore_ascii_case(b"http://github.com/")
        {
            18
        } else {
            i += 1;
            continue;
        };

        let owner_start = i + prefix_len;
        let mut cursor = owner_start;
        while cursor < bytes.len() && is_github_ident_byte(bytes[cursor]) {
            cursor += 1;
        }
        let owner_end = cursor;
        if owner_end == owner_start || bytes.get(cursor) != Some(&b'/') {
            i = owner_start;
            continue;
        }
        cursor += 1; // skip '/'

        let repo_start = cursor;
        while cursor < bytes.len() && is_github_ident_byte(bytes[cursor]) {
            cursor += 1;
        }
        let repo_end = cursor;
        if repo_end == repo_start {
            i = owner_start;
            continue;
        }

        if bytes.len() - cursor < 6 || !bytes[cursor..cursor + 6].eq_ignore_ascii_case(b"/pull/") {
            i = owner_start;
            continue;
        }
        cursor += 6; // skip "/pull/"

        let num_start = cursor;
        while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
            cursor += 1;
        }
        let num_end = cursor;
        if num_end == num_start {
            i = cursor;
            continue;
        }

        if let Ok(num) = text[num_start..num_end].parse::<u64>() {
            if num > 0 {
                let repo = &text[owner_start..repo_end];
                let key = format!("{}#{}", repo.to_ascii_lowercase(), num);
                if seen.insert(key) {
                    out.push(PrRef {
                        repo: repo.to_string(),
                        number: num,
                        url: format!("https://github.com/{repo}/pull/{num}"),
                    });
                }
            }
        }

        i = num_end;
    }

    out
}

/// Extracts all GitHub PR references mentioned in tool details, tool outputs (first 16 KB,
/// UTF-8 safe), or assistant messages.
pub fn extract_linked_prs_from_events(events: &[ThreadEventInput]) -> Vec<PrRef> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    let mut push_all = |text: &str| {
        for pr in extract_github_pr_refs(text) {
            let key = format!("{}#{}", pr.repo.to_ascii_lowercase(), pr.number);
            if seen.insert(key) {
                out.push(pr);
            }
        }
    };

    for event in events {
        if event.event_type == "tool" {
            if let Some(detail) = event.detail.as_deref() {
                if !detail.is_empty() {
                    push_all(detail);
                }
            }
            if let Some(output) = event.output.as_deref() {
                if !output.is_empty() {
                    push_all(truncate_utf8_prefix(output, MAX_OUTPUT_SCAN_BYTES));
                }
            }
        } else if event.event_type == "message" && event.role.as_deref() == Some("assistant") {
            if let Some(text) = event.text.as_deref() {
                if !text.is_empty() {
                    push_all(text);
                }
            }
        }
    }

    out
}

fn is_media_ext(ext: &str) -> bool {
    MEDIA_EXTS.iter().any(|&e| ext.eq_ignore_ascii_case(e))
}

fn match_media_ext_prefix(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    for &ext in MEDIA_EXTS {
        let len = ext.len();
        if bytes.len() >= len && bytes[..len].eq_ignore_ascii_case(ext.as_bytes()) {
            let boundary_ok = bytes
                .get(len)
                .map_or(true, |&b| !b.is_ascii_alphanumeric() && b != b'_' && b != b'-');
            if boundary_ok {
                return Some(len);
            }
        }
    }
    None
}

fn is_media_file_path(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }
    let file_name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let Some(dot_idx) = file_name.rfind('.') else {
        return false;
    };
    if dot_idx == 0 {
        return false;
    }
    is_media_ext(&file_name[dot_idx + 1..])
}

fn starts_with_http_scheme(s: &str) -> bool {
    let b = s.as_bytes();
    (b.len() >= 7 && b[..7].eq_ignore_ascii_case(b"http://"))
        || (b.len() >= 8 && b[..8].eq_ignore_ascii_case(b"https://"))
}

fn is_absolute_path(target: &str) -> bool {
    let bytes = target.as_bytes();
    if bytes.starts_with(b"/") || bytes.starts_with(b"\\\\") {
        return true;
    }
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn is_path_seg_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'@' | b'+' | b'-')
}

fn is_path_lookahead_blocker(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')
}

fn clean_media_candidate(raw: &str) -> Option<&str> {
    let clean = raw
        .trim()
        .trim_start_matches(|c| matches!(c, '"' | '\'' | '`' | '(' | '<' | '['))
        .trim_end_matches(|c| matches!(c, '"' | '\'' | '`' | ')' | '>' | ',' | '.' | ']'));
    if clean.is_empty() || clean.len() > MAX_MEDIA_PATH_LEN {
        return None;
    }
    if starts_with_http_scheme(clean) {
        return None;
    }
    if !is_media_file_path(clean) {
        return None;
    }
    Some(clean)
}

fn consume_uri_span(text: &str, start_after_scheme: usize) -> usize {
    for (offset, ch) in text[start_after_scheme..].char_indices() {
        if ch.is_whitespace() || matches!(ch, ')' | '"' | '\'' | '<' | '>' | ']') {
            return start_after_scheme + offset;
        }
    }
    text.len()
}

fn find_file_uri_media_end(span: &str) -> Option<usize> {
    let prefix_len = 8; // "file:///"
    if span.len() <= prefix_len {
        return None;
    }
    let bytes = span.as_bytes();
    for idx in (prefix_len + 1..bytes.len()).rev() {
        if bytes[idx] != b'.' {
            continue;
        }
        let after_dot = &span[idx + 1..];
        if let Some(ext_len) = match_media_ext_prefix(after_dot) {
            return Some(idx + 1 + ext_len);
        }
    }
    None
}

fn collect_regex_targets(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut excluded_ranges: Vec<(usize, usize)> = Vec::new();

    let mut push_candidate = |raw: &str| {
        if let Some(clean) = clean_media_candidate(raw) {
            let key = clean.to_lowercase();
            if seen.insert(key) {
                found.push(clean.to_string());
            }
        }
    };

    let bytes = text.as_bytes();

    // Pass 1: Scan `file:///` media URIs and record `http://`/`https://` URL spans to exclude.
    let mut i = 0;
    while i < bytes.len() {
        if bytes.len() - i >= 8 && bytes[i..i + 8].eq_ignore_ascii_case(b"file:///") {
            let span_end = consume_uri_span(text, i + 8);
            let span = &text[i..span_end];
            if let Some(rel_end) = find_file_uri_media_end(span) {
                let match_end = i + rel_end;
                push_candidate(&text[i..match_end]);
                excluded_ranges.push((i, span_end));
                i = span_end;
                continue;
            }
            i += 8;
            continue;
        }
        if bytes.len() - i >= 8 && bytes[i..i + 8].eq_ignore_ascii_case(b"https://") {
            let span_end = consume_uri_span(text, i + 8);
            excluded_ranges.push((i, span_end));
            i = span_end;
            continue;
        }
        if bytes.len() - i >= 7 && bytes[i..i + 7].eq_ignore_ascii_case(b"http://") {
            let span_end = consume_uri_span(text, i + 7);
            excluded_ranges.push((i, span_end));
            i = span_end;
            continue;
        }
        i += 1;
    }

    // Pass 2: Scan Windows & POSIX paths ending in a media extension.
    let mut pos = 0;
    let mut excl_idx = 0;
    while pos < bytes.len() {
        while excl_idx < excluded_ranges.len() && excluded_ranges[excl_idx].1 <= pos {
            excl_idx += 1;
        }
        if excl_idx < excluded_ranges.len() && pos >= excluded_ranges[excl_idx].0 {
            pos = excluded_ranges[excl_idx].1;
            continue;
        }

        let prefix_len = if bytes.len() - pos >= 3
            && bytes[pos].is_ascii_alphabetic()
            && bytes[pos + 1] == b':'
            && matches!(bytes[pos + 2], b'/' | b'\\')
        {
            3
        } else if bytes.len() - pos >= 3
            && bytes[pos] == b'.'
            && bytes[pos + 1] == b'.'
            && matches!(bytes[pos + 2], b'/' | b'\\')
        {
            3
        } else if bytes.len() - pos >= 2
            && bytes[pos] == b'.'
            && matches!(bytes[pos + 1], b'/' | b'\\')
        {
            2
        } else if bytes[pos] == b'/' {
            1
        } else if is_path_seg_byte(bytes[pos]) {
            0
        } else {
            pos += 1;
            continue;
        };

        let mut cur = pos + prefix_len;
        let mut last_valid_end = cur;
        let mut has_segment = false;

        while cur < bytes.len() {
            let seg_start = cur;
            while cur < bytes.len() && is_path_seg_byte(bytes[cur]) {
                cur += 1;
            }
            if cur == seg_start {
                break;
            }
            has_segment = true;
            last_valid_end = cur;
            if cur < bytes.len() && matches!(bytes[cur], b'/' | b'\\') {
                cur += 1;
            } else {
                break;
            }
        }

        if !has_segment {
            pos += 1;
            continue;
        }

        let next_ok = bytes
            .get(last_valid_end)
            .map_or(true, |&b| !is_path_lookahead_blocker(b));
        if next_ok {
            let cand = &text[pos..last_valid_end];
            if is_media_file_path(cand) {
                push_candidate(cand);
            }
        }

        pos = last_valid_end;
    }

    found
}

fn extract_tool_detail_paths(detail: &str) -> Vec<String> {
    let trimmed = detail.trim();
    let mut out = Vec::new();

    if trimmed.starts_with('{') {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(trimmed)
        {
            for &key in MEDIA_JSON_KEYS {
                if let Some(serde_json::Value::String(val)) = map.get(key) {
                    let v = val.trim();
                    if !v.is_empty()
                        && v.len() <= MAX_MEDIA_PATH_LEN
                        && !starts_with_http_scheme(v)
                        && is_media_file_path(v)
                        && !out.iter().any(|existing: &String| existing == v)
                    {
                        out.push(v.to_string());
                    }
                }
            }
            if !out.is_empty() {
                return out;
            }
        }
    }

    for candidate in collect_regex_targets(trimmed) {
        if !out.iter().any(|existing| existing == &candidate) {
            out.push(candidate);
        }
    }

    out
}

/// Pure extractor: scans a thread's events in chronological order and collects all referenced
/// user attachments, tool-read/generated media paths, and markdown/plain-text media mentions.
pub fn extract_thread_media_from_events(events: &[ThreadEventInput]) -> ExtractedThreadMedia {
    let mut turn_paths = Vec::new();
    let mut turn_path_set = HashSet::new();
    let mut attachments = Vec::new();
    let mut tool_targets = Vec::new();
    let mut markdown_targets = Vec::new();
    let mut active_turn_id: Option<String> = None;

    let mut add_turn_path = |raw: &str| {
        let clean = raw.trim();
        if clean.is_empty() {
            return;
        }
        let key = clean.to_lowercase();
        if turn_path_set.insert(key) {
            turn_paths.push(clean.to_string());
        }
    };

    for event in events {
        if event.event_type == "message" {
            match event.role.as_deref() {
                Some("user") => {
                    active_turn_id = event.id.clone();
                    let event_id = event.id.clone().unwrap_or_default();
                    for att in &event.attachments {
                        attachments.push(ExtractedMediaAttachment {
                            id: att.id.clone(),
                            name: att.name.clone(),
                            mime_type: att.mime_type.clone(),
                            bytes: att.bytes,
                            event_id: event_id.clone(),
                            turn_id: active_turn_id.clone(),
                            created_at: None,
                        });
                    }
                }
                Some("assistant") => {
                    if let Some(text) = event.text.as_deref() {
                        if !text.is_empty() {
                            let event_id = event.id.clone().unwrap_or_default();
                            for target in collect_regex_targets(text) {
                                if is_absolute_path(&target) {
                                    add_turn_path(&target);
                                }
                                markdown_targets.push(ExtractedMediaMarkdownTarget {
                                    target,
                                    event_id: event_id.clone(),
                                    turn_id: active_turn_id.clone(),
                                    created_at: None,
                                });
                            }
                        }
                    }
                }
                _ => {}
            }
            continue;
        }

        if event.event_type == "tool" {
            let turn_id = event.turn_id.clone().or_else(|| active_turn_id.clone());
            let event_id = event.id.clone().unwrap_or_default();
            let tool_name = event.name.clone().unwrap_or_default();
            let created_at = event.completed_at.or(event.started_at);
            let mut seen_in_tool = HashSet::new();

            let mut record_tool_target = |target: String| {
                let key = target.to_lowercase();
                if !seen_in_tool.insert(key) {
                    return;
                }
                add_turn_path(&target);
                tool_targets.push(ExtractedMediaToolTarget {
                    target,
                    event_id: event_id.clone(),
                    turn_id: turn_id.clone(),
                    tool_name: tool_name.clone(),
                    created_at,
                });
            };

            for f in &event.files {
                if !f.path.is_empty() && is_media_file_path(&f.path) {
                    record_tool_target(f.path.clone());
                }
            }
            if let Some(detail) = event.detail.as_deref() {
                if !detail.is_empty() {
                    for target in extract_tool_detail_paths(detail) {
                        record_tool_target(target);
                    }
                }
            }
            if let Some(output) = event.output.as_deref() {
                if !output.is_empty() {
                    let truncated = truncate_utf8_prefix(output, MAX_OUTPUT_SCAN_BYTES);
                    for target in collect_regex_targets(truncated) {
                        record_tool_target(target);
                    }
                }
            }
        }
    }

    ExtractedThreadMedia {
        turn_paths,
        attachments,
        tool_targets,
        markdown_targets,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg_event(
        id: &str,
        role: &str,
        text: &str,
        attachments: Vec<ThreadAttachmentInput>,
    ) -> ThreadEventInput {
        ThreadEventInput {
            event_type: "message".to_string(),
            id: Some(id.to_string()),
            role: Some(role.to_string()),
            text: Some(text.to_string()),
            attachments,
            ..Default::default()
        }
    }

    fn tool_event(
        id: &str,
        name: &str,
        detail: Option<&str>,
        output: Option<&str>,
        files: Vec<&str>,
    ) -> ThreadEventInput {
        ThreadEventInput {
            event_type: "tool".to_string(),
            id: Some(id.to_string()),
            name: Some(name.to_string()),
            detail: detail.map(str::to_string),
            output: output.map(str::to_string),
            files: files
                .into_iter()
                .map(|p| ThreadToolFileInput {
                    path: p.to_string(),
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn extracts_github_pr_urls_deduped_and_validated() {
        let text = "Opened https://github.com/OxeOrg/oxe.space/pull/42 and http://github.com/oxeorg/oxe.space/pull/42/files \
                    also https://github.com/foo/bar-1/pull/0 (invalid) and HTTPS://GITHUB.COM/Foo/Bar_2/PULL/7#discussion";
        let refs = extract_github_pr_refs(text);
        assert_eq!(
            refs,
            vec![
                PrRef {
                    repo: "OxeOrg/oxe.space".to_string(),
                    number: 42,
                    url: "https://github.com/OxeOrg/oxe.space/pull/42".to_string(),
                },
                PrRef {
                    repo: "Foo/Bar_2".to_string(),
                    number: 7,
                    url: "https://github.com/Foo/Bar_2/pull/7".to_string(),
                },
            ]
        );
    }

    #[test]
    fn extracts_linked_prs_from_events_and_truncates_utf8_at_16kb() {
        // Build a string with multi-byte UTF-8 chars ('é' = 2 bytes) crossing the 16,000 byte boundary.
        let mut long_output = "é".repeat(8_005); // 16,010 bytes
        long_output.push_str(" https://github.com/late/repo/pull/999");

        let events = vec![
            msg_event(
                "u1",
                "user",
                "Please ignore https://github.com/user/only/pull/1",
                vec![],
            ),
            tool_event(
                "t1",
                "Bash",
                Some("gh pr create -> https://github.com/acme/app/pull/12"),
                Some(&long_output),
                vec![],
            ),
            msg_event(
                "a1",
                "assistant",
                "Created https://github.com/ACME/app/pull/12 and https://github.com/acme/lib/pull/34.",
                vec![],
            ),
        ];

        let refs = extract_linked_prs_from_events(&events);
        assert_eq!(
            refs,
            vec![
                PrRef {
                    repo: "acme/app".to_string(),
                    number: 12,
                    url: "https://github.com/acme/app/pull/12".to_string(),
                },
                PrRef {
                    repo: "acme/lib".to_string(),
                    number: 34,
                    url: "https://github.com/acme/lib/pull/34".to_string(),
                },
            ]
        );
    }

    #[test]
    fn extracts_windows_posix_and_file_uri_media_paths() {
        let md = "Screenshots:\n\
                  - Win: `C:\\Users\\demo\\shot.PNG`\n\
                  - Posix: (/var/tmp/clip.mp4)\n\
                  - Relative: ./assets/logo.webp and audio/sound.m4a\n\
                  - File URI: [preview](file:///C:/Users/demo/preview.avif)\n\
                  - Remote ignored: https://cdn.example.com/banner.png and http://example.com/a.jpg\n\
                  - Non-media ignored: /var/tmp/notes.txt and photo.png.bak";
        let events = vec![
            msg_event("turn-1", "user", "Show media", vec![]),
            msg_event("asst-1", "assistant", md, vec![]),
        ];

        let extracted = extract_thread_media_from_events(&events);
        let targets: Vec<&str> = extracted
            .markdown_targets
            .iter()
            .map(|m| m.target.as_str())
            .collect();
        assert_eq!(
            targets,
            vec![
                "file:///C:/Users/demo/preview.avif",
                "C:\\Users\\demo\\shot.PNG",
                "/var/tmp/clip.mp4",
                "./assets/logo.webp",
                "audio/sound.m4a",
            ]
        );
        // Only absolute Windows/POSIX paths from assistant messages enter turn_paths
        assert_eq!(
            extracted.turn_paths,
            vec![
                "C:\\Users\\demo\\shot.PNG".to_string(),
                "/var/tmp/clip.mp4".to_string(),
            ]
        );
        assert!(extracted
            .markdown_targets
            .iter()
            .all(|m| m.turn_id.as_deref() == Some("turn-1")));
    }

    #[test]
    fn extracts_json_tool_details_files_and_user_attachments() {
        let mut tool = tool_event(
            "tool-1",
            "Screenshot",
            Some(r#"{"screenshotPath":"C:\\shots\\ui cap.png","imagePath":"C:\\shots\\alt.webp","path":"C:\\shots\\readme.md"}"#),
            Some("Saved also /tmp/extra.gif"),
            vec!["C:\\shots\\UI CAP.png", "src/main.rs"],
        );
        tool.started_at = Some(100);
        tool.completed_at = Some(250);

        let events = vec![
            msg_event(
                "turn-9",
                "user",
                "Here is my mockup",
                vec![ThreadAttachmentInput {
                    id: "att-1".to_string(),
                    name: "mockup.png".to_string(),
                    mime_type: "image/png".to_string(),
                    bytes: 4096,
                }],
            ),
            tool,
        ];

        let extracted = extract_thread_media_from_events(&events);
        assert_eq!(extracted.attachments.len(), 1);
        assert_eq!(extracted.attachments[0].id, "att-1");
        assert_eq!(extracted.attachments[0].event_id, "turn-9");
        assert_eq!(extracted.attachments[0].turn_id.as_deref(), Some("turn-9"));

        // `C:\shots\UI CAP.png` from files dedupes case-insensitively with `C:\shots\ui cap.png` from JSON detail
        let tool_paths: Vec<&str> = extracted
            .tool_targets
            .iter()
            .map(|t| t.target.as_str())
            .collect();
        assert_eq!(
            tool_paths,
            vec!["C:\\shots\\UI CAP.png", "C:\\shots\\alt.webp", "/tmp/extra.gif"]
        );
        assert_eq!(extracted.tool_targets[0].created_at, Some(250));
        assert_eq!(extracted.tool_targets[0].turn_id.as_deref(), Some("turn-9"));
        assert_eq!(
            extracted.turn_paths,
            vec![
                "C:\\shots\\UI CAP.png".to_string(),
                "C:\\shots\\alt.webp".to_string(),
                "/tmp/extra.gif".to_string(),
            ]
        );
    }

    #[test]
    fn skips_paths_over_512_chars_and_serializes_camel_case() {
        let long_path = format!("/tmp/{}.png", "a".repeat(520));
        let events = vec![msg_event("a1", "assistant", &long_path, vec![])];
        let extracted = extract_thread_media_from_events(&events);
        assert!(extracted.markdown_targets.is_empty());

        let json = serde_json::to_value(&extracted).expect("serialize ExtractedThreadMedia");
        assert!(json.get("turnPaths").is_some());
        assert!(json.get("toolTargets").is_some());
        assert!(json.get("markdownTargets").is_some());
        assert!(json.get("attachments").is_some());
    }

    #[test]
    fn utf8_truncation_handles_boundary_safely() {
        // 3-byte UTF-8 char '€'
        let s = "€".repeat(10); // 30 bytes
        assert_eq!(truncate_utf8_prefix(&s, 10).len(), 9);
        assert_eq!(truncate_utf8_prefix(&s, 30).len(), 30);
        assert_eq!(truncate_utf8_prefix(&s, 100).len(), 30);
    }
}
