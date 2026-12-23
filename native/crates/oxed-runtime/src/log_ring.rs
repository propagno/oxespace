//! High-throughput bounded structured log ring buffer (`StructuredLogRing`)
//! with max-line and max-byte eviction caps, monotonic sequence cursors,
//! ANSI CSI/OSC escape sequence stripping, automatic severity classification,
//! incremental cursor pagination, and multi-criteria filtering.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

/// Origin stream of a log line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogStream {
    Stdout,
    Stderr,
    System,
}

/// Ordered severity levels for structured log classification and filtering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogSeverity {
    Trace = 0,
    Debug = 1,
    Info = 2,
    Warn = 3,
    Error = 4,
}

/// Single structured log record stored inside [`StructuredLogRing`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogEntry {
    /// Monotonically increasing 1-based sequence cursor.
    pub seq: u64,
    /// Event timestamp in epoch milliseconds.
    pub timestamp_ms: u64,
    /// Logical producer identifier (service ID, job ID, container name, etc.).
    pub source: String,
    /// Origin stream (`stdout`, `stderr`, `system`).
    pub stream: LogStream,
    /// Classified or explicitly assigned severity.
    pub severity: LogSeverity,
    /// ANSI-stripped log message.
    pub message: String,
    /// Accounted payload size in bytes (`source.len() + message.len()`).
    pub byte_len: usize,
}

/// Filter criteria for [`StructuredLogRing::read_after`] and [`StructuredLogRing::search`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogFilter {
    /// Optional exact source match.
    pub source: Option<String>,
    /// Optional exact stream match.
    pub stream: Option<LogStream>,
    /// Optional minimum severity threshold (`entry.severity >= min_severity`).
    pub min_severity: Option<LogSeverity>,
    /// Optional exact severity match.
    pub exact_severity: Option<LogSeverity>,
    /// Optional substring query matched against `entry.message`.
    pub contains: Option<String>,
    /// Whether `contains` performs case-sensitive matching (default: `false`).
    #[serde(default)]
    pub case_sensitive: bool,
}

impl LogFilter {
    /// Returns `true` if `entry` satisfies all configured filter predicates.
    pub fn matches(&self, entry: &LogEntry) -> bool {
        if let Some(ref src) = self.source {
            if &entry.source != src {
                return false;
            }
        }
        if let Some(stream) = self.stream {
            if entry.stream != stream {
                return false;
            }
        }
        if let Some(min_sev) = self.min_severity {
            if entry.severity < min_sev {
                return false;
            }
        }
        if let Some(exact_sev) = self.exact_severity {
            if entry.severity != exact_sev {
                return false;
            }
        }
        if let Some(ref needle) = self.contains {
            if !needle.is_empty() {
                let matched = if self.case_sensitive {
                    entry.message.contains(needle.as_str())
                } else {
                    entry
                        .message
                        .to_ascii_lowercase()
                        .contains(&needle.to_ascii_lowercase())
                };
                if !matched {
                    return false;
                }
            }
        }
        true
    }
}

/// Paginated slice returned by [`StructuredLogRing::read_after`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogPage {
    pub entries: Vec<LogEntry>,
    /// Sequence cursor to pass to the next `read_after` call.
    pub next_cursor: u64,
    /// `true` when additional matching entries remain after `next_cursor`.
    pub has_more: bool,
    /// `true` when one or more entries after the requested cursor were evicted before reading.
    pub evicted_before_cursor: bool,
    /// Total entries currently retained in the ring buffer.
    pub total_buffered: usize,
}

/// Strips ANSI CSI (`ESC [ ...`), 8-bit C1 CSI (`\u{009B}`), OSC (`ESC ] ... BEL/ST`),
/// DCS/SOS/PM/APC strings, and 2/3-byte ESC sequences while preserving all valid UTF-8 text.
pub fn strip_ansi(input: &str) -> String {
    if !input.contains('\x1b') && !input.contains('\u{009b}') {
        return input.to_string();
    }

    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    consume_csi(&mut chars);
                }
                Some(']') => {
                    chars.next();
                    consume_osc(&mut chars);
                }
                Some('P') | Some('X') | Some('^') | Some('_') => {
                    chars.next();
                    consume_st_terminated(&mut chars);
                }
                Some('(') | Some(')') | Some('*') | Some('+') => {
                    chars.next();
                    let _ = chars.next();
                }
                Some(_) => {
                    let _ = chars.next();
                }
                None => {}
            }
        } else if ch == '\u{009b}' {
            consume_csi(&mut chars);
        } else {
            out.push(ch);
        }
    }

    out
}

fn consume_csi<I: Iterator<Item = char>>(chars: &mut std::iter::Peekable<I>) {
    for c in chars.by_ref() {
        let code = c as u32;
        if (0x40..=0x7E).contains(&code) {
            break;
        }
        // Stop defensively if we hit a non-CSI control/non-ASCII char
        if !(0x20..=0x3F).contains(&code) {
            break;
        }
    }
}

fn consume_osc<I: Iterator<Item = char>>(chars: &mut std::iter::Peekable<I>) {
    while let Some(c) = chars.next() {
        if c == '\x07' {
            break;
        }
        if c == '\x1b' && chars.peek() == Some(&'\\') {
            chars.next();
            break;
        }
    }
}

fn consume_st_terminated<I: Iterator<Item = char>>(chars: &mut std::iter::Peekable<I>) {
    while let Some(c) = chars.next() {
        if c == '\x1b' && chars.peek() == Some(&'\\') {
            chars.next();
            break;
        }
    }
}

/// Classifies an ANSI-stripped log line into a [`LogSeverity`].
///
/// Explicit level tokens in the structured header/prefix take precedence over `is_stderr`.
/// When no explicit token is detected, `is_stderr == true` defaults to [`LogSeverity::Error`]
/// and `is_stderr == false` defaults to [`LogSeverity::Info`].
pub fn classify_severity(clean_line: &str, is_stderr: bool) -> LogSeverity {
    let tokens: Vec<String> = clean_line
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .take(12)
        .map(|s| s.to_ascii_lowercase())
        .collect();

    // First check explicit key=value style (e.g. `level=warn`, `"level":"debug"`).
    for pair in tokens.windows(2) {
        if matches!(pair[0].as_str(), "level" | "lvl" | "severity") {
            if let Some(sev) = parse_severity_token(&pair[1]) {
                return sev;
            }
        }
    }

    // Next check standalone severity tokens in the leading tokens.
    for token in &tokens {
        if let Some(sev) = parse_severity_token(token) {
            return sev;
        }
    }

    if is_stderr {
        LogSeverity::Error
    } else {
        LogSeverity::Info
    }
}

fn parse_severity_token(token: &str) -> Option<LogSeverity> {
    match token {
        "error" | "err" | "fatal" | "panic" | "panicked" | "crit" | "critical" | "traceback" => {
            Some(LogSeverity::Error)
        }
        "warn" | "warning" => Some(LogSeverity::Warn),
        "info" => Some(LogSeverity::Info),
        "debug" | "dbg" => Some(LogSeverity::Debug),
        "trace" => Some(LogSeverity::Trace),
        _ => None,
    }
}

/// Bounded structured log ring buffer with dual max-line and max-byte eviction caps.
#[derive(Debug, Clone)]
pub struct StructuredLogRing {
    max_lines: usize,
    max_bytes: usize,
    current_bytes: usize,
    next_seq: u64,
    evicted_count: u64,
    entries: VecDeque<LogEntry>,
}

impl StructuredLogRing {
    /// Creates a new ring buffer enforcing both `max_lines` and `max_bytes` (each clamped to `>= 1`).
    pub fn new(max_lines: usize, max_bytes: usize) -> Self {
        Self {
            max_lines: max_lines.max(1),
            max_bytes: max_bytes.max(1),
            current_bytes: 0,
            next_seq: 1,
            evicted_count: 0,
            entries: VecDeque::new(),
        }
    }

    /// Pushes a raw log line, stripping ANSI escapes and auto-classifying severity.
    pub fn push(
        &mut self,
        timestamp_ms: u64,
        source: impl Into<String>,
        stream: LogStream,
        raw_line: &str,
    ) -> LogEntry {
        let message = strip_ansi(raw_line);
        let severity = classify_severity(&message, stream == LogStream::Stderr);
        self.push_clean(timestamp_ms, source.into(), stream, severity, message)
    }

    /// Pushes a raw log line with an explicit severity override while still stripping ANSI escapes.
    pub fn push_with_severity(
        &mut self,
        timestamp_ms: u64,
        source: impl Into<String>,
        stream: LogStream,
        severity: LogSeverity,
        raw_line: &str,
    ) -> LogEntry {
        let message = strip_ansi(raw_line);
        self.push_clean(timestamp_ms, source.into(), stream, severity, message)
    }

    fn push_clean(
        &mut self,
        timestamp_ms: u64,
        source: String,
        stream: LogStream,
        severity: LogSeverity,
        message: String,
    ) -> LogEntry {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        let byte_len = source.len().saturating_add(message.len());

        let entry = LogEntry {
            seq,
            timestamp_ms,
            source,
            stream,
            severity,
            message,
            byte_len,
        };

        // Evict oldest entries until both line and byte caps allow inserting the new entry.
        // If a single entry exceeds `max_bytes`, all older entries are evicted and the single
        // newest entry is retained so cursor progression never stalls.
        while !self.entries.is_empty()
            && (self.entries.len() >= self.max_lines
                || self.current_bytes.saturating_add(byte_len) > self.max_bytes)
        {
            if let Some(evicted) = self.entries.pop_front() {
                self.current_bytes = self.current_bytes.saturating_sub(evicted.byte_len);
                self.evicted_count = self.evicted_count.saturating_add(1);
            }
        }

        self.current_bytes = self.current_bytes.saturating_add(byte_len);
        self.entries.push_back(entry.clone());
        entry
    }

    /// Reads up to `limit` entries strictly after `cursor` (`entry.seq > cursor`) matching `filter`.
    ///
    /// Uses binary search over monotonic `seq` cursors. Pass `cursor = 0` to start from the oldest
    /// buffered entry.
    pub fn read_after(&self, cursor: u64, filter: &LogFilter, limit: usize) -> LogPage {
        let oldest_seq = self.oldest_seq();
        let latest_seq = self.latest_seq();

        let evicted_before_cursor = match oldest_seq {
            Some(_) if cursor == 0 => self.evicted_count > 0,
            Some(oldest) => oldest > cursor.saturating_add(1),
            None => false,
        };

        let mut lo = 0usize;
        let mut hi = self.entries.len();
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if self.entries[mid].seq <= cursor {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let start_idx = lo;

        let mut matched = Vec::new();
        let mut has_more = false;

        for entry in self.entries.iter().skip(start_idx) {
            if filter.matches(entry) {
                if matched.len() < limit {
                    matched.push(entry.clone());
                } else {
                    has_more = true;
                    break;
                }
            }
        }

        let next_cursor = if has_more {
            matched.last().map(|e| e.seq).unwrap_or(cursor)
        } else {
            latest_seq.max(cursor)
        };

        LogPage {
            entries: matched,
            next_cursor,
            has_more,
            evicted_before_cursor,
            total_buffered: self.entries.len(),
        }
    }

    /// Searches all currently buffered entries matching `filter`, returning up to `limit` entries.
    pub fn search(&self, filter: &LogFilter, limit: usize) -> Vec<LogEntry> {
        self.entries
            .iter()
            .filter(|entry| filter.matches(entry))
            .take(limit)
            .cloned()
            .collect()
    }

    /// Returns the number of currently buffered entries.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` when no entries are currently buffered.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Returns the current accounted byte size of buffered entries.
    pub fn current_bytes(&self) -> usize {
        self.current_bytes
    }

    /// Returns the configured maximum line capacity.
    pub fn max_lines(&self) -> usize {
        self.max_lines
    }

    /// Returns the configured maximum byte capacity.
    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    /// Returns the sequence cursor of the newest entry ever pushed (`0` if never pushed).
    pub fn latest_seq(&self) -> u64 {
        self.next_seq.saturating_sub(1)
    }

    /// Returns the sequence cursor of the oldest entry still in the buffer, if any.
    pub fn oldest_seq(&self) -> Option<u64> {
        self.entries.front().map(|e| e.seq)
    }

    /// Returns total entries evicted due to line or byte caps.
    pub fn evicted_count(&self) -> u64 {
        self.evicted_count
    }

    /// Clears buffered entries while preserving the monotonic sequence counter.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.current_bytes = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_ansi_csi_osc_and_utf8() {
        assert_eq!(strip_ansi("\x1b[31mERROR\x1b[0m: boom"), "ERROR: boom");
        assert_eq!(strip_ansi("\x1b[38;5;208mwarn\x1b[0m"), "warn");
        assert_eq!(strip_ansi("\x1b]0;Dev Server\x07listening"), "listening");
        assert_eq!(
            strip_ansi("\x1b]8;;https://example.com\x1b\\docs\x1b]8;;\x1b\\"),
            "docs"
        );
        assert_eq!(
            strip_ansi("\x1b[1;32m✓\x1b[0m pronto 🚀"),
            "✓ pronto 🚀"
        );
        assert_eq!(strip_ansi("\u{009b}33mcaution\u{009b}0m"), "caution");
        assert_eq!(strip_ansi("plain text"), "plain text");
    }

    #[test]
    fn severity_classification_rules() {
        assert_eq!(
            classify_severity("[2026-12-09] [ERROR] db timeout", false),
            LogSeverity::Error
        );
        assert_eq!(
            classify_severity("{\"level\":\"warn\",\"msg\":\"slow\"}", false),
            LogSeverity::Warn
        );
        assert_eq!(
            classify_severity("DEBUG sql=select 1", false),
            LogSeverity::Debug
        );
        assert_eq!(
            classify_severity("TRACE entering loop", false),
            LogSeverity::Trace
        );
        assert_eq!(
            classify_severity("INFO: booted", true),
            LogSeverity::Info
        );
        assert_eq!(
            classify_severity("unclassified stderr line", true),
            LogSeverity::Error
        );
        assert_eq!(
            classify_severity("unclassified stdout line", false),
            LogSeverity::Info
        );
    }

    #[test]
    fn line_and_byte_cap_eviction() {
        // Line cap eviction
        let mut line_ring = StructuredLogRing::new(3, 10_000);
        for i in 1..=5 {
            line_ring.push(i * 10, "api", LogStream::Stdout, &format!("line {i}"));
        }
        assert_eq!(line_ring.len(), 3);
        assert_eq!(line_ring.oldest_seq(), Some(3));
        assert_eq!(line_ring.latest_seq(), 5);
        assert_eq!(line_ring.evicted_count(), 2);

        // Byte cap eviction: each entry has source "s" (1 byte) + "12345" (5 bytes) = 6 bytes.
        // Cap of 13 bytes retains at most 2 entries (12 bytes).
        let mut byte_ring = StructuredLogRing::new(100, 13);
        byte_ring.push(1, "s", LogStream::Stdout, "12345");
        byte_ring.push(2, "s", LogStream::Stdout, "12345");
        assert_eq!(byte_ring.len(), 2);
        assert_eq!(byte_ring.current_bytes(), 12);

        byte_ring.push(3, "s", LogStream::Stdout, "12345");
        assert_eq!(byte_ring.len(), 2);
        assert_eq!(byte_ring.current_bytes(), 12);
        assert_eq!(byte_ring.oldest_seq(), Some(2));
        assert_eq!(byte_ring.evicted_count(), 1);
    }

    #[test]
    fn incremental_cursor_pagination_and_eviction_gap() {
        let mut ring = StructuredLogRing::new(4, 10_000);
        ring.push(1, "web", LogStream::Stdout, "\x1b[32mINFO\x1b[0m boot 1");
        ring.push(2, "web", LogStream::Stdout, "WARN slow 2");
        ring.push(3, "api", LogStream::Stderr, "ERROR fail 3");
        ring.push(4, "web", LogStream::Stdout, "INFO ok 4");

        let all = LogFilter::default();
        let page1 = ring.read_after(0, &all, 2);
        assert_eq!(page1.entries.len(), 2);
        assert_eq!(page1.entries[0].seq, 1);
        assert_eq!(page1.entries[0].message, "INFO boot 1");
        assert_eq!(page1.entries[1].seq, 2);
        assert_eq!(page1.next_cursor, 2);
        assert!(page1.has_more);
        assert!(!page1.evicted_before_cursor);

        let page2 = ring.read_after(page1.next_cursor, &all, 2);
        assert_eq!(page2.entries.len(), 2);
        assert_eq!(page2.entries[0].seq, 3);
        assert_eq!(page2.entries[1].seq, 4);
        assert_eq!(page2.next_cursor, 4);
        assert!(!page2.has_more);

        // Push 4 more entries so seq 1..=4 are evicted; reading from old cursor 1 detects gap
        for i in 5..=8 {
            ring.push(i, "web", LogStream::Stdout, &format!("INFO line {i}"));
        }
        let gap_page = ring.read_after(1, &all, 10);
        assert!(gap_page.evicted_before_cursor);
        assert_eq!(gap_page.entries.first().unwrap().seq, 5);
        assert_eq!(gap_page.next_cursor, 8);
    }

    #[test]
    fn search_by_source_severity_and_substring() {
        let mut ring = StructuredLogRing::new(20, 10_000);
        ring.push(1, "api", LogStream::Stdout, "DEBUG cache lookup");
        ring.push(2, "api", LogStream::Stdout, "WARN cache miss on key=alpha");
        ring.push(3, "api", LogStream::Stderr, "ERROR db connection lost");
        ring.push(4, "web", LogStream::Stderr, "ERROR asset missing");

        let filter = LogFilter {
            source: Some("api".to_string()),
            stream: None,
            min_severity: Some(LogSeverity::Warn),
            exact_severity: None,
            contains: Some("CACHE".to_string()),
            case_sensitive: false,
        };
        let hits = ring.search(&filter, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].seq, 2);

        let err_filter = LogFilter {
            min_severity: Some(LogSeverity::Error),
            ..LogFilter::default()
        };
        let errs = ring.search(&err_filter, 10);
        assert_eq!(errs.len(), 2);
        assert_eq!(errs[0].source, "api");
        assert_eq!(errs[1].source, "web");
    }
}
