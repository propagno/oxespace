//! Native async `tokio::net::TcpListener` WebSocket server for OXESpace Remote Gateway (Wave F2).
//! Enforces CSWSH (`Origin` header rejection), `/ws` path check, RFC 6455 handshake,
//! per-device rate limiting, ephemeral token auth, topic subscriptions, 256 KB payload cap,
//! and graceful shutdown via `tokio::sync::watch`.

use crate::crypto_session::SessionKeyRing;
use crate::gateway::{
    decode_ws_frame, encode_ws_frame, validate_ws_upgrade_request, SubscriptionRegistry,
};
use crate::DeviceRateLimiter;
use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

/// Maximum allowed inbound WebSocket frame payload (256 KB).
pub const MAX_WS_PAYLOAD_BYTES: usize = 256 * 1024;
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;

pub const WS_OPCODE_TEXT: u8 = 0x1;
pub const WS_OPCODE_CLOSE: u8 = 0x8;
pub const WS_OPCODE_PING: u8 = 0x9;
pub const WS_OPCODE_PONG: u8 = 0xA;

/// Configuration for the native WebSocket gateway server.
#[derive(Debug, Clone)]
pub struct WsServerConfig {
    pub bind_addr: String,
    pub max_payload_bytes: usize,
    pub max_subscriptions_per_conn: usize,
    pub rate_limit_capacity: f64,
    pub rate_limit_refill_per_sec: f64,
}

impl Default for WsServerConfig {
    fn default() -> Self {
        Self {
            bind_addr: "127.0.0.1:0".to_string(),
            max_payload_bytes: MAX_WS_PAYLOAD_BYTES,
            max_subscriptions_per_conn: 32,
            rate_limit_capacity: 60.0,
            rate_limit_refill_per_sec: 10.0,
        }
    }
}

/// Shared gateway state protected by short-lived std mutexes (never held across `.await`).
pub struct WsGatewayState {
    pub key_ring: Mutex<SessionKeyRing>,
    pub subscriptions: Mutex<SubscriptionRegistry>,
    pub rate_limiter: Mutex<DeviceRateLimiter>,
}

/// Handle to a running WebSocket gateway server.
pub struct WsServerHandle {
    addr: SocketAddr,
    shutdown_tx: watch::Sender<bool>,
    state: Arc<WsGatewayState>,
}

impl WsServerHandle {
    pub fn local_addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn port(&self) -> u16 {
        self.addr.port()
    }

    pub fn state(&self) -> &Arc<WsGatewayState> {
        &self.state
    }

    pub fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }
}

/// Starts the async `tokio` WebSocket server and returns its bound address and shutdown handle.
pub async fn start_ws_server(
    config: WsServerConfig,
    key_ring: SessionKeyRing,
) -> Result<WsServerHandle, String> {
    let listener = TcpListener::bind(&config.bind_addr)
        .await
        .map_err(|e| format!("Failed to bind ws listener: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound ws address: {e}"))?;

    let state = Arc::new(WsGatewayState {
        key_ring: Mutex::new(key_ring),
        subscriptions: Mutex::new(SubscriptionRegistry::new(config.max_subscriptions_per_conn)),
        rate_limiter: Mutex::new(DeviceRateLimiter::new(
            config.rate_limit_capacity,
            config.rate_limit_refill_per_sec,
        )),
    });

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let max_payload_bytes = config.max_payload_bytes.clamp(1, MAX_WS_PAYLOAD_BYTES);
    let accept_state = Arc::clone(&state);
    let conn_counter = Arc::new(AtomicU64::new(1));

    tokio::spawn(async move {
        let mut shutdown = shutdown_rx.clone();
        loop {
            if *shutdown.borrow() {
                break;
            }
            let accepted = {
                let mut changed = std::pin::pin!(shutdown.changed());
                std::future::poll_fn(|cx| {
                    if changed.as_mut().poll(cx).is_ready() {
                        return Poll::Ready(None);
                    }
                    match listener.poll_accept(cx) {
                        Poll::Ready(res) => Poll::Ready(Some(res)),
                        Poll::Pending => Poll::Pending,
                    }
                })
                .await
            };
            let Some(Ok((stream, _peer))) = accepted else {
                break;
            };
            let id = conn_counter.fetch_add(1, Ordering::Relaxed);
            let conn_id = format!("ws-conn-{id}");
            let conn_state = Arc::clone(&accept_state);
            let conn_shutdown = shutdown_rx.clone();
            tokio::spawn(async move {
                handle_connection(stream, conn_id, conn_state, max_payload_bytes, conn_shutdown)
                    .await;
            });
        }
    });

    Ok(WsServerHandle {
        addr,
        shutdown_tx,
        state,
    })
}

enum UpgradeReadError {
    Closed,
    HeadersTooLarge,
    Malformed,
}

struct ParsedHttpUpgrade {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    leftover: Vec<u8>,
}

async fn read_or_shutdown(
    stream: &mut TcpStream,
    buf: &mut [u8],
    shutdown: &mut watch::Receiver<bool>,
) -> Option<std::io::Result<usize>> {
    if *shutdown.borrow() {
        return None;
    }
    let mut read_fut = std::pin::pin!(stream.read(buf));
    let mut changed_fut = std::pin::pin!(shutdown.changed());
    std::future::poll_fn(|cx| {
        if changed_fut.as_mut().poll(cx).is_ready() {
            return Poll::Ready(None);
        }
        match read_fut.as_mut().poll(cx) {
            Poll::Ready(res) => Poll::Ready(Some(res)),
            Poll::Pending => Poll::Pending,
        }
    })
    .await
}

async fn read_http_upgrade(
    stream: &mut TcpStream,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<ParsedHttpUpgrade, UpgradeReadError> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            return Err(UpgradeReadError::HeadersTooLarge);
        }
        let Some(read_res) = read_or_shutdown(stream, &mut chunk, shutdown).await else {
            return Err(UpgradeReadError::Closed);
        };
        let n = read_res.map_err(|_| UpgradeReadError::Closed)?;
        if n == 0 {
            return Err(UpgradeReadError::Closed);
        }
        buf.extend_from_slice(&chunk[..n]);
    };

    let header_str =
        std::str::from_utf8(&buf[..header_end]).map_err(|_| UpgradeReadError::Malformed)?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines.next().ok_or(UpgradeReadError::Malformed)?;
    let mut parts = request_line.split_ascii_whitespace();
    let method = parts.next().ok_or(UpgradeReadError::Malformed)?.to_string();
    let path = parts.next().ok_or(UpgradeReadError::Malformed)?.to_string();
    let _version = parts.next().ok_or(UpgradeReadError::Malformed)?;

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_string(), value.trim().to_string());
        }
    }

    let leftover = buf[header_end + 4..].to_vec();
    Ok(ParsedHttpUpgrade {
        method,
        path,
        headers,
        leftover,
    })
}

async fn write_http_error(stream: &mut TcpStream, status: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn handle_connection(
    mut stream: TcpStream,
    conn_id: String,
    state: Arc<WsGatewayState>,
    max_payload_bytes: usize,
    mut shutdown: watch::Receiver<bool>,
) {
    let upgrade = match read_http_upgrade(&mut stream, &mut shutdown).await {
        Ok(req) => req,
        Err(UpgradeReadError::HeadersTooLarge) => {
            write_http_error(&mut stream, "431 Request Header Fields Too Large").await;
            return;
        }
        Err(UpgradeReadError::Malformed) => {
            write_http_error(&mut stream, "400 Bad Request").await;
            return;
        }
        Err(UpgradeReadError::Closed) => return,
    };

    if !upgrade.method.eq_ignore_ascii_case("GET") {
        write_http_error(&mut stream, "405 Method Not Allowed").await;
        return;
    }

    let accept_key = match validate_ws_upgrade_request(&upgrade.path, &upgrade.headers) {
        Ok(key) => key,
        Err("browser_origin_forbidden") => {
            write_http_error(&mut stream, "403 Forbidden").await;
            return;
        }
        Err("invalid_path") => {
            write_http_error(&mut stream, "404 Not Found").await;
            return;
        }
        Err(_) => {
            write_http_error(&mut stream, "400 Bad Request").await;
            return;
        }
    };

    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept_key}\r\n\r\n"
    );
    if stream.write_all(handshake.as_bytes()).await.is_err() {
        return;
    }

    let mut frame_buf = upgrade.leftover;
    let mut chunk = [0u8; 4096];
    let mut authenticated_device: Option<String> = None;

    'conn: loop {
        loop {
            match decode_ws_frame(&frame_buf, max_payload_bytes) {
                Ok((frame, consumed)) => {
                    frame_buf.drain(..consumed);
                    match frame.opcode {
                        WS_OPCODE_PING => {
                            let pong = encode_ws_frame(WS_OPCODE_PONG, &frame.payload);
                            if stream.write_all(&pong).await.is_err() {
                                break 'conn;
                            }
                        }
                        WS_OPCODE_PONG => {}
                        WS_OPCODE_CLOSE => {
                            let close = encode_ws_frame(WS_OPCODE_CLOSE, &[]);
                            let _ = stream.write_all(&close).await;
                            break 'conn;
                        }
                        WS_OPCODE_TEXT => {
                            let reply = match std::str::from_utf8(&frame.payload) {
                                Ok(text) => handle_text_command(
                                    text,
                                    &conn_id,
                                    &state,
                                    &mut authenticated_device,
                                ),
                                Err(_) => {
                                    r#"{"type":"error","error":"invalid_utf8"}"#.to_string()
                                }
                            };
                            let out = encode_ws_frame(WS_OPCODE_TEXT, reply.as_bytes());
                            if stream.write_all(&out).await.is_err() {
                                break 'conn;
                            }
                        }
                        _ => {
                            let out = encode_ws_frame(
                                WS_OPCODE_TEXT,
                                br#"{"type":"error","error":"unsupported_opcode"}"#,
                            );
                            if stream.write_all(&out).await.is_err() {
                                break 'conn;
                            }
                        }
                    }
                }
                Err(
                    "incomplete_header"
                    | "incomplete_length_16"
                    | "incomplete_length_64"
                    | "incomplete_mask"
                    | "incomplete_payload",
                ) => break,
                Err("payload_too_large") => {
                    let close = encode_ws_frame(WS_OPCODE_CLOSE, &1009u16.to_be_bytes());
                    let _ = stream.write_all(&close).await;
                    break 'conn;
                }
                Err(_) => {
                    let close = encode_ws_frame(WS_OPCODE_CLOSE, &1002u16.to_be_bytes());
                    let _ = stream.write_all(&close).await;
                    break 'conn;
                }
            }
        }

        let Some(read_res) = read_or_shutdown(&mut stream, &mut chunk, &mut shutdown).await else {
            let close = encode_ws_frame(WS_OPCODE_CLOSE, &1001u16.to_be_bytes());
            let _ = stream.write_all(&close).await;
            break 'conn;
        };
        let n = match read_res {
            Ok(0) | Err(_) => break 'conn,
            Ok(n) => n,
        };
        if frame_buf.len().saturating_add(n) > max_payload_bytes.saturating_add(64) {
            let close = encode_ws_frame(WS_OPCODE_CLOSE, &1009u16.to_be_bytes());
            let _ = stream.write_all(&close).await;
            break 'conn;
        }
        frame_buf.extend_from_slice(&chunk[..n]);
    }

    if let Ok(mut subs) = state.subscriptions.lock() {
        subs.disconnect(&conn_id);
    }
    let _ = stream.shutdown().await;
}

fn handle_text_command(
    raw: &str,
    conn_id: &str,
    state: &WsGatewayState,
    authenticated_device: &mut Option<String>,
) -> String {
    let trimmed = raw.trim();
    let rate_key = authenticated_device.as_deref().unwrap_or(conn_id);
    if let Ok(mut limiter) = state.rate_limiter.lock() {
        if !limiter.allow(rate_key) {
            return r#"{"type":"error","error":"rate_limited"}"#.to_string();
        }
    }

    let (cmd, arg) = parse_command(trimmed);
    match cmd {
        "auth" => {
            let Some(token) = arg else {
                return r#"{"type":"auth_error","error":"missing_token"}"#.to_string();
            };
            let verify_res = state
                .key_ring
                .lock()
                .map_err(|_| "internal_lock_error")
                .and_then(|ring| ring.verify_token(token, now_ms()));
            match verify_res {
                Ok(device_id) => {
                    *authenticated_device = Some(device_id.clone());
                    format!(
                        r#"{{"type":"auth_ok","device_id":"{}"}}"#,
                        escape_json_str(&device_id)
                    )
                }
                Err(reason) => {
                    format!(
                        r#"{{"type":"auth_error","error":"{}"}}"#,
                        escape_json_str(reason)
                    )
                }
            }
        }
        "subscribe" => {
            if authenticated_device.is_none() {
                return r#"{"type":"error","error":"unauthenticated"}"#.to_string();
            }
            let Some(topic) = arg else {
                return r#"{"type":"error","error":"missing_topic"}"#.to_string();
            };
            let sub_res = state
                .subscriptions
                .lock()
                .map_err(|_| "internal_lock_error")
                .and_then(|mut subs| subs.subscribe(conn_id, topic));
            match sub_res {
                Ok(()) => format!(
                    r#"{{"type":"subscribed","topic":"{}"}}"#,
                    escape_json_str(topic)
                ),
                Err(reason) => format!(
                    r#"{{"type":"error","error":"{}"}}"#,
                    escape_json_str(reason)
                ),
            }
        }
        "unsubscribe" => {
            if authenticated_device.is_none() {
                return r#"{"type":"error","error":"unauthenticated"}"#.to_string();
            }
            let Some(topic) = arg else {
                return r#"{"type":"error","error":"missing_topic"}"#.to_string();
            };
            let removed = state
                .subscriptions
                .lock()
                .map(|mut subs| subs.unsubscribe(conn_id, topic))
                .unwrap_or(false);
            format!(
                r#"{{"type":"unsubscribed","topic":"{}","removed":{removed}}}"#,
                escape_json_str(topic)
            )
        }
        "ping" => r#"{"type":"pong"}"#.to_string(),
        _ => r#"{"type":"error","error":"unknown_command"}"#.to_string(),
    }
}

fn parse_command(text: &str) -> (&str, Option<&str>) {
    if text.starts_with('{') {
        if let Some(kind) = extract_json_string_field(text, "type") {
            let arg = match kind {
                "auth" => extract_json_string_field(text, "token"),
                "subscribe" | "unsubscribe" => extract_json_string_field(text, "topic"),
                _ => None,
            };
            return (kind, arg);
        }
    }
    let mut parts = text.splitn(2, char::is_whitespace);
    let head = parts.next().unwrap_or("");
    let rest = parts.next().map(str::trim).filter(|s| !s.is_empty());
    if head.eq_ignore_ascii_case("AUTH") {
        ("auth", rest)
    } else if head.eq_ignore_ascii_case("SUBSCRIBE") {
        ("subscribe", rest)
    } else if head.eq_ignore_ascii_case("UNSUBSCRIBE") {
        ("unsubscribe", rest)
    } else if head.eq_ignore_ascii_case("PING") {
        ("ping", None)
    } else {
        ("unknown", None)
    }
}

fn extract_json_string_field<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\"");
    let idx = json.find(&needle)?;
    let mut rest = json[idx + needle.len()..].trim_start();
    rest = rest.strip_prefix(':')?.trim_start();
    rest = rest.strip_prefix('"')?;
    let end = rest.find('"')?;
    Some(&rest[..end])
}

fn escape_json_str(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_masked_client_frame(opcode: u8, payload: &[u8], mask: [u8; 4]) -> Vec<u8> {
        let mut out = Vec::with_capacity(payload.len() + 14);
        out.push(0x80 | (opcode & 0x0f));
        if payload.len() <= 125 {
            out.push(0x80 | (payload.len() as u8));
        } else if payload.len() <= u16::MAX as usize {
            out.push(0x80 | 126);
            out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        } else {
            out.push(0x80 | 127);
            out.extend_from_slice(&(payload.len() as u64).to_be_bytes());
        }
        out.extend_from_slice(&mask);
        for (i, &b) in payload.iter().enumerate() {
            out.push(b ^ mask[i % 4]);
        }
        out
    }

    async fn read_one_ws_frame(stream: &mut TcpStream) -> crate::gateway::WsFrame {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 1024];
        loop {
            let n = stream.read(&mut chunk).await.unwrap();
            assert!(n > 0, "unexpected EOF waiting for WS frame");
            buf.extend_from_slice(&chunk[..n]);
            if let Ok((frame, _)) = decode_ws_frame(&buf, MAX_WS_PAYLOAD_BYTES) {
                return frame;
            }
        }
    }

    #[test]
    fn loopback_ws_server_rejects_cswsh_and_completes_upgrade_and_frame_roundtrip() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();

        rt.block_on(async {
            let ring = SessionKeyRing::new(b"ws-server-test-signing-key-32b!!".to_vec());
            let token = ring.issue_token("phone-test", now_ms(), 60_000).token;
            let handle = start_ws_server(WsServerConfig::default(), ring)
                .await
                .unwrap();
            let addr = handle.local_addr();

            // 1. CSWSH protection: reject request with Origin header with HTTP 403
            {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                let req = concat!(
                    "GET /ws HTTP/1.1\r\n",
                    "Host: 127.0.0.1\r\n",
                    "Upgrade: websocket\r\n",
                    "Connection: Upgrade\r\n",
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
                    "Origin: https://evil.example\r\n",
                    "\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut resp = Vec::new();
                stream.read_to_end(&mut resp).await.unwrap();
                let resp_str = String::from_utf8(resp).unwrap();
                assert!(
                    resp_str.starts_with("HTTP/1.1 403 Forbidden"),
                    "expected 403, got: {resp_str}"
                );
            }

            // 2. Non-/ws path rejection with HTTP 404
            {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                let req = concat!(
                    "GET /other HTTP/1.1\r\n",
                    "Host: 127.0.0.1\r\n",
                    "Upgrade: websocket\r\n",
                    "Connection: Upgrade\r\n",
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
                    "\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut resp = Vec::new();
                stream.read_to_end(&mut resp).await.unwrap();
                let resp_str = String::from_utf8(resp).unwrap();
                assert!(
                    resp_str.starts_with("HTTP/1.1 404 Not Found"),
                    "expected 404, got: {resp_str}"
                );
            }

            // 3. Valid RFC 6455 upgrade + ping/pong + auth + subscribe/unsubscribe + close
            {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                let req = concat!(
                    "GET /ws HTTP/1.1\r\n",
                    "Host: 127.0.0.1\r\n",
                    "Upgrade: websocket\r\n",
                    "Connection: Upgrade\r\n",
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
                    "\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();

                let mut resp_buf = [0u8; 512];
                let n = stream.read(&mut resp_buf).await.unwrap();
                let resp_str = std::str::from_utf8(&resp_buf[..n]).unwrap();
                assert!(resp_str.starts_with("HTTP/1.1 101 Switching Protocols\r\n"));
                assert!(resp_str.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"));

                // Ping -> Pong roundtrip
                let ping = encode_masked_client_frame(WS_OPCODE_PING, b"hb-1", [0x11, 0x22, 0x33, 0x44]);
                stream.write_all(&ping).await.unwrap();
                let pong = read_one_ws_frame(&mut stream).await;
                assert_eq!(pong.opcode, WS_OPCODE_PONG);
                assert_eq!(pong.payload, b"hb-1");

                // Auth with valid ephemeral token
                let auth_msg = format!("AUTH {token}");
                let auth_frame =
                    encode_masked_client_frame(WS_OPCODE_TEXT, auth_msg.as_bytes(), [1, 2, 3, 4]);
                stream.write_all(&auth_frame).await.unwrap();
                let auth_reply = read_one_ws_frame(&mut stream).await;
                assert_eq!(auth_reply.opcode, WS_OPCODE_TEXT);
                let auth_text = String::from_utf8(auth_reply.payload).unwrap();
                assert!(auth_text.contains(r#""type":"auth_ok""#));
                assert!(auth_text.contains(r#""device_id":"phone-test""#));

                // Subscribe & Unsubscribe
                let sub_frame = encode_masked_client_frame(
                    WS_OPCODE_TEXT,
                    br#"{"type":"subscribe","topic":"terminal:1"}"#,
                    [5, 6, 7, 8],
                );
                stream.write_all(&sub_frame).await.unwrap();
                let sub_reply = read_one_ws_frame(&mut stream).await;
                let sub_text = String::from_utf8(sub_reply.payload).unwrap();
                assert!(sub_text.contains(r#""type":"subscribed""#));
                assert!(sub_text.contains(r#""topic":"terminal:1""#));
                assert_eq!(
                    handle
                        .state()
                        .subscriptions
                        .lock()
                        .unwrap()
                        .subscribers_for("terminal:1")
                        .len(),
                    1
                );

                let unsub_frame = encode_masked_client_frame(
                    WS_OPCODE_TEXT,
                    b"UNSUBSCRIBE terminal:1",
                    [9, 10, 11, 12],
                );
                stream.write_all(&unsub_frame).await.unwrap();
                let unsub_reply = read_one_ws_frame(&mut stream).await;
                let unsub_text = String::from_utf8(unsub_reply.payload).unwrap();
                assert!(unsub_text.contains(r#""type":"unsubscribed""#));
                assert!(unsub_text.contains(r#""removed":true"#));

                // Graceful WS Close
                let close_frame = encode_masked_client_frame(WS_OPCODE_CLOSE, &[], [0, 0, 0, 0]);
                stream.write_all(&close_frame).await.unwrap();
                let close_reply = read_one_ws_frame(&mut stream).await;
                assert_eq!(close_reply.opcode, WS_OPCODE_CLOSE);
            }

            // 4. Payload cap rejection (frame declaring > 256 KB returns Close 1009)
            {
                let mut stream = TcpStream::connect(addr).await.unwrap();
                let req = concat!(
                    "GET /ws HTTP/1.1\r\n",
                    "Host: 127.0.0.1\r\n",
                    "Upgrade: websocket\r\n",
                    "Connection: Upgrade\r\n",
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n",
                    "\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut resp_buf = [0u8; 512];
                let _ = stream.read(&mut resp_buf).await.unwrap();

                // Header declaring 300_000 bytes (64-bit extended length)
                let mut oversized_header = vec![0x81, 0x80 | 127];
                oversized_header.extend_from_slice(&(300_000u64).to_be_bytes());
                oversized_header.extend_from_slice(&[0u8; 4]);
                stream.write_all(&oversized_header).await.unwrap();

                let close_reply = read_one_ws_frame(&mut stream).await;
                assert_eq!(close_reply.opcode, WS_OPCODE_CLOSE);
                assert_eq!(close_reply.payload, 1009u16.to_be_bytes());
            }

            handle.shutdown();
        });
    }
}
