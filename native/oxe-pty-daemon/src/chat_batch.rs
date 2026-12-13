use serde::{Deserialize, Serialize};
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

#[derive(Deserialize, Serialize)]
struct Chunk {
    id: String,
    at: u32,
    text: String,
}

// Offsets are JS string lengths. Only merge adjacent messages from the same stream.
fn merge(input: Value) -> Result<Value, String> {
    let rows = input.as_array().ok_or("expected chunks")?;
    if rows.len() > 4096 {
        return Err("chunk limit".into());
    }
    let mut result = Vec::<Chunk>::new();
    let mut end = 0;
    let chunks: Vec<Chunk> = serde_json::from_value(input).map_err(|_| "invalid chunk")?;
    for chunk in chunks {
        let next = chunk
            .at
            .checked_add(chunk.text.encode_utf16().count() as u32)
            .ok_or("invalid offset")?;
        if let Some(last) = result
            .last_mut()
            .filter(|c| c.id == chunk.id && end == chunk.at)
        {
            last.text.push_str(&chunk.text);
        } else {
            result.push(chunk);
        }
        end = next;
    }
    serde_json::to_value(result).map_err(|_| "invalid batch".into())
}

fn clip(input: Value) -> Result<Value, String> {
    let text = input["text"].as_str().ok_or("expected text")?;
    let limit = input["maxBytes"].as_u64().ok_or("invalid limit")? as usize;
    let tail = input["tail"].as_bool().ok_or("expected direction")?;
    let truncated = text.len() > limit;
    let part = if !truncated {
        text
    } else if tail {
        let mut start = text.len() - limit;
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text[start..].trim_start_matches('\u{fffd}')
    } else {
        let mut end = limit;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text[..end].trim_end_matches('\u{fffd}')
    };
    Ok(json!({"text":part,"bytes":part.len(),"truncated":truncated}))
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
    fn clip_preserves_codepoints_at_both_ends() {
        for tail in [true, false] {
            for size in 0..10 {
                let result = clip(json!({"text":"é🚀é","maxBytes":size,"tail":tail})).unwrap();
                assert_eq!(result["bytes"], [0, 0, 2, 2, 2, 2, 6, 6, 8, 8][size]);
            }
        }
    }
}
