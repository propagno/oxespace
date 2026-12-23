//! High-throughput SSE / NDJSON stream batch parser for parallel agent outputs.

use oxed_protocol::ParsedSseBatchResult;

/// Parses a raw chunk of SSE (`data: {...}\n\n`) or NDJSON lines, extracting text deltas and event types
/// in a single native pass to reduce V8 GC pressure during heavy multi-agent streaming.
pub fn parse_sse_batch(chunk: &str) -> ParsedSseBatchResult {
    let mut events = Vec::new();
    let mut text_delta = String::new();
    let mut done = false;

    for raw_line in chunk.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(':') {
            continue;
        }
        let payload = if let Some(rest) = line.strip_prefix("data:") {
            rest.trim()
        } else if line.starts_with('{') {
            line
        } else {
            continue;
        };

        if payload == "[DONE]" {
            done = true;
            continue;
        }

        if let Ok(val) = serde_json::from_str::<serde_json::Value>(payload) {
            let kind = val
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("message")
                .to_string();
            // Anthropic / Claude delta: { delta: { text: "..." } }
            if let Some(t) = val
                .get("delta")
                .and_then(|d| d.get("text"))
                .and_then(|v| v.as_str())
            {
                text_delta.push_str(t);
            } else if let Some(t) = val
                .get("choices")
                .and_then(|c| c.as_array())
                .and_then(|a| a.first())
                .and_then(|c| c.get("delta"))
                .and_then(|d| d.get("content"))
                .and_then(|v| v.as_str())
            {
                // OpenAI / Codex chat delta
                text_delta.push_str(t);
            }
            events.push(kind);
        }
    }

    ParsedSseBatchResult {
        event_count: events.len(),
        event_types: events,
        text_delta,
        done,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_and_openai_sse_deltas() {
        let chunk = "data: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"Hello \"}}\n\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"Rust!\"}}\n\ndata: [DONE]\n";
        let res = parse_sse_batch(chunk);
        assert_eq!(res.event_count, 2);
        assert_eq!(res.text_delta, "Hello Rust!");
        assert!(res.done);
    }
}
