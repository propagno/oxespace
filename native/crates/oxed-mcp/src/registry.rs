//! Deterministic MCP tool descriptor registry & JSON-Schema argument validator (`oxed-mcp`).

use oxed_protocol::McpToolValidationResult;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone)]
pub struct McpToolDescriptor {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Default)]
pub struct McpToolRegistry {
    tools: HashMap<String, McpToolDescriptor>,
}

impl McpToolRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&mut self, desc: McpToolDescriptor) {
        self.tools.insert(desc.name.clone(), desc);
    }

    pub fn get(&self, name: &str) -> Option<&McpToolDescriptor> {
        self.tools.get(name)
    }

    pub fn list_names(&self) -> Vec<String> {
        let mut names: Vec<_> = self.tools.keys().cloned().collect();
        names.sort();
        names
    }
}

/// Validates a tool call's `arguments` object against an MCP JSON Schema (`type`, `required`,
/// `properties`, `enum`, `additionalProperties: false`).
pub fn validate_mcp_tool_call(
    tool_name: &str,
    schema: &Value,
    arguments: &Value,
) -> McpToolValidationResult {
    let mut errors = Vec::new();

    if tool_name.trim().is_empty() {
        errors.push("tool name must not be empty".to_string());
    }

    let Some(args_obj) = arguments.as_object() else {
        return McpToolValidationResult {
            valid: false,
            errors: vec!["arguments must be a JSON object".to_string()],
        };
    };

    // 1. Check required fields
    if let Some(required) = schema.get("required").and_then(|v| v.as_array()) {
        for req in required {
            if let Some(key) = req.as_str() {
                if !args_obj.contains_key(key) || args_obj.get(key) == Some(&Value::Null) {
                    errors.push(format!("missing required argument '{key}'"));
                }
            }
        }
    }

    // 2. Check property types and enum constraints
    let props = schema.get("properties").and_then(|v| v.as_object());
    let allowed_keys: HashSet<&str> = props
        .map(|p| p.keys().map(|k| k.as_str()).collect())
        .unwrap_or_default();
    let forbid_additional = schema
        .get("additionalProperties")
        .and_then(|v| v.as_bool())
        == Some(false);

    for (key, val) in args_obj {
        if forbid_additional && !allowed_keys.contains(key.as_str()) {
            errors.push(format!("unknown argument '{key}'"));
            continue;
        }
        let Some(prop_schema) = props.and_then(|p| p.get(key)) else {
            continue;
        };
        if let Some(expected_type) = prop_schema.get("type").and_then(|v| v.as_str()) {
            if !matches_json_type(val, expected_type) {
                errors.push(format!(
                    "argument '{key}' expected type '{expected_type}', got {}",
                    json_type_name(val)
                ));
            }
        }
        if let Some(enum_vals) = prop_schema.get("enum").and_then(|v| v.as_array()) {
            if !enum_vals.iter().any(|allowed| allowed == val) {
                errors.push(format!("argument '{key}' is not in allowed enum values"));
            }
        }
    }

    McpToolValidationResult {
        valid: errors.is_empty(),
        errors,
    }
}

fn matches_json_type(val: &Value, expected: &str) -> bool {
    match expected {
        "string" => val.is_string(),
        "number" => val.is_number(),
        "integer" => val.as_i64().is_some() || val.as_u64().is_some(),
        "boolean" => val.is_boolean(),
        "array" => val.is_array(),
        "object" => val.is_object(),
        "null" => val.is_null(),
        _ => true,
    }
}

fn json_type_name(val: &Value) -> &'static str {
    match val {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_required_types_enums_and_additional_properties() {
        let schema = json!({
            "type": "object",
            "required": ["query"],
            "additionalProperties": false,
            "properties": {
                "query": { "type": "string" },
                "limit": { "type": "integer" },
                "mode": { "type": "string", "enum": ["fast", "deep"] }
            }
        });

        let ok = validate_mcp_tool_call(
            "oxespace_search",
            &schema,
            &json!({ "query": "hello", "limit": 10, "mode": "fast" }),
        );
        assert!(ok.valid);

        let bad = validate_mcp_tool_call(
            "oxespace_search",
            &schema,
            &json!({ "limit": "ten", "mode": "turbo", "extra": true }),
        );
        assert!(!bad.valid);
        assert_eq!(bad.errors.len(), 4);
    }
}
