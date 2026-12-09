//! Native VT100 terminal screen mirror backed by `vt100::Parser`.
//! Replaces `@xterm/headless` in both `pty-daemon.ts` and `agent-state/screen.ts`.

use crate::protocol::{PtyDaemonReadScreenResult, PtyDaemonSnapshotResult};
use std::collections::VecDeque;

const HEADLESS_SCROLLBACK: usize = 2_000;
const MAX_OSC_TITLE: usize = 500;
const MAX_OSC_PROGRESS: usize = 100;

/// Progressive scrollback caps tried when fitting remote/mobile snapshots into a frame
/// (matches `SCROLLBACK_STEPS` in `electron/main/services/remote/terminal-snapshot.ts`).
#[allow(dead_code)]
pub const SCROLLBACK_STEPS: [usize; 3] = [200, 50, 0];

struct ScrollbackLine {
    plain: String,
    ansi: String,
}

pub struct NativeScreen {
    parser: vt100::Parser,
    osc_title: String,
    osc_progress: String,
    osc_carry: String,
    scrollback: VecDeque<ScrollbackLine>,
    vt_scrollback_seen: usize,
}

impl NativeScreen {
    pub fn new(cols: u16, rows: u16) -> Self {
        let cols = cols.max(20);
        let rows = rows.max(5);
        Self {
            parser: vt100::Parser::new(rows, cols, HEADLESS_SCROLLBACK),
            osc_title: String::new(),
            osc_progress: String::new(),
            osc_carry: String::new(),
            scrollback: VecDeque::new(),
            vt_scrollback_seen: 0,
        }
    }

    fn current_vt_scrollback_len(parser: &mut vt100::Parser) -> usize {
        parser.set_scrollback(usize::MAX);
        let len = parser.screen().scrollback();
        parser.set_scrollback(0);
        len
    }

    pub fn process(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        self.scan_osc(data);
        // Feed in line-bounded segments so at most `rows` lines scroll off per step,
        // keeping `vt100::Parser::set_scrollback(capture)` strictly `<= rows`.
        for segment in data.split_inclusive('\n') {
            let (rows, cols) = self.parser.screen().size();
            let was_alt = self.parser.screen().alternate_screen();
            let was_at_bottom = self.parser.screen().cursor_position().0 + 1 >= rows;
            let prev_sb = self.vt_scrollback_seen;

            self.parser.process(segment.as_bytes());

            if was_alt || self.parser.screen().alternate_screen() {
                self.vt_scrollback_seen = Self::current_vt_scrollback_len(&mut self.parser);
                continue;
            }

            let new_sb = Self::current_vt_scrollback_len(&mut self.parser);
            let delta = if new_sb > prev_sb {
                new_sb - prev_sb
            } else if new_sb == HEADLESS_SCROLLBACK
                && prev_sb == HEADLESS_SCROLLBACK
                && was_at_bottom
                && segment.ends_with('\n')
            {
                1
            } else {
                0
            };
            self.vt_scrollback_seen = new_sb;

            if delta > 0 {
                let capture = delta.min(usize::from(rows)).min(new_sb);
                if capture > 0 {
                    self.parser.set_scrollback(capture);
                    let plain_rows: Vec<String> = self
                        .parser
                        .screen()
                        .rows(0, cols)
                        .take(capture)
                        .map(|line| line.trim_end().to_string())
                        .collect();
                    let ansi_rows: Vec<String> = self
                        .parser
                        .screen()
                        .rows_formatted(0, cols)
                        .take(capture)
                        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                        .collect();
                    self.parser.set_scrollback(0);

                    for (plain, ansi) in plain_rows.into_iter().zip(ansi_rows.into_iter()) {
                        if self.scrollback.len() >= HEADLESS_SCROLLBACK {
                            self.scrollback.pop_front();
                        }
                        self.scrollback.push_back(ScrollbackLine { plain, ansi });
                    }
                }
            }
        }
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.parser.set_size(rows.max(5), cols.max(20));
        self.vt_scrollback_seen = Self::current_vt_scrollback_len(&mut self.parser);
    }

    /// Plain-text visible viewport + OSC title and progress (matches `PaneScreen.read()`).
    pub fn read_screen(&self) -> PtyDaemonReadScreenResult {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let mut lines: Vec<String> = screen
            .rows(0, cols)
            .map(|line| line.trim_end().to_string())
            .collect();
        while matches!(lines.last(), Some(l) if l.is_empty()) {
            lines.pop();
        }
        let title = if !self.osc_title.is_empty() {
            self.osc_title.clone()
        } else {
            let t = screen.title();
            t.chars().take(MAX_OSC_TITLE).collect()
        };
        PtyDaemonReadScreenResult {
            screen: lines.join("\n"),
            osc_title: title,
            osc_progress: self.osc_progress.clone(),
            cols,
            rows,
        }
    }

    /// Serialized ANSI snapshot for `attachSession` (formatted contents + cursor state).
    pub fn snapshot(&self) -> String {
        let formatted = self.parser.screen().contents_formatted();
        String::from_utf8_lossy(&formatted).into_owned()
    }

    /// Structured snapshot for remote/mobile clients (replaces ephemeral `@xterm/headless` in `remote/terminal-snapshot.ts`).
    pub fn read_snapshot(&self) -> PtyDaemonSnapshotResult {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let (cursor_y, cursor_x) = screen.cursor_position();
        let ansi = String::from_utf8_lossy(&screen.contents_formatted()).into_owned();
        let plain = screen.contents();
        PtyDaemonSnapshotResult {
            ansi,
            plain,
            cols,
            rows,
            cursor_x,
            cursor_y,
        }
    }

    /// Structured snapshot with scrollback history capped to `max_scrollback_lines`
    /// (supports `SCROLLBACK_STEPS` = `[200, 50, 0]`).
    #[allow(dead_code)]
    pub fn read_snapshot_capped(&self, max_scrollback_lines: usize) -> PtyDaemonSnapshotResult {
        let screen = self.parser.screen();
        if max_scrollback_lines == 0 || screen.alternate_screen() || self.scrollback.is_empty() {
            return self.read_snapshot();
        }

        let (rows, cols) = screen.size();
        let (cursor_y, cursor_x) = screen.cursor_position();
        let keep = self
            .scrollback
            .len()
            .min(max_scrollback_lines.min(HEADLESS_SCROLLBACK));
        let start_idx = self.scrollback.len() - keep;

        let mut plain_lines: Vec<&str> = Vec::with_capacity(keep + usize::from(rows));
        for line in self.scrollback.iter().skip(start_idx) {
            plain_lines.push(line.plain.as_str());
        }
        let viewport_plain = screen.contents();
        if !viewport_plain.is_empty() {
            plain_lines.push(viewport_plain.as_str());
        }
        let plain = plain_lines.join("\n");

        let mut ansi = String::from("\x1b[0m");
        for line in self.scrollback.iter().skip(start_idx) {
            ansi.push_str(&line.ansi);
            ansi.push_str("\r\n");
        }
        let viewport_rows: Vec<String> = screen
            .rows_formatted(0, cols)
            .map(|row| String::from_utf8_lossy(&row).into_owned())
            .collect();
        ansi.push_str(&viewport_rows.join("\r\n"));
        ansi.push_str("\x1b[0m");
        ansi.push_str(&format!("\x1b[{};{}H", cursor_y + 1, cursor_x + 1));

        PtyDaemonSnapshotResult {
            ansi,
            plain,
            cols,
            rows,
            cursor_x,
            cursor_y,
        }
    }

    /// Captures OSC 0/2 (title) and OSC 9;4;<state>;<progress> across chunk boundaries.
    fn scan_osc(&mut self, chunk: &str) {
        let text = if self.osc_carry.is_empty() {
            chunk.to_string()
        } else {
            let mut combined = String::with_capacity(self.osc_carry.len() + chunk.len());
            combined.push_str(&self.osc_carry);
            combined.push_str(chunk);
            self.osc_carry.clear();
            combined
        };

        let bytes = text.as_bytes();
        let len = bytes.len();
        let mut i = 0;
        while i + 1 < len {
            if bytes[i] == 0x1b && bytes[i + 1] == b']' {
                let start = i + 2;
                let mut end = None;
                let mut next_i = len;
                let mut j = start;
                while j < len {
                    if bytes[j] == 0x07 {
                        end = Some(j);
                        next_i = j + 1;
                        break;
                    }
                    if bytes[j] == 0x1b && j + 1 < len && bytes[j + 1] == b'\\' {
                        end = Some(j);
                        next_i = j + 2;
                        break;
                    }
                    j += 1;
                }
                if let Some(end_idx) = end {
                    let payload = &text[start..end_idx];
                    if let Some(title) = payload
                        .strip_prefix("0;")
                        .or_else(|| payload.strip_prefix("2;"))
                    {
                        self.osc_title = title.chars().take(MAX_OSC_TITLE).collect();
                    } else if let Some(progress) = payload.strip_prefix("9;") {
                        if progress.starts_with("4;") {
                            self.osc_progress = progress.chars().take(MAX_OSC_PROGRESS).collect();
                        }
                    }
                    i = next_i;
                    continue;
                } else {
                    // Unterminated OSC at end of chunk: hold up to 1024 bytes.
                    let remain = &text[i..];
                    if remain.len() <= 1024 {
                        self.osc_carry = remain.to_string();
                    }
                    break;
                }
            }
            i += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_viewport_title_and_osc_progress() {
        let mut screen = NativeScreen::new(80, 24);
        screen.process("\x1b]0;OXE Agent\x07\x1b]9;4;1;65\x07\x1b[32mHello\x1b[0m World\r\nLine 2");
        let read = screen.read_screen();
        assert_eq!(read.screen, "Hello World\nLine 2");
        assert_eq!(read.osc_title, "OXE Agent");
        assert_eq!(read.osc_progress, "4;1;65");
        assert_eq!(read.cols, 80);
        assert_eq!(read.rows, 24);
    }

    #[test]
    fn read_snapshot_capped_respects_scrollback_steps_200_50_0() {
        let mut screen = NativeScreen::new(80, 5);
        let mut payload = String::new();
        for i in 1..=260 {
            if i > 1 {
                payload.push_str("\r\n");
            }
            payload.push_str(&format!("\x1b[36mline-{i:03}\x1b[0m"));
        }
        screen.process(&payload);

        let snap_200 = screen.read_snapshot_capped(SCROLLBACK_STEPS[0]);
        let snap_50 = screen.read_snapshot_capped(SCROLLBACK_STEPS[1]);
        let snap_0 = screen.read_snapshot_capped(SCROLLBACK_STEPS[2]);

        assert_eq!(SCROLLBACK_STEPS, [200, 50, 0]);
        assert_eq!(snap_200.cols, 80);
        assert_eq!(snap_200.rows, 5);

        // 5 visible rows (line-256..=line-260) + capped scrollback lines above.
        assert_eq!(snap_200.plain.lines().count(), 205);
        assert_eq!(snap_50.plain.lines().count(), 55);
        assert_eq!(snap_0.plain.lines().count(), 5);

        assert!(snap_200.plain.starts_with("line-056"));
        assert!(snap_200.plain.ends_with("line-260"));
        assert!(snap_50.plain.starts_with("line-206"));
        assert!(snap_50.plain.ends_with("line-260"));
        assert!(snap_0.plain.starts_with("line-256"));
        assert!(snap_0.plain.ends_with("line-260"));

        // Progressive size reduction across SCROLLBACK_STEPS.
        assert!(snap_200.ansi.len() > snap_50.ansi.len());
        assert!(snap_50.ansi.len() > snap_0.ansi.len());
        // Zero scrollback matches read_snapshot() verbatim.
        assert_eq!(snap_0, screen.read_snapshot());
    }

    #[test]
    fn read_snapshot_capped_handles_small_output_and_alternate_screen() {
        let mut screen = NativeScreen::new(80, 10);
        screen.process("hello\r\nworld");
        // No scrollback yet: capped snapshot falls back to viewport snapshot.
        assert_eq!(screen.read_snapshot_capped(200), screen.read_snapshot());

        // Enter alternate screen: scrollback is excluded while alt screen is active.
        screen.process("\x1b[?1049hALT SCREEN");
        let alt_snap = screen.read_snapshot_capped(200);
        assert_eq!(alt_snap, screen.read_snapshot());
        assert!(alt_snap.plain.contains("ALT SCREEN"));
    }
}
