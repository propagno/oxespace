//! Native VT100 terminal screen mirror backed by `vt100::Parser`.
//! Replaces `@xterm/headless` in both `pty-daemon.ts` and `agent-state/screen.ts`.

use crate::protocol::{PtyDaemonReadScreenResult, PtyDaemonSnapshotResult};
use std::collections::VecDeque;

const HEADLESS_SCROLLBACK: usize = 2_000;
const MAX_OSC_TITLE: usize = 500;
const MAX_OSC_PROGRESS: usize = 100;

/// Progressive scrollback caps tried when fitting remote/mobile snapshots into a frame
/// (matches `SCROLLBACK_STEPS` in `electron/main/services/remote/terminal-snapshot.ts`).
pub const SCROLLBACK_STEPS: [usize; 3] = [200, 50, 0];

struct ScrollbackLine {
    plain: String,
    ansi: String,
}

impl ScrollbackLine {
    fn new(plain: String, bytes: Vec<u8>) -> Self {
        // Evita reter a folga dos buffers do vt100 em até 2.000 linhas.
        let trimmed = plain.trim_end();
        let plain = if trimmed.len() == plain.capacity() {
            plain
        } else {
            trimmed.to_owned()
        };
        let ansi = if bytes.len() == bytes.capacity() {
            String::from_utf8(bytes)
                .unwrap_or_else(|err| String::from_utf8_lossy(err.as_bytes()).into_owned())
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };
        Self { plain, ansi }
    }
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
                    let screen = self.parser.screen();
                    let lines = screen.rows(0, cols).zip(screen.rows_formatted(0, cols));
                    for (plain, bytes) in lines.take(capture) {
                        if self.scrollback.len() >= HEADLESS_SCROLLBACK {
                            self.scrollback.pop_front();
                        }
                        self.scrollback.push_back(ScrollbackLine::new(plain, bytes));
                    }
                    self.parser.set_scrollback(0);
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

    /// Tenta cada tamanho efetivo de histórico uma só vez. A tela visível
    /// permanece inteira mesmo quando excede o orçamento.
    pub(crate) fn read_snapshot_with_budget(
        &self,
        max_bytes: Option<usize>,
        max_scrollback_lines: Option<usize>,
    ) -> PtyDaemonSnapshotResult {
        let requested = max_scrollback_lines.unwrap_or(SCROLLBACK_STEPS[0]);
        let Some(budget) = max_bytes else {
            return self.read_snapshot_capped(requested);
        };
        let available = requested.min(self.scrollback.len());
        if available == 0 || self.parser.screen().alternate_screen() {
            return self.read_snapshot();
        }

        let mut previous = 0;
        for &step in &SCROLLBACK_STEPS {
            let lines = step.min(available);
            if lines == 0 || lines == previous {
                continue;
            }
            let snap = self.read_snapshot_capped(lines);
            if snap.ansi.len() + snap.plain.len() <= budget {
                return snap;
            }
            previous = lines;
        }
        self.read_snapshot()
    }

    /// Structured snapshot with scrollback history capped to `max_scrollback_lines`
    /// (supports `SCROLLBACK_STEPS` = `[200, 50, 0]`).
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
        // A única cauda de um byte é ESC. Se não abrir OSC, examine a
        // leitura diretamente, sem copiá-la para recompor outra sequência.
        if self.osc_carry.len() == 1 && !chunk.starts_with(']') {
            self.osc_carry.clear();
        }
        let mut combined;
        let text = if self.osc_carry.is_empty() {
            chunk
        } else {
            combined = String::with_capacity(self.osc_carry.len() + chunk.len());
            combined.push_str(&self.osc_carry);
            combined.push_str(chunk);
            self.osc_carry.clear();
            combined.as_str()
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
                    // OSC incompleto. Preserve no máximo 1.024 bytes.
                    let remain = &text[i..];
                    if remain.len() <= 1024 {
                        self.osc_carry = remain.to_string();
                    }
                    return;
                }
            }
            i += 1;
        }
        if i < len && bytes[i] == 0x1b {
            self.osc_carry.push('\x1b');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn historico_reutiliza_buffers_exatos_e_preserva_conversao_com_perdas() {
        let plain = String::from("ação 🚀");
        let bytes = Vec::from("\x1b[32mação 🚀");
        let original = (plain.as_ptr(), bytes.as_ptr());
        let linha = ScrollbackLine::new(plain, bytes);
        assert_eq!((linha.plain.as_ptr(), linha.ansi.as_ptr()), original);

        for dados in [&b""[..], b"\xffa\xc3", b"\x1b[31mverde"] {
            for extra in [0, 256] {
                let mut plain = String::with_capacity(256);
                plain.push_str("ação \t\u{2003}");
                let mut bytes = Vec::with_capacity(dados.len() + extra);
                bytes.extend_from_slice(dados);
                let esperado = String::from_utf8_lossy(dados).into_owned();
                let linha = ScrollbackLine::new(plain, bytes);
                assert_eq!(linha.plain, "ação");
                assert_eq!(linha.plain.capacity(), linha.plain.len());
                assert_eq!(linha.ansi, esperado);
                assert_eq!(linha.ansi.capacity(), esperado.capacity());
            }
        }
    }

    #[test]
    fn historico_mantem_pares_e_restabelece_tela_apos_rotacao() {
        let mut tela = NativeScreen::new(40, 5);
        for i in 0..HEADLESS_SCROLLBACK + 7 {
            tela.process(&format!("\x1b[31mação {i}\x1b[0m  \r\n"));
        }
        assert_eq!(tela.scrollback.len(), HEADLESS_SCROLLBACK);
        assert_eq!(tela.parser.screen().scrollback(), 0);
        for (i, linha) in tela.scrollback.iter().enumerate() {
            let texto = format!("ação {}", i + 3);
            assert_eq!(linha.plain, texto);
            assert!(linha.ansi.contains(&texto));
            assert!(linha.ansi.contains('\x1b'));
        }
        let visivel = tela.read_screen().screen;
        assert!(visivel.starts_with("ação 2003\n"));
        assert!(visivel.ends_with("ação 2006"));
    }

    #[test]
    fn osc_atualiza_valores_anteriores_em_cada_corte_utf8() {
        for fim in ["\x07", "\x1b\\"] {
            for (comando, titulo, progresso) in [
                ("0;ação 🚀", "ação 🚀", "4;1;10"),
                ("2;ação 🚀", "ação 🚀", "4;1;10"),
                ("9;4;1;65", "antigo", "4;1;65"),
            ] {
                let texto = format!("\x1b]{comando}{fim}");
                for (corte, _) in texto.char_indices().skip(1) {
                    let mut tela = NativeScreen::new(20, 5);
                    tela.process("\x1b]0;antigo\x07\x1b]9;4;1;10\x07");
                    tela.process(&texto[..corte]);
                    assert_eq!(tela.osc_title, "antigo");
                    assert_eq!(tela.osc_progress, "4;1;10");
                    tela.process(&texto[corte..]);
                    let leitura = tela.read_screen();
                    assert_eq!(leitura.osc_title, titulo, "{texto:?} em {corte}");
                    assert_eq!(leitura.osc_progress, progresso, "{texto:?} em {corte}");
                    assert!(tela.osc_carry.is_empty());
                }
            }
        }
    }

    #[test]
    fn osc_descarta_cor_e_respeita_limite_da_cauda() {
        let mut tela = NativeScreen::new(20, 5);
        tela.process("texto\x1b");
        tela.process("");
        tela.process("[32mverde\x1b");
        tela.process("]2;novo\x07");
        assert_eq!(tela.read_screen().screen, "textoverde");
        assert_eq!(tela.osc_title, "novo");
        for bytes in [1023, 1024, 1025] {
            let mut tela = NativeScreen::new(20, 5);
            tela.scan_osc("\x1b");
            tela.scan_osc(&format!("]2;{}", "a".repeat(bytes - 4)));
            assert_eq!(tela.osc_carry.len(), if bytes <= 1024 { bytes } else { 0 });
            tela.scan_osc("\x07");
            assert_eq!(
                tela.osc_title.len(),
                if bytes <= 1024 { MAX_OSC_TITLE } else { 0 }
            );
            assert!(tela.osc_carry.is_empty());
        }
    }

    #[test]
    fn preserva_titulo_e_progresso_entre_leituras() {
        let mut screen = NativeScreen::new(80, 24);
        screen.process("ação\x1b]2;edi");
        screen.process("ção 🚀\x1b");
        screen.process("\\\x1b]9;4;1;");
        screen.process("65\x07fim");
        let read = screen.read_screen();
        assert_eq!(read.osc_title, "edição 🚀");
        assert_eq!(read.osc_progress, "4;1;65");
        assert!(screen.osc_carry.is_empty());
    }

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
    fn read_snapshot_preserva_limites_em_bytes_e_quadro_completo() {
        let mut tela = NativeScreen::new(80, 5);
        for i in 0..260 {
            tela.process(&format!("\x1b[36mação 🚀 {i}\x1b[0m\r\n"));
        }
        let visivel = tela.read_snapshot();
        let curto = tela.read_snapshot_capped(50);
        let longo = tela.read_snapshot_capped(200);
        let tamanho = |s: &PtyDaemonSnapshotResult| s.ansi.len() + s.plain.len();
        assert_ne!(curto, visivel);
        assert_ne!(longo, curto);
        for limite in [None, Some(200), Some(250)] {
            for (bytes, esperado) in [
                (tamanho(&longo), &longo),
                (tamanho(&longo) - 1, &curto),
                (tamanho(&curto), &curto),
                (tamanho(&curto) - 1, &visivel),
                (0, &visivel),
            ] {
                assert_eq!(
                    &tela.read_snapshot_with_budget(Some(bytes), limite),
                    esperado
                );
            }
        }
        for linhas in [0, 25, 50, 250] {
            let esperado = tela.read_snapshot_capped(linhas);
            assert_eq!(tela.read_snapshot_with_budget(None, Some(linhas)), esperado);
            if linhas <= 50 {
                let bytes = tamanho(&esperado);
                assert_eq!(
                    tela.read_snapshot_with_budget(Some(bytes), Some(linhas)),
                    esperado
                );
                assert_eq!(
                    tela.read_snapshot_with_budget(Some(bytes - 1), Some(linhas)),
                    visivel
                );
            }
        }
    }

    #[test]
    fn read_snapshot_com_historico_vazio_curto_e_tela_alternativa() {
        let mut tela = NativeScreen::new(80, 5);
        tela.process("início");
        assert_eq!(
            tela.read_snapshot_with_budget(Some(0), None),
            tela.read_snapshot()
        );
        tela.process(&"\r\nlinha".repeat(16));
        let completo = tela.read_snapshot_capped(200);
        let bytes = completo.ansi.len() + completo.plain.len();
        assert_ne!(completo, tela.read_snapshot());
        assert_eq!(tela.read_snapshot_with_budget(Some(bytes), None), completo);
        assert_eq!(
            tela.read_snapshot_with_budget(Some(bytes - 1), None),
            tela.read_snapshot()
        );
        tela.process("\x1b[?1049hsegunda tela");
        let alternativa = tela.read_snapshot();
        assert!(alternativa.plain.contains("segunda tela"));
        for bytes in [0, usize::MAX] {
            assert_eq!(
                tela.read_snapshot_with_budget(Some(bytes), None),
                alternativa
            );
        }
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
