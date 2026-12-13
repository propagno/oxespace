//! Bounded ring buffer with VT escape-sequence boundary safety.
//! Behavioral parity target for `electron/main/services/pty-ring-buffer.ts` + `shared/vt-trim.ts`.

use std::collections::VecDeque;

pub const DEFAULT_RING_CAPACITY_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VtTailState {
    Ground,
    Esc,
    EscIntermediate,
    Csi,
    Osc,
    OscEsc,
    Dcs,
    DcsEsc,
}

fn transition_after_esc(b: u8) -> VtTailState {
    match b {
        0x5b => VtTailState::Csi,
        0x5d => VtTailState::Osc,
        0x50 | 0x58 | 0x5e | 0x5f => VtTailState::Dcs,
        0x20..=0x2f => VtTailState::EscIntermediate,
        0x1b => VtTailState::Esc,
        _ => VtTailState::Ground,
    }
}

// OSC e DCS recebem texto UTF-8 válido. Só C2 9C representa U+009C (ST).
// O mesmo byte 9C também ocorre no meio ou no fim de outros caracteres.
fn advance_string(bytes: &[u8], index: usize, state: VtTailState) -> VtTailState {
    use VtTailState::*;
    match bytes[index] {
        0x18 | 0x1a => Ground,
        0x07 if matches!(state, Osc) => Ground,
        0x9c if index > 0 && bytes[index - 1] == 0xc2 => Ground,
        0x1b if matches!(state, Osc) => OscEsc,
        0x1b => DcsEsc,
        _ => state,
    }
}

pub fn scan_vt_state(text: &str, mut state: VtTailState) -> VtTailState {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if state == VtTailState::Ground {
            match bytes[i..].iter().position(|&b| b == 0x1b) {
                None => return VtTailState::Ground,
                Some(rel) => {
                    i += rel + 1;
                    if i >= bytes.len() {
                        return VtTailState::Esc;
                    }
                    state = transition_after_esc(bytes[i]);
                    i += 1;
                    continue;
                }
            }
        }
        let c = bytes[i];
        i += 1;
        state = match state {
            VtTailState::Esc => transition_after_esc(c),
            VtTailState::EscIntermediate => match c {
                0x20..=0x2f => VtTailState::EscIntermediate,
                0x1b => VtTailState::Esc,
                _ => VtTailState::Ground,
            },
            VtTailState::Csi => match c {
                0x40..=0x7e | 0x18 | 0x1a => VtTailState::Ground,
                0x1b => VtTailState::Esc,
                0x00..=0x3f => VtTailState::Csi,
                _ => VtTailState::Ground,
            },
            VtTailState::Osc | VtTailState::Dcs => advance_string(bytes, i - 1, state),
            VtTailState::OscEsc => {
                if c == 0x5c {
                    VtTailState::Ground
                } else {
                    transition_after_esc(c)
                }
            }
            VtTailState::DcsEsc => {
                if c == 0x5c {
                    VtTailState::Ground
                } else {
                    transition_after_esc(c)
                }
            }
            VtTailState::Ground => unreachable!(),
        };
    }
    state
}

fn skip_partial_vt_sequence(text: &str, mut state: VtTailState) -> (usize, VtTailState) {
    if state == VtTailState::Ground {
        return (0, VtTailState::Ground);
    }
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() && state != VtTailState::Ground {
        let c = bytes[i];
        i += 1;
        state = match state {
            VtTailState::Esc => transition_after_esc(c),
            VtTailState::EscIntermediate => match c {
                0x20..=0x2f => VtTailState::EscIntermediate,
                0x1b => return (i - 1, VtTailState::Ground),
                _ => VtTailState::Ground,
            },
            VtTailState::Csi => match c {
                0x40..=0x7e | 0x18 | 0x1a => VtTailState::Ground,
                0x1b => return (i - 1, VtTailState::Ground),
                0x00..=0x3f => VtTailState::Csi,
                _ => VtTailState::Ground,
            },
            // Preservar o novo ESC, salvo se for ST ou puder completá-lo na próxima leitura.
            VtTailState::Osc | VtTailState::Dcs
                if c == 0x1b && i < bytes.len() && bytes[i] != b'\\' =>
            {
                return (i - 1, VtTailState::Ground);
            }
            VtTailState::Osc | VtTailState::Dcs => advance_string(bytes, i - 1, state),
            VtTailState::OscEsc => {
                if c == 0x5c {
                    VtTailState::Ground
                } else {
                    transition_after_esc(c)
                }
            }
            VtTailState::DcsEsc => {
                if c == 0x5c {
                    VtTailState::Ground
                } else {
                    transition_after_esc(c)
                }
            }
            VtTailState::Ground => VtTailState::Ground,
        };
    }
    while i < text.len() && !text.is_char_boundary(i) {
        i += 1;
    }
    (i, state)
}

// Agrupar leituras pequenas reduz alocações sem mudar a unidade de descarte.
// Uma leitura maior fica sozinha e seu comprimento nunca passa por u16.
const BLOCK_BYTES: usize = 4096;
// Evita dobrar a alocação de uma leitura grande ao receber poucos bytes de eco.
const SMALL_READ_BYTES: usize = 512;
const _: () = assert!(BLOCK_BYTES <= u16::MAX as usize);

#[derive(Debug)]
struct Block {
    text: String,
    // Fins exclusivos de cada leitura, exceto a última (text.len()).
    ends: Vec<u16>,
    first: usize,
    start: usize,
}

impl Block {
    fn append(&mut self, data: &str, limit: usize) -> bool {
        let len = self.text.len();
        if data.len() > SMALL_READ_BYTES
            || (self.ends.is_empty() && len > SMALL_READ_BYTES)
            || len + data.len() > limit
        {
            return false;
        }
        self.ends.push(len as u16);
        if len + data.len() > self.text.capacity() && self.text.capacity() > limit / 2 {
            self.text.reserve_exact(limit - len);
        }
        self.text.push_str(data);
        true
    }

    fn head(&self) -> &str {
        let end = self
            .ends
            .get(self.first)
            .map_or(self.text.len(), |&n| n as usize);
        &self.text[self.start..end]
    }
}

#[derive(Debug)]
pub struct PtyRingBuffer {
    chunks: VecDeque<Block>,
    bytes: usize,
    capacity: usize,
    evicted_state: VtTailState,
}

impl PtyRingBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            chunks: VecDeque::new(),
            bytes: 0,
            capacity: capacity.max(64),
            evicted_state: VtTailState::Ground,
        }
    }

    pub fn push(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        self.bytes += data.len();
        let limit = self.capacity.min(BLOCK_BYTES);
        if !self
            .chunks
            .back_mut()
            .is_some_and(|b| b.append(data, limit))
        {
            self.chunks.push_back(Block {
                text: data.to_string(),
                ends: Vec::new(),
                first: 0,
                start: 0,
            });
        }

        // Mesmo acima do limite, a última leitura sobrevive ao descarte por tamanho.
        while self.bytes > self.capacity && self.bytes > data.len() {
            let head = self.chunks.front().unwrap().head();
            self.evicted_state = scan_vt_state(head, self.evicted_state);
            self.discard(head.len());
        }

        while !self.chunks.is_empty() && self.evicted_state != VtTailState::Ground {
            let head = self.chunks.front().unwrap().head();
            let (offset, next_state) = skip_partial_vt_sequence(head, self.evicted_state);
            self.evicted_state = next_state;
            if offset == 0 {
                break;
            }
            self.discard(offset);
        }
    }

    fn discard(&mut self, count: usize) {
        let block = self.chunks.front_mut().unwrap();
        let head_len = block.head().len();
        debug_assert!(count > 0 && count <= head_len);
        self.bytes -= count;
        block.start += count;
        if block.start == block.text.len() {
            self.chunks.pop_front();
        } else if count == head_len {
            block.first += 1;
        }
    }

    pub fn snapshot(&self) -> String {
        let mut out = String::with_capacity(self.bytes);
        for chunk in &self.chunks {
            out.push_str(&chunk.text[chunk.start..]);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserva_nova_sequencia_apos_interrupcao_no_corte() {
        for (inicio, resto) in [
            ("\x1b[38;", "5;"),
            ("\x1b(", " "),
            ("\x1b]0;", "Ü🌜"),
            ("\x1bP", "dados"),
        ] {
            for prefixo in ["", resto] {
                let mut ring = PtyRingBuffer::new(64);
                ring.push(&format!("{}{inicio}", "x".repeat(64 - inicio.len())));
                let nova = "\x1b[31mvermelho";
                ring.push(&format!("{prefixo}{nova}"));
                assert_eq!(ring.evicted_state, VtTailState::Ground);
                assert_eq!(ring.bytes, nova.len());
                assert_eq!(ring.snapshot(), nova);
                ring.push("\x1b[0m");
                assert_eq!(ring.snapshot(), format!("{nova}\x1b[0m"));
            }
        }
    }

    #[test]
    fn distingue_esc_retido_de_esc_ja_descartado() {
        for inicio in ["\x1b[38;", "\x1b(", "\x1b]", "\x1bP"] {
            let mut ring = PtyRingBuffer::new(64);
            ring.push(&format!("{}{inicio}", "x".repeat(64 - inicio.len())));
            ring.push("\x1b");
            ring.push("[31mtexto");
            let esperado = match inicio {
                "\x1b]" | "\x1bP" => "texto",
                _ => "\x1b[31mtexto",
            };
            assert_eq!(ring.snapshot(), esperado);
            assert_eq!(ring.bytes, esperado.len());
            assert_eq!(ring.evicted_state, VtTailState::Ground);
        }
    }

    #[test]
    fn byte_de_continuacao_utf8_nao_encerra_osc_ou_dcs_no_corte() {
        for inicio in ["\x1b]", "\x1bP", "\x1bX", "\x1b^", "\x1b_"] {
            for caractere in ["Ü", "✜", "✀", "🌜", "🜁"] {
                for (antes, depois) in [(caractere, ""), ("", caractere)] {
                    for fim in ["\u{9c}", "\x18", "\x1a", "\x1b\\", "\x07"] {
                        let mut ring = PtyRingBuffer::new(64);
                        let base = "x".repeat(64 - inicio.len() - antes.len());
                        ring.push(&format!("{base}{inicio}{antes}"));
                        ring.push(&format!("{depois}oculto{fim}visível"));
                        if fim == "\x07" && inicio != "\x1b]" {
                            assert_eq!(ring.snapshot(), "");
                            assert_eq!(ring.evicted_state, VtTailState::Dcs);
                            ring.push("\u{9c}visível");
                        }
                        assert_eq!(ring.snapshot(), "visível");
                        assert_eq!(ring.bytes, "visível".len());
                        assert_eq!(ring.evicted_state, VtTailState::Ground);
                    }
                }
            }
        }
    }

    #[test]
    fn aguarda_st_fragmentado_apos_descartar_unicode() {
        for inicio in ["\x1b]", "\x1bP"] {
            let mut ring = PtyRingBuffer::new(64);
            ring.push(&format!("{}{inicio}", "x".repeat(62)));
            for parte in ["Ü", "oculto", "🌜", "\x1b"] {
                ring.push(parte);
                assert_eq!(ring.snapshot(), "");
            }
            ring.push("\\ação");
            assert_eq!(ring.snapshot(), "ação");
        }
    }

    #[test]
    fn agrupa_leituras_sem_reservar_o_anel_vazio() {
        let mut ring = PtyRingBuffer::new(DEFAULT_RING_CAPACITY_BYTES);
        assert_eq!(ring.chunks.capacity(), 0);
        for _ in 0..BLOCK_BYTES * 2 {
            ring.push("x");
        }
        assert_eq!(ring.chunks.len(), 2);
        assert_eq!(ring.snapshot(), "x".repeat(BLOCK_BYTES * 2));
    }

    #[test]
    fn eco_apos_leitura_grande_nao_amplia_sua_alocacao() {
        let mut ring = PtyRingBuffer::new(DEFAULT_RING_CAPACITY_BYTES);
        let texto = "x".repeat(BLOCK_BYTES / 2 + 1);
        ring.push(&texto);
        let capacidade = ring.chunks[0].text.capacity();
        ring.push("a");
        ring.push("b");
        assert_eq!(ring.chunks.len(), 2);
        assert_eq!(ring.chunks[0].text.capacity(), capacidade);
        assert_eq!(ring.snapshot(), format!("{texto}ab"));
    }

    #[test]
    fn replay_equivale_ao_descarte_por_leitura_apos_cada_insercao() {
        let grande = "🚀".repeat(16385);
        let partes = [
            "ação",
            "",
            "\x1b[38;",
            "5;",
            "42mverde",
            "\x1b]0;",
            "título",
            "\x07ok",
            "\x1bP",
            "dados",
            "\x1b",
            "\\fim",
            "\r\n",
            "🚀",
            "0123456789",
        ];
        for limite in [64, 71, BLOCK_BYTES, BLOCK_BYTES + 13] {
            let mut ring = PtyRingBuffer::new(limite);
            let mut leituras = VecDeque::<&str>::new();
            let mut estado = VtTailState::Ground;
            let mut bytes = 0;
            for texto in partes
                .into_iter()
                .cycle()
                .take(2400)
                .chain([grande.as_str(), "fim"])
            {
                if !texto.is_empty() {
                    leituras.push_back(texto);
                    bytes += texto.len();
                }
                while bytes > limite && leituras.len() > 1 {
                    let antiga = leituras.pop_front().unwrap();
                    bytes -= antiga.len();
                    estado = scan_vt_state(antiga, estado);
                }
                while estado != VtTailState::Ground && !leituras.is_empty() {
                    let inicio = leituras.pop_front().unwrap();
                    let (corte, proximo) = skip_partial_vt_sequence(inicio, estado);
                    estado = proximo;
                    bytes -= corte;
                    if corte < inicio.len() {
                        leituras.push_front(&inicio[corte..]);
                    }
                }
                ring.push(texto);
                assert_eq!(ring.bytes, bytes);
                assert_eq!(ring.evicted_state, estado);
                assert_eq!(
                    ring.snapshot(),
                    leituras.iter().copied().collect::<String>()
                );
            }
        }
    }

    #[test]
    fn evicts_without_leaving_orphaned_csi_fragments() {
        let mut ring = PtyRingBuffer::new(64);
        ring.push(&format!("{}1234567890\x1b[38;5;", "a".repeat(50)));
        ring.push("42mVISIBLE_OK");
        let snap = ring.snapshot();
        assert_eq!(snap, "VISIBLE_OK");
    }
}
