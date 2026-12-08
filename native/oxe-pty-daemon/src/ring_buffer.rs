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
            VtTailState::Osc => match c {
                0x07 | 0x18 | 0x1a | 0x9c => VtTailState::Ground,
                0x1b => VtTailState::OscEsc,
                _ => VtTailState::Osc,
            },
            VtTailState::OscEsc => {
                if c == 0x5c {
                    VtTailState::Ground
                } else {
                    transition_after_esc(c)
                }
            }
            VtTailState::Dcs => match c {
                0x18 | 0x1a | 0x9c => VtTailState::Ground,
                0x1b => VtTailState::DcsEsc,
                _ => VtTailState::Dcs,
            },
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
                0x1b => VtTailState::Esc,
                _ => VtTailState::Ground,
            },
            VtTailState::Csi => match c {
                0x40..=0x7e | 0x18 | 0x1a => VtTailState::Ground,
                0x1b => VtTailState::Esc,
                0x00..=0x3f => VtTailState::Csi,
                _ => VtTailState::Ground,
            },
            VtTailState::Osc => match c {
                0x07 | 0x18 | 0x1a | 0x9c => VtTailState::Ground,
                0x1b => VtTailState::OscEsc,
                _ => VtTailState::Osc,
            },
            VtTailState::OscEsc => {
                if c == 0x5c {
                    VtTailState::Ground
                } else {
                    transition_after_esc(c)
                }
            }
            VtTailState::Dcs => match c {
                0x18 | 0x1a | 0x9c => VtTailState::Ground,
                0x1b => VtTailState::DcsEsc,
                _ => VtTailState::Dcs,
            },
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

#[derive(Debug)]
pub struct PtyRingBuffer {
    chunks: VecDeque<String>,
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
        self.chunks.push_back(data.to_string());

        while self.bytes > self.capacity && self.chunks.len() > 1 {
            if let Some(evicted) = self.chunks.pop_front() {
                self.bytes -= evicted.len();
                self.evicted_state = scan_vt_state(&evicted, self.evicted_state);
            }
        }

        while !self.chunks.is_empty() && self.evicted_state != VtTailState::Ground {
            let (offset, next_state) = {
                let head = self.chunks.front().unwrap();
                skip_partial_vt_sequence(head, self.evicted_state)
            };
            self.evicted_state = next_state;
            if offset == 0 {
                break;
            }
            let head_len = self.chunks.front().unwrap().len();
            if offset >= head_len {
                self.chunks.pop_front();
                self.bytes -= head_len;
            } else {
                let head = self.chunks.front_mut().unwrap();
                *head = head[offset..].to_string();
                self.bytes -= offset;
                break;
            }
        }
    }

    pub fn snapshot(&self) -> String {
        let mut out = String::with_capacity(self.bytes);
        for chunk in &self.chunks {
            out.push_str(chunk);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_without_leaving_orphaned_csi_fragments() {
        let mut ring = PtyRingBuffer::new(64);
        ring.push(&format!("{}1234567890\x1b[38;5;", "a".repeat(50)));
        ring.push("42mVISIBLE_OK");
        let snap = ring.snapshot();
        assert_eq!(snap, "VISIBLE_OK");
    }
}
