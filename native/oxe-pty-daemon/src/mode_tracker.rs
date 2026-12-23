//! Tracks DEC private modes so re-attached views restore alt-screen, mouse,
//! bracketed paste, cursor visibility, and never get stuck in DEC 2026 sync.
//! Behavioral parity target for `electron/main/services/pty-mode-tracker.ts`.

use std::collections::BTreeSet;

const MAX_PARTIAL: usize = 32;

// Só esses prefixos podem formar um modo DEC com a próxima leitura.
fn is_partial(bytes: &[u8]) -> bool {
    match bytes {
        b"\x1b" | b"\x1b[" => true,
        [0x1b, b'[', b'?', params @ ..] => params.iter().all(|b| b.is_ascii_digit() || *b == b';'),
        _ => false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CursorState {
    Default,
    Shown,
    Hidden,
}

#[derive(Debug, Default)]
pub struct PtyModeTracker {
    enabled: BTreeSet<u16>,
    alt_screen_mode: Option<u16>,
    cursor: Option<CursorState>,
    carry: String,
}

impl PtyModeTracker {
    pub fn new() -> Self {
        Self {
            enabled: BTreeSet::new(),
            alt_screen_mode: None,
            cursor: Some(CursorState::Default),
            carry: String::new(),
        }
    }

    fn is_tracked(mode: u16) -> bool {
        matches!(
            mode,
            1 | 25 | 47 | 1000 | 1002 | 1003 | 1006 | 1047 | 1049 | 2004 | 2026
        )
    }

    pub fn consume(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        let mut combined;
        let text = if self.carry.is_empty() {
            data
        } else {
            combined = String::with_capacity(self.carry.len() + data.len());
            combined.push_str(&self.carry);
            combined.push_str(data);
            combined.as_str()
        };

        let bytes = text.as_bytes();
        let len = bytes.len();
        let mut i = 0;
        let mut last_end = 0;

        while i + 3 < len {
            if bytes[i] == 0x1b && bytes[i + 1] == b'[' && bytes[i + 2] == b'?' {
                let mut j = i + 3;
                while j < len && (bytes[j].is_ascii_digit() || bytes[j] == b';') {
                    j += 1;
                }
                if j < len && (bytes[j] == b'h' || bytes[j] == b'l') {
                    let set = bytes[j] == b'h';
                    let params = &text[i + 3..j];
                    for raw in params.split(';') {
                        if raw.is_empty() {
                            continue;
                        }
                        if let Ok(mode) = raw.parse::<u16>() {
                            if !Self::is_tracked(mode) {
                                continue;
                            }
                            if mode == 25 {
                                self.cursor = Some(if set {
                                    CursorState::Shown
                                } else {
                                    CursorState::Hidden
                                });
                            } else if matches!(mode, 47 | 1047 | 1049) {
                                self.alt_screen_mode = if set { Some(mode) } else { None };
                            } else if set {
                                self.enabled.insert(mode);
                            } else {
                                self.enabled.remove(&mode);
                            }
                        }
                    }
                    last_end = j + 1;
                    i = j + 1;
                    continue;
                }
            }
            i += 1;
        }

        let tail_start = last_end.max(len.saturating_sub(MAX_PARTIAL));
        let mut safe_start = tail_start;
        while safe_start < len && !text.is_char_boundary(safe_start) {
            safe_start += 1;
        }
        let tail = &text[safe_start..];
        self.carry.clear();
        if let Some(esc) = tail.rfind('\x1b') {
            let partial = &tail[esc..];
            if is_partial(partial.as_bytes()) {
                self.carry.push_str(partial);
            }
        }
    }

    pub fn prologue(&self) -> String {
        let mut out = String::new();
        if self.enabled.contains(&2026) {
            out.push_str("\x1b[?2026l");
        }
        if let Some(alt) = self.alt_screen_mode {
            out.push_str(&format!("\x1b[?{alt}h"));
        }
        for mode in [1u16, 1000, 1002, 1003, 1006, 2004] {
            if self.enabled.contains(&mode) {
                out.push_str(&format!("\x1b[?{mode}h"));
            }
        }
        if self.cursor == Some(CursorState::Hidden) {
            out.push_str("\x1b[?25l");
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn descarta_cores_da2_e_prefixos_invalidos() {
        let mut modos = PtyModeTracker::new();
        for fim in [
            "\x1b[0m",
            "\x1b[>0c",
            "\x1b[?25$",
            "\x1b[?🚀",
            "\x1b]0;título",
        ] {
            modos.consume(fim);
            assert!(modos.carry.is_empty());
        }
        modos.consume("\x1b[31m\x1b[?1049;2026h\x1b[0m\x1b[?25l\x1b[32m");
        assert!(modos.carry.is_empty());
        assert_eq!(modos.prologue(), "\x1b[?2026l\x1b[?1049h\x1b[?25l");
    }

    #[test]
    fn preserva_ultimo_prefixo_ate_o_limite_em_bytes() {
        for tamanho in [MAX_PARTIAL - 1, MAX_PARTIAL, MAX_PARTIAL + 1] {
            let prefixo = format!("\x1b[?{}1", ";".repeat(tamanho - 4));
            let mut modos = PtyModeTracker::new();
            modos.consume("🚀\x1b[?25");
            for i in 0..prefixo.len() {
                modos.consume(&prefixo[i..i + 1]);
                modos.consume("");
                if i < MAX_PARTIAL {
                    assert_eq!(modos.carry, &prefixo[..=i]);
                } else {
                    assert!(modos.carry.is_empty());
                }
            }
            modos.consume("h");
            assert_eq!(
                modos.prologue(),
                if tamanho <= MAX_PARTIAL {
                    "\x1b[?1h"
                } else {
                    ""
                }
            );
        }
    }

    #[test]
    fn restaura_modos_com_utf8_em_qualquer_divisao() {
        let dados = "ação\x1b[?1049h🚀\x1b[?25l\x1b[?2004h";
        for (i, _) in dados.char_indices() {
            let mut modos = PtyModeTracker::new();
            modos.consume(&dados[..i]);
            modos.consume(&dados[i..]);
            assert_eq!(modos.prologue(), "\x1b[?1049h\x1b[?2004h\x1b[?25l");
        }
    }

    #[test]
    fn tracks_split_alt_screen_and_sync_output() {
        let mut tracker = PtyModeTracker::new();
        tracker.consume("\x1b[?10");
        tracker.consume("49h\x1b[?2004;2026h\x1b[?25l");
        assert_eq!(
            tracker.prologue(),
            "\x1b[?2026l\x1b[?1049h\x1b[?2004h\x1b[?25l"
        );
        tracker.consume("\x1b[?2026l\x1b[?1049l\x1b[?25h");
        assert_eq!(tracker.prologue(), "\x1b[?2004h");
    }
}
