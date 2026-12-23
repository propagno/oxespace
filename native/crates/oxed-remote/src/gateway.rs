//! Native RFC 6455 WebSocket upgrade validator, frame codec, and topic subscription registry
//! for the OXESpace Remote Gateway (`oxed-remote`). Zero external crypto/WS crate overhead.

use std::collections::{HashMap, HashSet};

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// Validates an incoming HTTP WebSocket upgrade request against OXESpace Remote Gateway rules:
/// - Rejects browser-originated upgrades (`Origin` header present) to prevent CSWSH
/// - Enforces exact request path (`/ws`)
/// - Requires `Upgrade: websocket` and a non-empty `Sec-WebSocket-Key`
pub fn validate_ws_upgrade_request(
    path: &str,
    headers: &HashMap<String, String>,
) -> Result<String, &'static str> {
    if path != "/ws" {
        return Err("invalid_path");
    }
    let lower: HashMap<String, &str> = headers
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), v.as_str().trim()))
        .collect();

    if lower.contains_key("origin") {
        return Err("browser_origin_forbidden");
    }
    let upgrade = lower.get("upgrade").copied().unwrap_or("");
    if !upgrade.eq_ignore_ascii_case("websocket") {
        return Err("missing_upgrade_websocket");
    }
    let key = lower.get("sec-websocket-key").copied().unwrap_or("");
    if key.len() < 16 || key.len() > 128 {
        return Err("invalid_websocket_key");
    }
    Ok(compute_ws_accept_key(key))
}

/// Computes the RFC 6455 `Sec-WebSocket-Accept` header value (`base64(sha1(key + GUID))`).
pub fn compute_ws_accept_key(client_key: &str) -> String {
    let mut input = Vec::with_capacity(client_key.len() + WS_GUID.len());
    input.extend_from_slice(client_key.as_bytes());
    input.extend_from_slice(WS_GUID.as_bytes());
    let digest = sha1_bytes(&input);
    base64_encode(&digest)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsFrame {
    pub fin: bool,
    pub opcode: u8,
    pub payload: Vec<u8>,
}

/// Decodes a single client-to-server (masked) or server-to-client WebSocket frame.
/// Enforces `max_payload_bytes` to protect memory against hostile frames.
pub fn decode_ws_frame(buf: &[u8], max_payload_bytes: usize) -> Result<(WsFrame, usize), &'static str> {
    if buf.len() < 2 {
        return Err("incomplete_header");
    }
    let fin = (buf[0] & 0x80) != 0;
    let opcode = buf[0] & 0x0f;
    let masked = (buf[1] & 0x80) != 0;
    let len_byte = buf[1] & 0x7f;

    let (payload_len, mut offset) = match len_byte {
        0..=125 => (len_byte as usize, 2usize),
        126 => {
            if buf.len() < 4 {
                return Err("incomplete_length_16");
            }
            (u16::from_be_bytes([buf[2], buf[3]]) as usize, 4usize)
        }
        127 => {
            if buf.len() < 10 {
                return Err("incomplete_length_64");
            }
            let len64 = u64::from_be_bytes([
                buf[2], buf[3], buf[4], buf[5], buf[6], buf[7], buf[8], buf[9],
            ]);
            if len64 > max_payload_bytes as u64 {
                return Err("payload_too_large");
            }
            (len64 as usize, 10usize)
        }
        _ => unreachable!(),
    };

    if payload_len > max_payload_bytes {
        return Err("payload_too_large");
    }

    let mask_key = if masked {
        if buf.len() < offset + 4 {
            return Err("incomplete_mask");
        }
        let k = [buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]];
        offset += 4;
        Some(k)
    } else {
        None
    };

    if buf.len() < offset + payload_len {
        return Err("incomplete_payload");
    }

    let mut payload = buf[offset..offset + payload_len].to_vec();
    if let Some(mask) = mask_key {
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[i % 4];
        }
    }

    Ok((WsFrame { fin, opcode, payload }, offset + payload_len))
}

/// Encodes an unmasked server-to-client WebSocket frame.
pub fn encode_ws_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | (opcode & 0x0f));
    if payload.len() <= 125 {
        out.push(payload.len() as u8);
    } else if payload.len() <= u16::MAX as usize {
        out.push(126);
        out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    } else {
        out.push(127);
        out.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    out.extend_from_slice(payload);
    out
}

/// Per-connection topic subscription tracker with hard cap enforcement.
#[derive(Debug)]
pub struct SubscriptionRegistry {
    max_per_conn: usize,
    topics_by_conn: HashMap<String, HashSet<String>>,
}

impl SubscriptionRegistry {
    pub fn new(max_per_conn: usize) -> Self {
        Self {
            max_per_conn: max_per_conn.max(1),
            topics_by_conn: HashMap::new(),
        }
    }

    pub fn subscribe(&mut self, conn_id: &str, topic: &str) -> Result<(), &'static str> {
        let set = self.topics_by_conn.entry(conn_id.to_string()).or_default();
        if !set.contains(topic) && set.len() >= self.max_per_conn {
            return Err("subscription_limit_exceeded");
        }
        set.insert(topic.to_string());
        Ok(())
    }

    pub fn unsubscribe(&mut self, conn_id: &str, topic: &str) -> bool {
        self.topics_by_conn
            .get_mut(conn_id)
            .map(|set| set.remove(topic))
            .unwrap_or(false)
    }

    pub fn disconnect(&mut self, conn_id: &str) {
        self.topics_by_conn.remove(conn_id);
    }

    pub fn subscribers_for(&self, topic: &str) -> Vec<String> {
        self.topics_by_conn
            .iter()
            .filter_map(|(conn, set)| if set.contains(topic) { Some(conn.clone()) } else { None })
            .collect()
    }
}

/// Minimal FIPS 180-4 SHA-1 strictly for RFC 6455 `Sec-WebSocket-Accept` handshake keys.
fn sha1_bytes(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_rfc6455_accept_key_test_vector() {
        // Official RFC 6455 Section 1.3 test vector
        assert_eq!(
            compute_ws_accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn rejects_browser_origin_and_bad_paths() {
        let mut headers = HashMap::new();
        headers.insert("Upgrade".to_string(), "websocket".to_string());
        headers.insert("Sec-WebSocket-Key".to_string(), "dGhlIHNhbXBsZSBub25jZQ==".to_string());
        assert_eq!(
            validate_ws_upgrade_request("/ws", &headers).as_deref(),
            Ok("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")
        );
        assert_eq!(validate_ws_upgrade_request("/other", &headers), Err("invalid_path"));

        headers.insert("Origin".to_string(), "https://evil.example".to_string());
        assert_eq!(
            validate_ws_upgrade_request("/ws", &headers),
            Err("browser_origin_forbidden")
        );
    }

    #[test]
    fn roundtrips_ws_frame_and_enforces_subscription_limits() {
        let encoded = encode_ws_frame(1, b"{\"ok\":true}");
        let (frame, consumed) = decode_ws_frame(&encoded, 4096).unwrap();
        assert_eq!(consumed, encoded.len());
        assert_eq!(frame.opcode, 1);
        assert_eq!(frame.payload, b"{\"ok\":true}");

        let mut reg = SubscriptionRegistry::new(2);
        assert!(reg.subscribe("c1", "terminal:1").is_ok());
        assert!(reg.subscribe("c1", "terminal:2").is_ok());
        assert_eq!(reg.subscribe("c1", "terminal:3"), Err("subscription_limit_exceeded"));
        assert_eq!(reg.subscribers_for("terminal:1"), vec!["c1".to_string()]);
        reg.disconnect("c1");
        assert!(reg.subscribers_for("terminal:1").is_empty());
    }
}
