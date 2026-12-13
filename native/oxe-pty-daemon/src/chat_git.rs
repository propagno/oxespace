use oxed_git::checkpoint::CountBudget;
use serde_json::{json, Value};

pub fn run(input: Value) -> Result<Value, String> {
    let files = input["files"].as_array().ok_or("expected files")?;
    if files.len() > 64 {
        return Err("too many checkpoint files".into());
    }
    let mut budget = CountBudget::default();
    let mut bytes = 0usize;
    let mut results = Vec::with_capacity(files.len());
    for file in files {
        let before = file["before"].as_str().ok_or("expected pre-image")?;
        let after = file["after"].as_str().ok_or("expected post-image")?;
        bytes += before.len() + after.len();
        if bytes > 2 * 1024 * 1024 {
            return Err("checkpoint byte limit exceeded".into());
        }
        let counts = budget.count(before, after)?;
        results.push(match counts {
            Some((additions, deletions)) => {
                json!({ "additions": additions, "deletions": deletions })
            }
            None => Value::Null,
        });
    }
    Ok(Value::Array(results))
}
