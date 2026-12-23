//! JSON-RPC 2.0 / MCP stream framing supporting both `Content-Length: N\r\n\r\n<json>`
//! (LSP/stdio style) and newline-delimited JSON (NDJSON) transports.

use oxed_protocol::{McpFrameEntry, McpParseFramesResult};
use serde_json::Value;

const MAX_MCP_FRAME_BYTES: usize = 8 * 1024 * 1024;

/// Encodes a JSON-RPC payload with an LSP/MCP `Content-Length` header.
pub fn encode_content_length_frame(payload: &Value) -> String {
    let body = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
    format!("Content-Length: {}\r\n\r\n{}", body.len(), body)
}

/// Parses one or more JSON-RPC 2.0 frames from a buffered byte/text chunk,
/// returning decoded frames plus the byte offset of any trailing incomplete frame.
pub fn parse_mcp_frames(buffer: &str) -> McpParseFramesResult {
    let mut frames = Vec::new();
    let mut errors = Vec::new();
    let bytes = buffer.as_bytes();
    let mut pos = 0usize;

    while pos < bytes.len() {
        // Skip leading whitespace / blank lines between frames
        while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t' | b'\r' | b'\n') {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }

        let rest = &buffer[pos..];
        if rest.starts_with("Content-Length:") || rest.starts_with("content-length:") {
            let Some(header_end) = rest.find("\r\n\r\n").map(|i| (i, 4)).or_else(|| rest.find("\n\n").map(|i| (i, 2))) else {
                // Incomplete header — leave remaining bytes for next chunk
                break;
            };
            let header_str = &rest[..header_end.0];
            let content_len = header_str
                .lines()
                .find_map(|line| {
                    let (k, v) = line.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                });

            let Some(len) = content_len else {
                errors.push("invalid Content-Length header".to_string());
                pos += header_end.0 + header_end.1;
                continue;
            };
            if len > MAX_MCP_FRAME_BYTES {
                errors.push(format!("frame exceeds max size ({len} > {MAX_MCP_FRAME_BYTES})"));
                pos = bytes.len();
                break;
            }
            let body_start = pos + header_end.0 + header_end.1;
            if body_start + len > bytes.len() {
                // Incomplete body — wait for more bytes
                break;
            }
            let body = &buffer[body_start..body_start + len];
            push_json_frame(body, &mut frames, &mut errors);
            pos = body_start + len;
        } else {
            // NDJSON mode: one JSON object per line
            let Some(nl) = rest.find('\n') else {
                // Might be complete single JSON object without trailing newline
                if serde_json::from_str::<Value>(rest.trim()).is_ok() {
                    push_json_frame(rest.trim(), &mut frames, &mut errors);
                    pos = bytes.len();
                }
                break;
            };
            let line = rest[..nl].trim();
            if !line.is_empty() {
                push_json_frame(line, &mut frames, &mut errors);
            }
            pos += nl + 1;
        }
    }

    McpParseFramesResult {
        frames,
        remaining_offset: pos,
        errors,
    }
}

fn push_json_frame(raw: &str, frames: &mut Vec<McpFrameEntry>, errors: &mut Vec<String>) {
    match serde_json::from_str::<Value>(raw) {
        Ok(val) => {
            let method = val
                .get("method")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let id = val.get("id").cloned();
            let is_response = val.get("result").is_some() || val.get("error").is_some();
            let is_notification = method.is_some() && id.is_none();
            frames.push(McpFrameEntry {
                id,
                method,
                is_response,
                is_notification,
                payload: val,
            });
        }
        Err(err) => {
            errors.push(format!("malformed JSON-RPC frame: {err}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_content_length_and_partial_tail() {
        let f1 = encode_content_length_frame(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
        let partial = "Content-Length: 99\r\n\r\n{\"jsonrpc\":\"2.0\"";
        let combined = format!("{f1}{partial}");

        let res = parse_mcp_frames(&combined);
        assert!(res.errors.is_empty());
        assert_eq!(res.frames.len(), 1);
        assert_eq!(res.frames[0].method.as_deref(), Some("tools/list"));
        assert_eq!(res.remaining_offset, f1.len());
    }

    #[test]
    fn parses_ndjson_batch_with_notifications_and_responses() {
        let stream = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"ok\":true}}\n";
        let res = parse_mcp_frames(stream);
        assert!(res.errors.is_empty());
        assert_eq!(res.frames.len(), 2);
        assert!(res.frames[0].is_notification);
        assert!(res.frames[1].is_response);
    }
}
