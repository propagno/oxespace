use std::borrow::Cow;
use std::io::{ErrorKind, Read};

const READ_SIZE: usize = 8192;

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
        self.pending = end..end;
        let mut offset = 0;
        loop {
            let err = match std::str::from_utf8(&bytes[offset..]) {
                Ok(valid) if offset == 0 => return Some((Cow::Borrowed(valid), n < READ_SIZE)),
                Ok(_) => break,
                Err(err) => err,
            };
            offset += err.valid_up_to();
            match err.error_len() {
                Some(len) => offset += len,
                None => {
                    self.pending = offset..end;
                    break;
                }
            }
        }
        Some((
            String::from_utf8_lossy(&bytes[..self.pending.start]),
            n < READ_SIZE,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
