use std::borrow::Cow;
use std::io::{ErrorKind, Read};

const READ_SIZE: usize = 8192;

// Só uma sequência ainda válida pode continuar na próxima leitura. O byte
// inicial nunca é continuação de outra sequência, mesmo após um erro.
fn complete_len(bytes: &[u8]) -> usize {
    let size = match bytes {
        [.., 0..=0x7f] => return bytes.len(),
        [.., 0xc2..=0xf4] => return bytes.len() - 1,
        [.., 0xe0..=0xf4, 0x80..=0xbf] => 2,
        [.., 0xf0..=0xf4, 0x80..=0xbf, 0x80..=0xbf] => 3,
        _ => return bytes.len(),
    };
    let start = bytes.len() - size;
    // E0, ED, F0 e F4 restringem também o segundo byte.
    match std::str::from_utf8(&bytes[start..]) {
        Err(e) if e.error_len().is_none() => start,
        _ => bytes.len(),
    }
}

/// Preserve pipe read sizes for the coalescer. Only the incomplete final
/// codepoint (at most three bytes) may survive until the next read.
pub(super) struct OutputReader<R> {
    reader: R,
    buf: [u8; READ_SIZE + 3],
    pending: std::ops::Range<usize>,
    ended: bool,
}

impl<R: Read> OutputReader<R> {
    pub(super) fn new(reader: R) -> Self {
        Self {
            reader,
            buf: [0; READ_SIZE + 3],
            pending: 0..0,
            ended: false,
        }
    }

    /// The boolean indicates a short read, including the final replacement at EOF.
    pub(super) fn next_chunk(&mut self) -> Option<(Cow<'_, str>, bool)> {
        if self.ended {
            return None;
        }
        let prefix = self.pending.len();
        self.buf.copy_within(self.pending.clone(), 0);
        let n = loop {
            match self.reader.read(&mut self.buf[prefix..prefix + READ_SIZE]) {
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => {
                    self.ended = true;
                    return (prefix > 0).then_some((Cow::Borrowed("\u{fffd}"), true));
                }
                Ok(n) => break n,
            }
        };
        let end = prefix + n;
        let bytes = &self.buf[..end];
        self.pending = complete_len(bytes)..end;
        let complete = &bytes[..self.pending.start];
        let chunk = match std::str::from_utf8(complete) {
            Ok(valid) => Cow::Borrowed(valid),
            Err(_) => String::from_utf8_lossy(complete),
        };
        Some((chunk, n < READ_SIZE))
    }
}

#[cfg(any(windows, test))]
pub(super) fn interactive_read(
    previous: &mut Option<std::time::Instant>,
    now: std::time::Instant,
    short: bool,
) -> bool {
    let last = previous.replace(now);
    short
        && last.is_none_or(|at| {
            now.duration_since(at) >= crate::batcher::CoalescerConfig::default().window
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_pipe_reads_only_bypass_batching_after_idle() {
        use std::time::{Duration, Instant};
        let mut previous = None;
        let now = Instant::now();
        assert!(interactive_read(&mut previous, now, true));
        for i in 1..100 {
            assert!(!interactive_read(
                &mut previous,
                now + Duration::from_millis(i),
                true
            ));
        }
        let later = now + Duration::from_secs(1);
        assert!(!interactive_read(&mut previous, later, false));
        assert!(!interactive_read(&mut previous, later, true));
        assert!(interactive_read(
            &mut previous,
            later + Duration::from_secs(1),
            true
        ));
    }

    #[test]
    fn substitui_erros_sem_adiar_sufixos_invalidos() {
        for (bytes, pendentes) in [
            (&b"\xc0"[..], 0),
            (b"\xe0\x9f", 0),
            (b"\xed\xa0", 0),
            (b"\xf0\x8f\x80", 0),
            (b"\xf4\x90\x80", 0),
            (b"\xf5", 0),
            (b"\xff\xc2", 1),
            (b"\xe2\x82\xe0\xa0", 2),
            (b"\xff\xed\x9f", 2),
            (b"\x80\xf0\x90\x80", 3),
            (b"\xfe\xf4\x8f\xbf", 3),
        ] {
            let mut stream = OutputReader::new(bytes);
            let (chunk, short) = stream.next_chunk().unwrap();
            assert!(short);
            assert_eq!(
                chunk,
                String::from_utf8_lossy(&bytes[..bytes.len() - pendentes])
            );
            if pendentes > 0 {
                assert_eq!(stream.next_chunk(), Some((Cow::Borrowed("\u{fffd}"), true)));
            }
            assert!(stream.next_chunk().is_none());
        }
    }

    #[test]
    fn interrupcao_preserva_fragmento_e_tamanho_da_leitura() {
        struct Leitor(u8);
        impl Read for Leitor {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                assert_eq!(buf.len(), READ_SIZE);
                self.0 += 1;
                match self.0 {
                    1 => (&b"a\xf0\x9f"[..]).read(buf),
                    2 => Err(ErrorKind::Interrupted.into()),
                    3 => (&b"\x9a\x80"[..]).read(buf),
                    _ => Ok(0),
                }
            }
        }
        let mut stream = OutputReader::new(Leitor(0));
        assert!(matches!(
            stream.next_chunk(),
            Some((Cow::Borrowed("a"), true))
        ));
        assert!(matches!(
            stream.next_chunk(),
            Some((Cow::Borrowed("🚀"), true))
        ));
        assert!(stream.next_chunk().is_none());
    }

    #[test]
    fn preserves_every_split_including_invalid_bytes_and_incomplete_eof() {
        let bytes =
            b"prefix\xff\xfe\xc2\xa9\xe2\x82\xac\xF0\x9F\x98\x80\xe2\x82A\x1b[0mtail\xf0\x90";
        for split in 0..=bytes.len() {
            let mut stream = OutputReader::new(bytes[..split].chain(&bytes[split..]));
            let mut result = String::new();
            while let Some((chunk, short)) = stream.next_chunk() {
                assert!(short);
                result.push_str(&chunk);
                assert!(stream.pending.len() <= 3);
            }
            assert_eq!(result, String::from_utf8_lossy(bytes), "split {split}");
        }
    }

    #[test]
    fn drains_malformed_burst_before_next_read() {
        let mut bytes = vec![0xff; READ_SIZE * 32];
        bytes.extend_from_slice(b"end");
        let mut stream = OutputReader::new(bytes.as_slice());
        for _ in 0..32 {
            let (chunk, short) = stream.next_chunk().unwrap();
            assert!(!short);
            assert_eq!(chunk, "\u{fffd}".repeat(READ_SIZE));
            assert!(stream.pending.is_empty());
        }
        assert!(matches!(
            stream.next_chunk(),
            Some((Cow::Borrowed("end"), true))
        ));
        assert!(stream.next_chunk().is_none());
    }

    #[test]
    fn preserves_read_size_across_a_split_without_allocating() {
        let mut bytes = vec![b'x'; READ_SIZE - 3];
        bytes.extend_from_slice("🚀".as_bytes());
        bytes.extend_from_slice(&[b'y'; READ_SIZE - 1]);
        let mut stream = OutputReader::new(bytes.as_slice());
        let mut result = String::new();
        for _ in 0..2 {
            let (chunk, short) = stream.next_chunk().unwrap();
            assert!(matches!(chunk, Cow::Borrowed(_)));
            assert!(!short);
            result.push_str(&chunk);
        }
        assert_eq!(result.as_bytes(), bytes);
        assert!(stream.next_chunk().is_none());
    }
}
