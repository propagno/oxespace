//! Primary Device Attributes (DA1) filter for headless/detached PTY sessions.
//! Behavioral parity target for `electron/main/services/pty-da1.ts`.

use std::borrow::Cow;

pub const DA1_REPLY: &str = "\x1b[?1;2c";

#[allow(dead_code)]
pub fn strip_da1(data: &str) -> String {
    if !data.contains("\x1b[") {
        return data.to_string();
    }
    let bytes = data.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0;
    while i < len {
        if bytes[i] == 0x1b && i + 2 < len && bytes[i + 1] == b'[' {
            if bytes[i + 2] == b'c' {
                i += 3;
                continue;
            }
            if bytes[i + 2] == b'0' && i + 3 < len && bytes[i + 3] == b'c' {
                i += 4;
                continue;
            }
        }
        let ch = data[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[derive(Debug, Default)]
pub struct Da1Filter {
    carry: String,
}

impl Da1Filter {
    pub fn new() -> Self {
        Self {
            carry: String::new(),
        }
    }

    pub fn filter<'a>(&mut self, chunk: &'a str, answer: bool) -> (Cow<'a, str>, usize) {
        let mut data = if self.carry.is_empty() {
            Cow::Borrowed(chunk)
        } else {
            let mut combined = String::with_capacity(self.carry.len() + chunk.len());
            combined.push_str(&self.carry);
            combined.push_str(chunk);
            self.carry.clear();
            Cow::Owned(combined)
        };

        // Hold back trailing partial `\x1b`, `\x1b[`, or `\x1b[0`
        let tail_len = if data.ends_with("\x1b[0") {
            3
        } else if data.ends_with("\x1b[") {
            2
        } else if data.ends_with('\x1b') {
            1
        } else {
            0
        };
        if tail_len > 0 {
            let split = data.len() - tail_len;
            self.carry.push_str(&data[split..]);
            match &mut data {
                Cow::Borrowed(text) => *text = &text[..split],
                Cow::Owned(text) => text.truncate(split),
            }
        }

        if !answer {
            return (data, 0);
        }

        // Cores e outros controles ANSI passam sem reconstruir a leitura.
        let mut out = String::new();
        let mut answered = 0;
        let mut start = 0;
        for (i, _) in data.match_indices('\x1b') {
            let size = match &data.as_bytes()[i..] {
                [0x1b, b'[', b'c', ..] => 3,
                [0x1b, b'[', b'0', b'c', ..] => 4,
                _ => continue,
            };
            if answered == 0 {
                out.reserve_exact(data.len() - size);
            }
            out.push_str(&data[start..i]);
            start = i + size;
            answered += 1;
        }
        if answered == 0 {
            return (data, 0);
        }
        out.push_str(&data[start..]);
        (Cow::Owned(out), answered)
    }

    pub fn release(&mut self) -> String {
        std::mem::take(&mut self.carry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reutiliza_leitura_e_preserva_prefixo_ate_a_saida() {
        let mut filtro = Da1Filter::new();
        let dados = "0123456789ABCDEF".repeat(512);
        let (texto, respostas) = filtro.filter(&dados, false);
        assert!(matches!(texto, Cow::Borrowed(_)));
        assert_eq!(texto.as_ptr(), dados.as_ptr());
        assert_eq!(respostas, 0);
        let (fim, _) = filtro.filter("🚀\x1b[0", false);
        assert!(matches!(fim, Cow::Borrowed("🚀")));
        assert_eq!(filtro.release(), "\x1b[0");
        assert!(filtro.release().is_empty());
    }

    #[test]
    fn empresta_cores_e_da2_mesmo_com_cauda_pendente() {
        let mut filtro = Da1Filter::new();
        let dados = "\x1b[31mação🚀\x1b[0m\x1b[>c\x1b[00c\x1b[0";
        let (texto, n) = filtro.filter(dados, true);
        assert!(matches!(texto, Cow::Borrowed(_)));
        assert_eq!(texto.as_ptr(), dados.as_ptr());
        assert_eq!(texto, &dados[..dados.len() - 3]);
        assert_eq!(n, 0);
        assert_eq!(filtro.release(), "\x1b[0");
    }

    #[test]
    fn decide_quem_responde_ao_completar_a_consulta() {
        let mut filtro = Da1Filter::new();
        for consulta in ["\x1b[c", "\x1b[0c"] {
            for corte in 1..consulta.len() {
                for responder in [false, true] {
                    let (a, n) = filtro.filter(&consulta[..corte], !responder);
                    assert!(a.is_empty());
                    assert_eq!(n, 0);
                    let resto = format!("{}\x1b[c界\x1b[0c🚀\x1b[", &consulta[corte..]);
                    let (b, m) = filtro.filter(&resto, responder);
                    if responder {
                        assert_eq!(b, "界🚀");
                        assert_eq!(m, 3);
                    } else {
                        assert_eq!(b, format!("{consulta}\x1b[c界\x1b[0c🚀"));
                        assert_eq!(m, 0);
                    }
                    assert_eq!(filtro.release(), "\x1b[");
                }
            }
        }
    }

    #[test]
    fn preserva_utf8_e_consultas_em_todas_as_divisoes() {
        let dados = "ação\x1b[c🚀\x1b[0c\x1b[>c\x1b[";
        for (i, _) in dados.char_indices().chain([(dados.len(), '\0')]) {
            for responder in [false, true] {
                let mut filtro = Da1Filter::new();
                let (a, n) = filtro.filter(&dados[..i], responder);
                let (b, m) = filtro.filter(&dados[i..], responder);
                let saida = format!("{a}{b}{}", filtro.release());
                if responder {
                    assert_eq!(saida, strip_da1(dados), "corte {i}");
                    assert_eq!(n + m, 2);
                } else {
                    assert_eq!(saida, dados, "corte {i}");
                    assert_eq!(n + m, 0);
                }
            }
        }
    }

    #[test]
    fn filters_split_da1_and_ignores_da2() {
        let mut filter = Da1Filter::new();
        let (d1, a1) = filter.filter("hello\x1b[", true);
        assert_eq!(d1, "hello");
        assert_eq!(a1, 0);
        let (d2, a2) = filter.filter("0c world \x1b[>c", true);
        assert_eq!(d2, " world \x1b[>c");
        assert_eq!(a2, 1);
    }
}
