//! Primary Device Attributes (DA1) filter for headless/detached PTY sessions.
//! Behavioral parity target for `electron/main/services/pty-da1.ts`.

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

    pub fn filter(&mut self, chunk: &str, answer: bool) -> (String, usize) {
        let mut data = if self.carry.is_empty() {
            chunk.to_string()
        } else {
            let mut combined = String::with_capacity(self.carry.len() + chunk.len());
            combined.push_str(&self.carry);
            combined.push_str(chunk);
            self.carry.clear();
            combined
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
            self.carry = data[split..].to_string();
            data.truncate(split);
        }

        if !answer || !data.contains("\x1b[") {
            return (data, 0);
        }

        let bytes = data.as_bytes();
        let len = bytes.len();
        let mut out = String::with_capacity(len);
        let mut answered = 0;
        let mut i = 0;
        while i < len {
            if bytes[i] == 0x1b && i + 2 < len && bytes[i + 1] == b'[' {
                if bytes[i + 2] == b'c' {
                    answered += 1;
                    i += 3;
                    continue;
                }
                if bytes[i + 2] == b'0' && i + 3 < len && bytes[i + 3] == b'c' {
                    answered += 1;
                    i += 4;
                    continue;
                }
            }
            let ch = data[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        (out, answered)
    }

    pub fn release(&mut self) -> String {
        std::mem::take(&mut self.carry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
