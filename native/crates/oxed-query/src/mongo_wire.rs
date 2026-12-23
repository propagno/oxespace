//! Pure-Rust BSON encoder/decoder and MongoDB Wire Protocol (`OP_MSG`, opcode 2013) client (Wave G2).

use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// MongoDB Wire Protocol `OP_MSG` opcode.
pub const OP_MSG_OPCODE: i32 = 2013;

/// Maximum accepted MongoDB wire message size (48 MiB per MongoDB spec).
const MAX_WIRE_MESSAGE_BYTES: usize = 48 * 1024 * 1024;

/// Maximum nesting depth for BSON documents/arrays to guard against stack overflow.
const MAX_BSON_DEPTH: usize = 64;

static NEXT_REQUEST_ID: AtomicI32 = AtomicI32::new(1);

/// Supported BSON value variants for pure-Rust encoding/decoding.
#[derive(Debug, Clone, PartialEq)]
pub enum BsonValue {
    Double(f64),
    String(String),
    Document(BsonDocument),
    Array(Vec<BsonValue>),
    Boolean(bool),
    Null,
    Int32(i32),
    Int64(i64),
}

/// Ordered BSON document preserving field insertion order (required by MongoDB commands).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct BsonDocument {
    pub fields: Vec<(String, BsonValue)>,
}

impl BsonDocument {
    /// Creates an empty BSON document.
    pub fn new() -> Self {
        Self { fields: Vec::new() }
    }

    /// Appends a field to the document and returns `&mut Self` for chaining.
    pub fn insert(&mut self, key: impl Into<String>, value: BsonValue) -> &mut Self {
        self.fields.push((key.into(), value));
        self
    }

    /// Returns the first field value matching `key`, if present.
    pub fn get(&self, key: &str) -> Option<&BsonValue> {
        self.fields.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// Converts this BSON document into a `serde_json::Value::Object`.
    pub fn to_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::with_capacity(self.fields.len());
        for (k, v) in &self.fields {
            map.insert(k.clone(), v.to_json());
        }
        serde_json::Value::Object(map)
    }

    /// Converts a `serde_json::Value::Object` into a `BsonDocument`.
    pub fn from_json(value: &serde_json::Value) -> Result<Self, String> {
        let obj = value
            .as_object()
            .ok_or_else(|| "Expected JSON object for BSON document".to_string())?;
        let mut doc = BsonDocument::new();
        for (k, v) in obj {
            doc.insert(k.clone(), BsonValue::from_json(v)?);
        }
        Ok(doc)
    }
}

impl BsonValue {
    /// Converts a `BsonValue` into a `serde_json::Value`.
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            BsonValue::Double(f) => serde_json::Number::from_f64(*f)
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null),
            BsonValue::String(s) => serde_json::Value::String(s.clone()),
            BsonValue::Document(d) => d.to_json(),
            BsonValue::Array(items) => {
                serde_json::Value::Array(items.iter().map(BsonValue::to_json).collect())
            }
            BsonValue::Boolean(b) => serde_json::Value::Bool(*b),
            BsonValue::Null => serde_json::Value::Null,
            BsonValue::Int32(n) => serde_json::Value::from(*n),
            BsonValue::Int64(n) => serde_json::Value::from(*n),
        }
    }

    /// Converts a `serde_json::Value` into a `BsonValue`.
    pub fn from_json(value: &serde_json::Value) -> Result<Self, String> {
        match value {
            serde_json::Value::Null => Ok(BsonValue::Null),
            serde_json::Value::Bool(b) => Ok(BsonValue::Boolean(*b)),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    if let Ok(i32_val) = i32::try_from(i) {
                        Ok(BsonValue::Int32(i32_val))
                    } else {
                        Ok(BsonValue::Int64(i))
                    }
                } else if let Some(f) = n.as_f64() {
                    Ok(BsonValue::Double(f))
                } else {
                    Err(format!("Unsupported JSON number for BSON: {n}"))
                }
            }
            serde_json::Value::String(s) => Ok(BsonValue::String(s.clone())),
            serde_json::Value::Array(arr) => {
                let mut out = Vec::with_capacity(arr.len());
                for item in arr {
                    out.push(BsonValue::from_json(item)?);
                }
                Ok(BsonValue::Array(out))
            }
            serde_json::Value::Object(_) => {
                Ok(BsonValue::Document(BsonDocument::from_json(value)?))
            }
        }
    }
}

fn write_cstring(buf: &mut Vec<u8>, s: &str) -> Result<(), String> {
    if s.as_bytes().contains(&0) {
        return Err("BSON cstring key cannot contain NUL byte".to_string());
    }
    buf.extend_from_slice(s.as_bytes());
    buf.push(0);
    Ok(())
}

fn encode_document_inner(
    doc: &BsonDocument,
    out: &mut Vec<u8>,
    depth: usize,
) -> Result<(), String> {
    if depth > MAX_BSON_DEPTH {
        return Err("BSON document exceeds maximum nesting depth".to_string());
    }
    let start = out.len();
    out.extend_from_slice(&0i32.to_le_bytes());

    for (key, value) in &doc.fields {
        match value {
            BsonValue::Double(v) => {
                out.push(0x01);
                write_cstring(out, key)?;
                out.extend_from_slice(&v.to_le_bytes());
            }
            BsonValue::String(s) => {
                out.push(0x02);
                write_cstring(out, key)?;
                let len = i32::try_from(s.len() + 1)
                    .map_err(|_| "BSON string exceeds i32 length".to_string())?;
                out.extend_from_slice(&len.to_le_bytes());
                out.extend_from_slice(s.as_bytes());
                out.push(0);
            }
            BsonValue::Document(sub) => {
                out.push(0x03);
                write_cstring(out, key)?;
                encode_document_inner(sub, out, depth + 1)?;
            }
            BsonValue::Array(items) => {
                out.push(0x04);
                write_cstring(out, key)?;
                let mut arr_doc = BsonDocument::new();
                for (idx, item) in items.iter().enumerate() {
                    arr_doc.insert(idx.to_string(), item.clone());
                }
                encode_document_inner(&arr_doc, out, depth + 1)?;
            }
            BsonValue::Boolean(b) => {
                out.push(0x08);
                write_cstring(out, key)?;
                out.push(if *b { 0x01 } else { 0x00 });
            }
            BsonValue::Null => {
                out.push(0x0A);
                write_cstring(out, key)?;
            }
            BsonValue::Int32(n) => {
                out.push(0x10);
                write_cstring(out, key)?;
                out.extend_from_slice(&n.to_le_bytes());
            }
            BsonValue::Int64(n) => {
                out.push(0x12);
                write_cstring(out, key)?;
                out.extend_from_slice(&n.to_le_bytes());
            }
        }
    }

    out.push(0x00);
    let total_len = i32::try_from(out.len() - start)
        .map_err(|_| "BSON document exceeds i32 length".to_string())?;
    out[start..start + 4].copy_from_slice(&total_len.to_le_bytes());
    Ok(())
}

/// Encodes a `BsonDocument` into BSON wire bytes.
pub fn encode_bson_document(doc: &BsonDocument) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    encode_document_inner(doc, &mut out, 0)?;
    Ok(out)
}

fn read_i32_le(bytes: &[u8], offset: usize) -> Result<i32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| "Unexpected EOF reading i32".to_string())?;
    Ok(i32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| "Unexpected EOF reading u32".to_string())?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_i64_le(bytes: &[u8], offset: usize) -> Result<i64, String> {
    let slice = bytes
        .get(offset..offset + 8)
        .ok_or_else(|| "Unexpected EOF reading i64".to_string())?;
    Ok(i64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

fn read_f64_le(bytes: &[u8], offset: usize) -> Result<f64, String> {
    let slice = bytes
        .get(offset..offset + 8)
        .ok_or_else(|| "Unexpected EOF reading f64".to_string())?;
    Ok(f64::from_le_bytes([
        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
    ]))
}

fn read_cstring(bytes: &[u8], offset: &mut usize, end: usize) -> Result<String, String> {
    let start = *offset;
    let rel_nul = bytes[start..end]
        .iter()
        .position(|&b| b == 0)
        .ok_or_else(|| "Unterminated BSON cstring".to_string())?;
    let key = std::str::from_utf8(&bytes[start..start + rel_nul])
        .map_err(|e| format!("Invalid UTF-8 in BSON cstring: {e}"))?
        .to_string();
    *offset = start + rel_nul + 1;
    Ok(key)
}

fn decode_document_at(
    bytes: &[u8],
    offset: &mut usize,
    depth: usize,
) -> Result<BsonDocument, String> {
    if depth > MAX_BSON_DEPTH {
        return Err("BSON document exceeds maximum nesting depth".to_string());
    }
    let start = *offset;
    let doc_len = read_i32_le(bytes, start)?;
    if doc_len < 5 {
        return Err(format!("Invalid BSON document length: {doc_len}"));
    }
    let doc_len_usize = doc_len as usize;
    let end = start
        .checked_add(doc_len_usize)
        .ok_or_else(|| "BSON document length overflow".to_string())?;
    if end > bytes.len() {
        return Err(format!(
            "Truncated BSON document: expected {doc_len_usize} bytes, have {}",
            bytes.len() - start
        ));
    }
    if bytes[end - 1] != 0x00 {
        return Err("BSON document missing trailing NUL terminator".to_string());
    }

    let mut pos = start + 4;
    let body_end = end - 1;
    let mut doc = BsonDocument::new();

    while pos < body_end {
        let tag = bytes[pos];
        pos += 1;
        let key = read_cstring(bytes, &mut pos, body_end)?;

        let value = match tag {
            0x01 => {
                if pos + 8 > body_end {
                    return Err("Truncated BSON double".to_string());
                }
                let v = read_f64_le(bytes, pos)?;
                pos += 8;
                BsonValue::Double(v)
            }
            0x02 => {
                if pos + 4 > body_end {
                    return Err("Truncated BSON string length".to_string());
                }
                let str_len = read_i32_le(bytes, pos)?;
                pos += 4;
                if str_len < 1 {
                    return Err(format!("Invalid BSON string length: {str_len}"));
                }
                let str_len_usize = str_len as usize;
                if pos + str_len_usize > body_end {
                    return Err("Truncated BSON string payload".to_string());
                }
                if bytes[pos + str_len_usize - 1] != 0x00 {
                    return Err("BSON string missing trailing NUL terminator".to_string());
                }
                let s = std::str::from_utf8(&bytes[pos..pos + str_len_usize - 1])
                    .map_err(|e| format!("Invalid UTF-8 in BSON string: {e}"))?
                    .to_string();
                pos += str_len_usize;
                BsonValue::String(s)
            }
            0x03 => {
                let sub = decode_document_at(bytes, &mut pos, depth + 1)?;
                BsonValue::Document(sub)
            }
            0x04 => {
                let arr_doc = decode_document_at(bytes, &mut pos, depth + 1)?;
                let items = arr_doc.fields.into_iter().map(|(_, v)| v).collect();
                BsonValue::Array(items)
            }
            0x08 => {
                if pos + 1 > body_end {
                    return Err("Truncated BSON boolean".to_string());
                }
                let b = match bytes[pos] {
                    0x00 => false,
                    0x01 => true,
                    other => return Err(format!("Invalid BSON boolean byte: 0x{other:02x}")),
                };
                pos += 1;
                BsonValue::Boolean(b)
            }
            0x0A => BsonValue::Null,
            0x10 => {
                if pos + 4 > body_end {
                    return Err("Truncated BSON int32".to_string());
                }
                let n = read_i32_le(bytes, pos)?;
                pos += 4;
                BsonValue::Int32(n)
            }
            0x12 => {
                if pos + 8 > body_end {
                    return Err("Truncated BSON int64".to_string());
                }
                let n = read_i64_le(bytes, pos)?;
                pos += 8;
                BsonValue::Int64(n)
            }
            other => return Err(format!("Unsupported BSON element type tag: 0x{other:02x}")),
        };
        doc.insert(key, value);
    }

    *offset = end;
    Ok(doc)
}

/// Decodes a single BSON document from `bytes`.
pub fn decode_bson_document(bytes: &[u8]) -> Result<BsonDocument, String> {
    let mut offset = 0;
    let doc = decode_document_at(bytes, &mut offset, 0)?;
    if offset != bytes.len() {
        return Err(format!(
            "Trailing bytes after BSON document: consumed {offset} of {}",
            bytes.len()
        ));
    }
    Ok(doc)
}

/// Decoded MongoDB `OP_MSG` wire protocol frame.
#[derive(Debug, Clone, PartialEq)]
pub struct OpMsgFrame {
    pub request_id: i32,
    pub response_to: i32,
    pub flags: u32,
    pub body: BsonDocument,
}

/// Builds a MongoDB Wire Protocol `OP_MSG` (opcode `2013`) frame with a Kind-0 body section.
pub fn encode_op_msg(
    request_id: i32,
    response_to: i32,
    flags: u32,
    body: &BsonDocument,
) -> Result<Vec<u8>, String> {
    let doc_bytes = encode_bson_document(body)?;
    // 16-byte MsgHeader + 4-byte flagBits + 1-byte section kind (0) + BSON document
    let total_len = 16usize
        .checked_add(4 + 1 + doc_bytes.len())
        .ok_or_else(|| "OP_MSG frame length overflow".to_string())?;
    let total_len_i32 =
        i32::try_from(total_len).map_err(|_| "OP_MSG frame exceeds i32 length".to_string())?;

    let mut frame = Vec::with_capacity(total_len);
    frame.extend_from_slice(&total_len_i32.to_le_bytes());
    frame.extend_from_slice(&request_id.to_le_bytes());
    frame.extend_from_slice(&response_to.to_le_bytes());
    frame.extend_from_slice(&OP_MSG_OPCODE.to_le_bytes());
    frame.extend_from_slice(&flags.to_le_bytes());
    frame.push(0x00); // Section kind 0: Body
    frame.extend_from_slice(&doc_bytes);
    Ok(frame)
}

/// Parses a MongoDB Wire Protocol `OP_MSG` (opcode `2013`) frame and extracts its Kind-0 body document.
pub fn decode_op_msg(frame: &[u8]) -> Result<OpMsgFrame, String> {
    if frame.len() < 26 {
        return Err(format!("OP_MSG frame too short: {} bytes", frame.len()));
    }
    let message_len = read_i32_le(frame, 0)?;
    if message_len < 26 || (message_len as usize) != frame.len() {
        return Err(format!(
            "OP_MSG messageLength mismatch: header={message_len}, actual={}",
            frame.len()
        ));
    }
    let request_id = read_i32_le(frame, 4)?;
    let response_to = read_i32_le(frame, 8)?;
    let op_code = read_i32_le(frame, 12)?;
    if op_code != OP_MSG_OPCODE {
        return Err(format!(
            "Unexpected MongoDB wire opcode {op_code} (expected {OP_MSG_OPCODE})"
        ));
    }
    let flags = read_u32_le(frame, 16)?;
    let has_checksum = (flags & 0x01) != 0;
    let sections_end = if has_checksum {
        if frame.len() < 30 {
            return Err("OP_MSG frame with checksum flag is too short".to_string());
        }
        frame.len() - 4
    } else {
        frame.len()
    };

    let mut pos = 20usize;
    let mut body: Option<BsonDocument> = None;

    while pos < sections_end {
        let kind = frame[pos];
        pos += 1;
        match kind {
            0x00 => {
                let doc = decode_document_at(frame, &mut pos, 0)?;
                if pos > sections_end {
                    return Err("OP_MSG Kind-0 document overruns section bounds".to_string());
                }
                body = Some(doc);
            }
            0x01 => {
                let sec_size = read_i32_le(frame, pos)?;
                if sec_size < 4 {
                    return Err(format!("Invalid OP_MSG Kind-1 section size: {sec_size}"));
                }
                let next = pos
                    .checked_add(sec_size as usize)
                    .ok_or_else(|| "OP_MSG Kind-1 section overflow".to_string())?;
                if next > sections_end {
                    return Err("OP_MSG Kind-1 section overruns frame bounds".to_string());
                }
                pos = next;
            }
            other => return Err(format!("Unsupported OP_MSG section kind: 0x{other:02x}")),
        }
    }

    let body = body.ok_or_else(|| "OP_MSG frame missing Kind-0 body section".to_string())?;
    Ok(OpMsgFrame {
        request_id,
        response_to,
        flags,
        body,
    })
}

/// Sends a MongoDB command over TCP using `OP_MSG` (opcode `2013`) and returns the server's reply document.
pub async fn mongo_run_command(
    host: &str,
    port: u16,
    db: &str,
    mut command_doc: BsonDocument,
    timeout_ms: u64,
) -> Result<BsonDocument, String> {
    if command_doc.get("$db").is_none() {
        command_doc.insert("$db", BsonValue::String(db.to_string()));
    }

    let req_id = NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
    let request_bytes = encode_op_msg(req_id, 0, 0, &command_doc)?;
    let dur = Duration::from_millis(timeout_ms.clamp(100, 60_000));

    let mut stream = tokio::time::timeout(dur, TcpStream::connect((host, port)))
        .await
        .map_err(|_| format!("MongoDB connect timed out after {}ms", dur.as_millis()))?
        .map_err(|e| format!("MongoDB connect failed: {e}"))?;

    tokio::time::timeout(dur, async {
        stream.write_all(&request_bytes).await?;
        stream.flush().await
    })
    .await
    .map_err(|_| "MongoDB request write timed out".to_string())?
    .map_err(|e| format!("MongoDB request write failed: {e}"))?;

    let mut len_buf = [0u8; 4];
    tokio::time::timeout(dur, stream.read_exact(&mut len_buf))
        .await
        .map_err(|_| "MongoDB reply header timed out".to_string())?
        .map_err(|e| format!("MongoDB reply header read failed: {e}"))?;

    let msg_len = i32::from_le_bytes(len_buf);
    if msg_len < 26 || (msg_len as usize) > MAX_WIRE_MESSAGE_BYTES {
        return Err(format!("Invalid MongoDB reply length: {msg_len}"));
    }

    let mut reply_buf = vec![0u8; msg_len as usize];
    reply_buf[..4].copy_from_slice(&len_buf);
    tokio::time::timeout(dur, stream.read_exact(&mut reply_buf[4..]))
        .await
        .map_err(|_| "MongoDB reply body timed out".to_string())?
        .map_err(|e| format!("MongoDB reply body read failed: {e}"))?;

    let frame = decode_op_msg(&reply_buf)?;
    Ok(frame.body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn bson_roundtrip_all_supported_types() {
        let mut nested = BsonDocument::new();
        nested.insert("nested_key", BsonValue::String("olá 🚀".to_string()));
        nested.insert("flag", BsonValue::Boolean(false));

        let mut doc = BsonDocument::new();
        doc.insert("str", BsonValue::String("hello world".to_string()));
        doc.insert("i32", BsonValue::Int32(-42));
        doc.insert("i64", BsonValue::Int64(9_000_000_000_123));
        doc.insert("dbl", BsonValue::Double(std::f64::consts::PI));
        doc.insert("bool_t", BsonValue::Boolean(true));
        doc.insert("bool_f", BsonValue::Boolean(false));
        doc.insert("null_v", BsonValue::Null);
        doc.insert("doc", BsonValue::Document(nested));
        doc.insert(
            "arr",
            BsonValue::Array(vec![
                BsonValue::Int32(1),
                BsonValue::String("two".to_string()),
                BsonValue::Boolean(true),
                BsonValue::Null,
            ]),
        );

        let encoded = encode_bson_document(&doc).expect("encode bson");
        let decoded = decode_bson_document(&encoded).expect("decode bson");
        assert_eq!(decoded, doc);

        let as_json = decoded.to_json();
        assert_eq!(as_json["str"], "hello world");
        assert_eq!(as_json["i32"], -42);
        assert_eq!(as_json["i64"], 9_000_000_000_123i64);
        assert_eq!(as_json["bool_t"], true);
        assert_eq!(as_json["null_v"], serde_json::Value::Null);
        assert_eq!(as_json["doc"]["nested_key"], "olá 🚀");
        assert_eq!(as_json["arr"][1], "two");
    }

    #[test]
    fn op_msg_wire_framing_roundtrip_and_header_bytes() {
        let mut cmd = BsonDocument::new();
        cmd.insert("ping", BsonValue::Int32(1));
        cmd.insert("$db", BsonValue::String("admin".to_string()));

        let raw = encode_op_msg(77, 0, 0, &cmd).expect("encode op_msg");
        // Verify MsgHeader layout (little-endian)
        let msg_len = i32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
        let req_id = i32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
        let resp_to = i32::from_le_bytes([raw[8], raw[9], raw[10], raw[11]]);
        let opcode = i32::from_le_bytes([raw[12], raw[13], raw[14], raw[15]]);
        let flags = u32::from_le_bytes([raw[16], raw[17], raw[18], raw[19]]);

        assert_eq!(msg_len as usize, raw.len());
        assert_eq!(req_id, 77);
        assert_eq!(resp_to, 0);
        assert_eq!(opcode, OP_MSG_OPCODE);
        assert_eq!(flags, 0);
        assert_eq!(raw[20], 0x00);

        let parsed = decode_op_msg(&raw).expect("decode op_msg");
        assert_eq!(parsed.request_id, 77);
        assert_eq!(parsed.response_to, 0);
        assert_eq!(parsed.flags, 0);
        assert_eq!(parsed.body, cmd);
    }

    #[test]
    fn decode_op_msg_rejects_wrong_opcode_and_truncated_frame() {
        let mut cmd = BsonDocument::new();
        cmd.insert("ping", BsonValue::Int32(1));
        let mut raw = encode_op_msg(1, 0, 0, &cmd).expect("encode");

        // Corrupt opcode to 2004 (OP_QUERY)
        raw[12..16].copy_from_slice(&2004i32.to_le_bytes());
        assert!(decode_op_msg(&raw).is_err());

        // Truncated frame
        assert!(decode_op_msg(&raw[..10]).is_err());
    }

    #[test]
    fn mongo_run_command_roundtrip_over_loopback_tcp() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("build tokio runtime");

        rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind mock mongo");
            let addr = listener.local_addr().expect("local addr");

            let server = tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.expect("accept");
                let mut len_buf = [0u8; 4];
                sock.read_exact(&mut len_buf).await.expect("read len");
                let total_len = i32::from_le_bytes(len_buf) as usize;
                let mut req_buf = vec![0u8; total_len];
                req_buf[..4].copy_from_slice(&len_buf);
                sock.read_exact(&mut req_buf[4..]).await.expect("read body");

                let req = decode_op_msg(&req_buf).expect("decode req");
                assert_eq!(req.body.get("ping"), Some(&BsonValue::Int32(1)));
                assert_eq!(
                    req.body.get("$db"),
                    Some(&BsonValue::String("admin".to_string()))
                );

                let mut reply = BsonDocument::new();
                reply.insert("ok", BsonValue::Double(1.0));
                let reply_bytes =
                    encode_op_msg(999, req.request_id, 0, &reply).expect("encode reply");
                sock.write_all(&reply_bytes).await.expect("write reply");
                sock.flush().await.expect("flush reply");
            });

            let mut ping = BsonDocument::new();
            ping.insert("ping", BsonValue::Int32(1));

            let resp = mongo_run_command("127.0.0.1", addr.port(), "admin", ping, 2_000)
                .await
                .expect("mongo_run_command");
            assert_eq!(resp.get("ok"), Some(&BsonValue::Double(1.0)));

            server.await.expect("server join");
        });
    }
}
