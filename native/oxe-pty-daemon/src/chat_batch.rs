use serde::Deserialize;
use serde_json::{json, Value};

pub fn run(mut request: Value) -> Result<Value, String> {
    let input = request.get_mut("input").ok_or("missing chat input")?.take();
    match request["operation"].as_str() {
        Some("events") => merge(input),
        Some("text") => clip(input),
        Some("history") => crate::chat_history::run(input),
        Some("git") => crate::chat_git::run(input),
        _ => Err("unknown chat operation".into()),
    }
}

#[derive(Deserialize)]
struct Chunk {
    id: String,
    at: u32,
    text: String,
}

// Offsets are JS string lengths. Only merge adjacent messages from the same stream.
fn merge(input: Value) -> Result<Value, String> {
    let Value::Array(rows) = input else {
        return Err("expected chunks".into());
    };
    if rows.len() > 4096 {
        return Err("chunk limit".into());
    }
    let mut result = Vec::new();
    let mut pending: Option<Chunk> = None;
    let mut end = 0;
    // Consume each owned object as it arrives. A contiguous burst only needs
    // one accumulated chunk, not another full vector of decoded fragments.
    for row in rows {
        let chunk: Chunk = serde_json::from_value(row).map_err(|_| "invalid chunk")?;
        let next = chunk
            .at
            .checked_add(chunk.text.encode_utf16().count() as u32)
            .ok_or("invalid offset")?;
        if let Some(last) = pending
            .as_mut()
            .filter(|c| c.id == chunk.id && end == chunk.at)
        {
            last.text.push_str(&chunk.text);
        } else if let Some(last) = pending.replace(chunk) {
            result.push(last.into_value());
        }
        end = next;
    }
    if let Some(last) = pending {
        result.push(last.into_value());
    }
    Ok(Value::Array(result))
}

impl Chunk {
    // Move the owned strings into the response instead of serializing copies.
    fn into_value(self) -> Value {
        Value::Object(
            [
                ("id".into(), Value::String(self.id)),
                ("at".into(), Value::from(self.at)),
                ("text".into(), Value::String(self.text)),
            ]
            .into_iter()
            .collect(),
        )
    }
}

fn clip(mut input: Value) -> Result<Value, String> {
    let Some(Value::String(text)) = input.get_mut("text").map(Value::take) else {
        return Err("expected text".into());
    };
    let limit = input["maxBytes"].as_u64().ok_or("invalid limit")? as usize;
    let tail = input["tail"].as_bool().ok_or("expected direction")?;
    let truncated = text.len() > limit;
    let part = if !truncated {
        text
    } else {
        let (start, end) = if tail {
            let mut start = text.len() - limit;
            while !text.is_char_boundary(start) {
                start += 1;
            }
            let kept = text[start..].trim_start_matches('\u{fffd}').len();
            (text.len() - kept, text.len())
        } else {
            let mut end = limit;
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            (0, text[..end].trim_end_matches('\u{fffd}').len())
        };
        // Bound capacity in the response queue. Small excerpts release the original buffer.
        if text.capacity() > (end - start).saturating_mul(2) {
            text[start..end].to_owned()
        } else {
            let mut owned = text;
            owned.truncate(end);
            owned.replace_range(..start, "");
            owned
        }
    };
    let mut result = json!({"bytes":part.len(),"truncated":truncated});
    result["text"] = Value::String(part);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offsets_interleaving_and_gaps() {
        let chunks = json!([
            {"id":"a","at":0,"text":"🚀"}, {"id":"a","at":2,"text":"x"},
            {"id":"b","at":0,"text":"y"}, {"id":"a","at":3,"text":"z"},
            {"id":"a","at":6,"text":"!"}
        ]);
        let result = merge(chunks).unwrap();
        assert_eq!(result.as_array().unwrap().len(), 4);
        assert_eq!(result[0]["text"], "🚀x");
        assert!(merge(json!([{"id":"a","at":-1,"text":""}])).is_err());
    }

    #[test]
    fn maximal_burst_preserves_utf16_offsets_and_rejects_invalid_tails() {
        let mut rows: Vec<_> = (0..4096)
            .map(|i| json!({"id":"a","at":i * 3,"text":"é🚀"}))
            .collect();
        let merged = merge(Value::Array(rows.clone())).unwrap();
        assert_eq!(merged, json!([{"id":"a","at":0,"text":"é🚀".repeat(4096)}]));
        rows.push(Value::Null);
        assert_eq!(merge(Value::Array(rows)).unwrap_err(), "chunk limit");
        for invalid in [json!({"id":"a","at":u32::MAX,"text":"x"}), Value::Null] {
            assert!(merge(json!([{"id":"a","at":0,"text":"ok"}, invalid])).is_err());
        }
    }

    #[test]
    fn fitting_text_keeps_its_allocation() {
        let input = json!({"text":"a".repeat(131072),"maxBytes":131072,"tail":true});
        let ptr = input["text"].as_str().unwrap().as_ptr();
        let result = clip(input).unwrap();
        assert_eq!(result["text"].as_str().unwrap().as_ptr(), ptr);
        assert_eq!(result["bytes"], 131072);
        assert_eq!(result["truncated"], false);
    }

    #[test]
    fn clip_reuses_near_limit_buffers_but_releases_large_backing_storage() {
        for tail in [true, false] {
            let input = json!({"text":"文".repeat(3000),"maxBytes":8192,"tail":tail});
            let ptr = input["text"].as_str().unwrap().as_ptr();
            let result = clip(input).unwrap();
            assert_eq!(result["text"].as_str().unwrap().as_ptr(), ptr);
            assert_eq!(result["bytes"], 8190);
            let small = clip(json!({"text":"x".repeat(131072),"maxBytes":16,"tail":tail})).unwrap();
            let Value::String(text) = &small["text"] else {
                panic!("expected text");
            };
            assert!(text.capacity() <= 32);
        }
    }

    #[test]
    fn clip_preserves_codepoints_at_both_ends() {
        for tail in [true, false] {
            for size in 0..10 {
                let result = clip(json!({"text":"é🚀é","maxBytes":size,"tail":tail})).unwrap();
                assert_eq!(result["bytes"], [0, 0, 2, 2, 2, 2, 6, 6, 8, 8][size]);
            }
        }
    }
}
