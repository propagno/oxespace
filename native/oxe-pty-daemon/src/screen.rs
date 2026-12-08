//! Native VT100 terminal screen mirror backed by `vt100::Parser`.
//! Replaces `@xterm/headless` in both `pty-daemon.ts` and `agent-state/screen.ts`.

use crate::protocol::{PtyDaemonReadScreenResult, PtyDaemonSnapshotResult};

const HEADLESS_SCROLLBACK: usize = 2_000;
const MAX_OSC_TITLE: usize = 500;
const MAX_OSC_PROGRESS: usize = 100;

pub struct NativeScreen {
    parser: vt100::Parser,
    osc_title: String,
    osc_progress: String,
    osc_carry: String,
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
        }
    }

    pub fn process(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        self.scan_osc(data);
        self.parser.process(data.as_bytes());
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.parser.set_size(rows.max(5), cols.max(20));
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
}
