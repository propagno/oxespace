//! Wave 4 daemon RPC dispatch helpers bridging Wave I4/I5 native engines
//! (`oxed-search`, `oxed-security`, `oxed-query`, `oxed-git`, `oxed-runtime`,
//! `oxed-workflow`, and `oxed-protocol`) onto the local NDJSON daemon protocol.

use oxed_git::hunk_selector::{invert_unified_patch, parse_unified_patch};
use oxed_protocol::rle_lz::{compress_block_with_stats, decompress_block};
use oxed_query::result_profiler::profile_result_set;
use oxed_runtime::env_resolver::{resolve_shell_env, EnvMergeOptions, EnvPlatform};
use oxed_search::dep_graph::build_import_graph;
use oxed_search::diagnostics_parser::{parse_diagnostics, DiagnosticTool};
use oxed_security::sandbox_policy::{
    evaluate_env_access, evaluate_fs_access, evaluate_net_access, FsAccessKind, SandboxProfile,
};
use oxed_workflow::retry_budget::{classify_error, ErrorSignal};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// Dispatches Wave 4 JSON RPC requests by `req_type`.
///
/// Returns `Some(json!({ "ok": true, ... }))` or `Some(json!({ "ok": false, "error": ... }))`
/// when `req_type` is a recognized Wave 4 RPC, or `None` otherwise.
pub fn try_dispatch_wave4(req_type: &str, req: &Value) -> Option<Value> {
    match req_type {
        "parseDiagnostics" => Some(handle_parse_diagnostics(req)),
        "buildImportGraph" => Some(handle_build_import_graph(req)),
        "evaluateSandboxAccess" => Some(handle_evaluate_sandbox_access(req)),
        "profileResultSet" => Some(handle_profile_result_set(req)),
        "invertUnifiedPatch" => Some(handle_invert_unified_patch(req)),
        "resolveShellEnv" => Some(handle_resolve_shell_env(req)),
        "classifyRetryError" => Some(handle_classify_retry_error(req)),
        "compressBlock" => Some(handle_compress_block(req)),
        "decompressBlock" => Some(handle_decompress_block(req)),
        _ => None,
    }
}

fn err_json(msg: impl Into<String>) -> Value {
    json!({
        "ok": false,
        "error": msg.into(),
    })
}

fn required_str<'a>(req: &'a Value, field: &str) -> Result<&'a str, Value> {
    req.get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| err_json(format!("Missing required string field: {field}")))
}

fn optional_str<'a>(req: &'a Value, field: &str) -> Result<Option<&'a str>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => Err(err_json(format!("Field '{field}' must be a string"))),
    }
}

fn optional_u16(req: &Value, field: &str) -> Result<Option<u16>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v.as_u64().ok_or_else(|| {
                err_json(format!("Field '{field}' must be a non-negative integer"))
            })?;
            u16::try_from(n)
                .map(Some)
                .map_err(|_| err_json(format!("Field '{field}' must be between 0 and 65535")))
        }
    }
}

fn optional_usize(req: &Value, field: &str) -> Result<Option<usize>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v.as_u64().ok_or_else(|| {
                err_json(format!("Field '{field}' must be a non-negative integer"))
            })?;
            usize::try_from(n)
                .map(Some)
                .map_err(|_| err_json(format!("Field '{field}' is out of range")))
        }
    }
}

fn optional_bool(req: &Value, field: &str) -> Result<Option<bool>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(err_json(format!("Field '{field}' must be a boolean"))),
    }
}

fn required_string_map(req: &Value, field: &str) -> Result<BTreeMap<String, String>, Value> {
    let obj = req
        .get(field)
        .and_then(Value::as_object)
        .ok_or_else(|| err_json(format!("Missing required object field: {field}")))?;
    let mut map = BTreeMap::new();
    for (k, v) in obj {
        let s = v.as_str().ok_or_else(|| {
            err_json(format!(
                "Field '{field}.{k}' must be a string value"
            ))
        })?;
        map.insert(k.clone(), s.to_string());
    }
    Ok(map)
}

fn handle_parse_diagnostics(req: &Value) -> Value {
    let output = match required_str(req, "output") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let tool_str = match optional_str(req, "tool") {
        Ok(t) => t,
        Err(e) => return e,
    };

    let tool_hint = match tool_str {
        None => None,
        Some(name) => match name.to_ascii_lowercase().as_str() {
            "tsc" | "typescript" => Some(DiagnosticTool::Tsc),
            "rustc" => Some(DiagnosticTool::Rustc),
            "cargo" => Some(DiagnosticTool::Cargo),
            "eslint" => Some(DiagnosticTool::Eslint),
            "vitest" => Some(DiagnosticTool::Vitest),
            "kotlinc" | "kotlin" => Some(DiagnosticTool::Kotlinc),
            "gradle" => Some(DiagnosticTool::Gradle),
            "unknown" | "auto" => Some(DiagnosticTool::Unknown),
            _ => {
                return err_json(format!(
                    "Unsupported diagnostic tool '{name}' (expected tsc, rustc, cargo, eslint, vitest, kotlinc, gradle, or unknown)"
                ));
            }
        },
    };

    let report = parse_diagnostics(output, tool_hint);
    json!({
        "ok": true,
        "report": report,
    })
}

fn handle_build_import_graph(req: &Value) -> Value {
    let raw_files = match req.get("files").and_then(Value::as_array) {
        Some(arr) => arr,
        None => return err_json("Missing required array field: files"),
    };

    let mut pairs: Vec<(String, String)> = Vec::with_capacity(raw_files.len());
    for (idx, item) in raw_files.iter().enumerate() {
        let Some(obj) = item.as_object() else {
            return err_json(format!("files[{idx}] must be an object"));
        };
        let Some(path) = obj.get("path").and_then(Value::as_str) else {
            return err_json(format!("files[{idx}].path must be a string"));
        };
        let Some(content) = obj.get("content").and_then(Value::as_str) else {
            return err_json(format!("files[{idx}].content must be a string"));
        };
        pairs.push((path.to_string(), content.to_string()));
    }

    let graph = build_import_graph(&pairs);
    json!({
        "ok": true,
        "graph": graph,
    })
}

fn handle_evaluate_sandbox_access(req: &Value) -> Value {
    let kind = match required_str(req, "kind") {
        Ok(k) => k,
        Err(e) => return e,
    };
    let workspace_root = match required_str(req, "workspaceRoot") {
        Ok(r) => r,
        Err(e) => return e,
    };
    if workspace_root.trim().is_empty() {
        return err_json("Field 'workspaceRoot' must not be empty");
    }
    let target = match required_str(req, "target") {
        Ok(t) => t,
        Err(e) => return e,
    };

    let profile = SandboxProfile::strict_workspace(workspace_root);

    let decision = match kind.to_ascii_lowercase().as_str() {
        "fs" => {
            let fs_kind_str = match optional_str(req, "fsKind") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let fs_kind = match fs_kind_str {
                None => FsAccessKind::Read,
                Some(s) => match s.to_ascii_lowercase().as_str() {
                    "read" => FsAccessKind::Read,
                    "write" => FsAccessKind::Write,
                    "exec" => FsAccessKind::Exec,
                    _ => {
                        return err_json(format!(
                            "Invalid fsKind '{s}' (expected read, write, or exec)"
                        ));
                    }
                },
            };
            evaluate_fs_access(&profile, fs_kind, target)
        }
        "net" => {
            let port = match optional_u16(req, "port") {
                Ok(p) => p.unwrap_or(443),
                Err(e) => return e,
            };
            evaluate_net_access(&profile, target, port)
        }
        "env" => evaluate_env_access(&profile, target),
        _ => {
            return err_json(format!(
                "Invalid sandbox access kind '{kind}' (expected fs, net, or env)"
            ));
        }
    };

    json!({
        "ok": true,
        "allowed": decision.allowed,
        "reason": decision.reason,
    })
}

fn handle_profile_result_set(req: &Value) -> Value {
    let raw_columns = match req.get("columns").and_then(Value::as_array) {
        Some(arr) => arr,
        None => return err_json("Missing required array field: columns"),
    };
    let mut columns = Vec::with_capacity(raw_columns.len());
    for (idx, item) in raw_columns.iter().enumerate() {
        let Some(name) = item.as_str() else {
            return err_json(format!("columns[{idx}] must be a string"));
        };
        columns.push(name.to_string());
    }

    let raw_rows = match req.get("rows").and_then(Value::as_array) {
        Some(arr) => arr,
        None => return err_json("Missing required array field: rows"),
    };
    let mut rows = Vec::with_capacity(raw_rows.len());
    for (idx, row) in raw_rows.iter().enumerate() {
        let Some(cells) = row.as_array() else {
            return err_json(format!("rows[{idx}] must be an array"));
        };
        rows.push(cells.clone());
    }

    let profile = profile_result_set(&columns, &rows);
    json!({
        "ok": true,
        "profile": profile.to_json(),
    })
}

fn handle_invert_unified_patch(req: &Value) -> Value {
    let patch = match required_str(req, "patch") {
        Ok(p) => p,
        Err(e) => return e,
    };

    match parse_unified_patch(patch) {
        Ok(parsed) => {
            let inverted = invert_unified_patch(&parsed);
            json!({
                "ok": true,
                "inverted": inverted.render(),
            })
        }
        Err(err) => err_json(err),
    }
}

fn handle_resolve_shell_env(req: &Value) -> Value {
    let base = match required_string_map(req, "base") {
        Ok(m) => m,
        Err(e) => return e,
    };
    let overrides = match required_string_map(req, "overrides") {
        Ok(m) => m,
        Err(e) => return e,
    };
    let platform_str = match optional_str(req, "platform") {
        Ok(p) => p,
        Err(e) => return e,
    };
    let strip_sensitive = match optional_bool(req, "stripSensitive") {
        Ok(b) => b,
        Err(e) => return e,
    };

    let platform = match platform_str {
        None => EnvPlatform::current(),
        Some(p) => match p.to_ascii_lowercase().as_str() {
            "windows" => EnvPlatform::Windows,
            "posix" => EnvPlatform::Posix,
            _ => {
                return err_json(format!(
                    "Invalid platform '{p}' (expected windows or posix)"
                ));
            }
        },
    };

    let options = EnvMergeOptions {
        platform,
        strip_sensitive: strip_sensitive.unwrap_or(false),
        ..EnvMergeOptions::default()
    };

    let resolved = resolve_shell_env(&base, &overrides, &options);
    json!({
        "ok": true,
        "env": resolved.vars,
        "strippedKeys": resolved.stripped_keys,
    })
}

fn handle_classify_retry_error(req: &Value) -> Value {
    let status_code = match optional_u16(req, "statusCode") {
        Ok(v) => v,
        Err(e) => return e,
    };
    let code = match optional_str(req, "code") {
        Ok(v) => v,
        Err(e) => return e,
    };
    let message = match required_str(req, "message") {
        Ok(m) => m,
        Err(e) => return e,
    };

    let signal = ErrorSignal {
        status_code,
        error_code: code.map(str::to_string),
        message: message.to_string(),
        retry_after_ms: None,
    };
    let error_class = classify_error(
        signal.status_code,
        signal.error_code.as_deref(),
        &signal.message,
    );

    json!({
        "ok": true,
        "errorClass": error_class.as_key(),
    })
}

const DEFAULT_MAX_DECOMPRESS_BYTES: usize = 4 * 1024 * 1024;
const MAX_DECOMPRESS_BYTES_CAP: usize = 16 * 1024 * 1024;

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn decode_hex_nibble(b: u8) -> Result<u8, String> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err(format!("Invalid hex character: 0x{b:02x}")),
    }
}

fn decode_hex(hex: &str) -> Result<Vec<u8>, String> {
    let bytes = hex.as_bytes();
    if bytes.len() % 2 != 0 {
        return Err("Invalid hex string: odd length".to_string());
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let hi = decode_hex_nibble(pair[0])?;
        let lo = decode_hex_nibble(pair[1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn handle_compress_block(req: &Value) -> Value {
    let text = match required_str(req, "text") {
        Ok(s) => s,
        Err(e) => return e,
    };

    match compress_block_with_stats(text.as_bytes()) {
        Ok((compressed, stats)) => json!({
            "ok": true,
            "compressedHex": encode_hex(&compressed),
            "originalBytes": stats.input_bytes,
            "compressedBytes": stats.output_bytes,
            "savingsPercent": stats.savings_percent(),
        }),
        Err(err) => err_json(format!("Failed to compress block: {err}")),
    }
}

fn handle_decompress_block(req: &Value) -> Value {
    let compressed_hex = match required_str(req, "compressedHex") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let max_output = match optional_usize(req, "maxOutputBytes") {
        Ok(Some(v)) => v.min(MAX_DECOMPRESS_BYTES_CAP),
        Ok(None) => DEFAULT_MAX_DECOMPRESS_BYTES,
        Err(e) => return e,
    };

    let bytes = match decode_hex(compressed_hex) {
        Ok(b) => b,
        Err(msg) => return err_json(msg),
    };
    let raw = match decompress_block(&bytes, max_output) {
        Ok(v) => v,
        Err(err) => return err_json(format!("Failed to decompress block: {err}")),
    };
    let text = match String::from_utf8(raw) {
        Ok(s) => s,
        Err(err) => return err_json(format!("Decompressed payload is not valid UTF-8: {err}")),
    };

    json!({
        "ok": true,
        "text": text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_rpc_returns_none() {
        assert!(try_dispatch_wave4("nonExistentWave4Rpc", &json!({})).is_none());
    }

    #[test]
    fn parse_diagnostics_tsc_and_auto_detect() {
        let req = json!({
            "output": "src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
            "tool": "tsc"
        });
        let res = try_dispatch_wave4("parseDiagnostics", &req).expect("handled");
        assert_eq!(res["ok"], json!(true));
        assert_eq!(res["report"]["errorCount"], json!(1));
        assert_eq!(res["report"]["diagnostics"][0]["file"], json!("src/app.ts"));
        assert_eq!(res["report"]["diagnostics"][0]["code"], json!("TS2322"));

        let auto_req = json!({
            "output": "error[E0382]: borrow of moved value\n --> src/main.rs:10:5"
        });
        let auto_res = try_dispatch_wave4("parseDiagnostics", &auto_req).expect("handled");
        assert_eq!(auto_res["ok"], json!(true));
        assert_eq!(auto_res["report"]["errorCount"], json!(1));
    }

    #[test]
    fn parse_diagnostics_rejects_invalid_inputs() {
        let missing = try_dispatch_wave4("parseDiagnostics", &json!({})).expect("handled");
        assert_eq!(missing["ok"], json!(false));

        let bad_tool = try_dispatch_wave4(
            "parseDiagnostics",
            &json!({ "output": "ok", "tool": "unknown_compiler" }),
        )
        .expect("handled");
        assert_eq!(bad_tool["ok"], json!(false));

        let non_str_tool = try_dispatch_wave4(
            "parseDiagnostics",
            &json!({ "output": "ok", "tool": 42 }),
        )
        .expect("handled");
        assert_eq!(non_str_tool["ok"], json!(false));
    }

    #[test]
    fn build_import_graph_extracts_internal_and_external_edges() {
        let req = json!({
            "files": [
                {
                    "path": "src/index.ts",
                    "content": "import { helper } from './util';\nimport React from 'react';"
                },
                {
                    "path": "src/util.ts",
                    "content": "export const helper = () => 42;"
                }
            ]
        });
        let res = try_dispatch_wave4("buildImportGraph", &req).expect("handled");
        assert_eq!(res["ok"], json!(true));
        assert_eq!(
            res["graph"]["adjacency"]["src/index.ts"],
            json!(["src/util.ts"])
        );
        assert_eq!(
            res["graph"]["externalPackages"]["src/index.ts"],
            json!(["react"])
        );
    }

    #[test]
    fn build_import_graph_rejects_malformed_files() {
        let missing = try_dispatch_wave4("buildImportGraph", &json!({})).expect("handled");
        assert_eq!(missing["ok"], json!(false));

        let bad_entry = try_dispatch_wave4(
            "buildImportGraph",
            &json!({ "files": [{ "path": "src/a.ts" }] }),
        )
        .expect("handled");
        assert_eq!(bad_entry["ok"], json!(false));
    }

    #[test]
    fn evaluate_sandbox_access_covers_fs_net_and_env() {
        let fs_allow = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({
                "kind": "fs",
                "workspaceRoot": "/repo",
                "target": "src/lib.rs",
                "fsKind": "read"
            }),
        )
        .expect("handled");
        assert_eq!(fs_allow["ok"], json!(true));
        assert_eq!(fs_allow["allowed"], json!(true));

        let fs_escape = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({
                "kind": "fs",
                "workspaceRoot": "/repo",
                "target": "../etc/passwd",
                "fsKind": "write"
            }),
        )
        .expect("handled");
        assert_eq!(fs_escape["ok"], json!(true));
        assert_eq!(fs_escape["allowed"], json!(false));

        let net_ssrf = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({
                "kind": "net",
                "workspaceRoot": "/repo",
                "target": "169.254.169.254",
                "port": 80
            }),
        )
        .expect("handled");
        assert_eq!(net_ssrf["ok"], json!(true));
        assert_eq!(net_ssrf["allowed"], json!(false));

        let env_ok = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({
                "kind": "env",
                "workspaceRoot": "/repo",
                "target": "PATH"
            }),
        )
        .expect("handled");
        assert_eq!(env_ok["ok"], json!(true));
        assert_eq!(env_ok["allowed"], json!(true));

        let env_secret = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({
                "kind": "env",
                "workspaceRoot": "/repo",
                "target": "OPENAI_API_KEY"
            }),
        )
        .expect("handled");
        assert_eq!(env_secret["ok"], json!(true));
        assert_eq!(env_secret["allowed"], json!(false));
    }

    #[test]
    fn evaluate_sandbox_access_rejects_invalid_inputs() {
        let bad_kind = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({ "kind": "ipc", "workspaceRoot": "/repo", "target": "x" }),
        )
        .expect("handled");
        assert_eq!(bad_kind["ok"], json!(false));

        let bad_fs_kind = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({ "kind": "fs", "workspaceRoot": "/repo", "target": "a", "fsKind": "delete" }),
        )
        .expect("handled");
        assert_eq!(bad_fs_kind["ok"], json!(false));

        let bad_port = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({ "kind": "net", "workspaceRoot": "/repo", "target": "example.com", "port": 70000 }),
        )
        .expect("handled");
        assert_eq!(bad_port["ok"], json!(false));

        let empty_root = try_dispatch_wave4(
            "evaluateSandboxAccess",
            &json!({ "kind": "env", "workspaceRoot": "   ", "target": "PATH" }),
        )
        .expect("handled");
        assert_eq!(empty_root["ok"], json!(false));
    }

    #[test]
    fn profile_result_set_computes_column_stats() {
        let req = json!({
            "columns": ["id", "email"],
            "rows": [
                [1, "alice@example.com"],
                [2, null],
                [3, "bob@example.com"]
            ]
        });
        let res = try_dispatch_wave4("profileResultSet", &req).expect("handled");
        assert_eq!(res["ok"], json!(true));
        assert_eq!(res["profile"]["rowCount"], json!(3));
        assert_eq!(res["profile"]["columnCount"], json!(2));
        assert_eq!(res["profile"]["columns"][0]["semanticType"], json!("integer"));
        assert_eq!(res["profile"]["columns"][1]["semanticType"], json!("email"));
        assert_eq!(res["profile"]["columns"][1]["nullCount"], json!(1));
    }

    #[test]
    fn profile_result_set_rejects_invalid_inputs() {
        let missing = try_dispatch_wave4("profileResultSet", &json!({})).expect("handled");
        assert_eq!(missing["ok"], json!(false));

        let bad_col = try_dispatch_wave4(
            "profileResultSet",
            &json!({ "columns": [123], "rows": [] }),
        )
        .expect("handled");
        assert_eq!(bad_col["ok"], json!(false));

        let bad_row = try_dispatch_wave4(
            "profileResultSet",
            &json!({ "columns": ["id"], "rows": ["not-an-array"] }),
        )
        .expect("handled");
        assert_eq!(bad_row["ok"], json!(false));
    }

    #[test]
    fn invert_unified_patch_swaps_additions_and_deletions() {
        let patch = "--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,2 @@\n line1\n-old\n+new\n";
        let res = try_dispatch_wave4("invertUnifiedPatch", &json!({ "patch": patch }))
            .expect("handled");
        assert_eq!(res["ok"], json!(true));
        let inverted = res["inverted"].as_str().expect("inverted string");
        assert!(inverted.contains("-new"));
        assert!(inverted.contains("+old"));
    }

    #[test]
    fn invert_unified_patch_rejects_malformed_or_missing_patch() {
        let missing = try_dispatch_wave4("invertUnifiedPatch", &json!({})).expect("handled");
        assert_eq!(missing["ok"], json!(false));

        let malformed = try_dispatch_wave4(
            "invertUnifiedPatch",
            &json!({ "patch": "--- a/only_old.txt\n" }),
        )
        .expect("handled");
        assert_eq!(malformed["ok"], json!(false));
    }

    #[test]
    fn resolve_shell_env_merges_expands_and_strips_sensitive_keys() {
        let req = json!({
            "base": {
                "PATH": "/usr/bin:/usr/bin:/bin",
                "APP": "oxespace"
            },
            "overrides": {
                "GREETING": "hello ${APP}",
                "OPENAI_API_KEY": "sk-test-secret"
            },
            "platform": "posix",
            "stripSensitive": true
        });
        let res = try_dispatch_wave4("resolveShellEnv", &req).expect("handled");
        assert_eq!(res["ok"], json!(true));
        assert_eq!(res["env"]["PATH"], json!("/usr/bin:/bin"));
        assert_eq!(res["env"]["GREETING"], json!("hello oxespace"));
        assert!(res["env"].get("OPENAI_API_KEY").is_none());
        assert_eq!(res["strippedKeys"], json!(["OPENAI_API_KEY"]));
    }

    #[test]
    fn resolve_shell_env_rejects_invalid_inputs() {
        let missing = try_dispatch_wave4("resolveShellEnv", &json!({})).expect("handled");
        assert_eq!(missing["ok"], json!(false));

        let bad_platform = try_dispatch_wave4(
            "resolveShellEnv",
            &json!({ "base": {}, "overrides": {}, "platform": "plan9" }),
        )
        .expect("handled");
        assert_eq!(bad_platform["ok"], json!(false));

        let non_str_val = try_dispatch_wave4(
            "resolveShellEnv",
            &json!({ "base": { "A": 123 }, "overrides": {} }),
        )
        .expect("handled");
        assert_eq!(non_str_val["ok"], json!(false));
    }

    #[test]
    fn classify_retry_error_maps_all_major_classes() {
        let rate_limit = try_dispatch_wave4(
            "classifyRetryError",
            &json!({ "statusCode": 429, "message": "Too many requests" }),
        )
        .expect("handled");
        assert_eq!(rate_limit["ok"], json!(true));
        assert_eq!(rate_limit["errorClass"], json!("transientRateLimit"));

        let auth = try_dispatch_wave4(
            "classifyRetryError",
            &json!({ "statusCode": 401, "code": "token_expired", "message": "expired" }),
        )
        .expect("handled");
        assert_eq!(auth["ok"], json!(true));
        assert_eq!(auth["errorClass"], json!("authExpired"));

        let overflow = try_dispatch_wave4(
            "classifyRetryError",
            &json!({ "statusCode": 400, "message": "maximum context length exceeded" }),
        )
        .expect("handled");
        assert_eq!(overflow["ok"], json!(true));
        assert_eq!(overflow["errorClass"], json!("contextOverflow"));

        let fatal = try_dispatch_wave4(
            "classifyRetryError",
            &json!({ "statusCode": 404, "message": "resource not found" }),
        )
        .expect("handled");
        assert_eq!(fatal["ok"], json!(true));
        assert_eq!(fatal["errorClass"], json!("fatal"));
    }

    #[test]
    fn classify_retry_error_rejects_invalid_inputs() {
        let missing = try_dispatch_wave4("classifyRetryError", &json!({})).expect("handled");
        assert_eq!(missing["ok"], json!(false));

        let bad_status = try_dispatch_wave4(
            "classifyRetryError",
            &json!({ "statusCode": 70000, "message": "overflow" }),
        )
        .expect("handled");
        assert_eq!(bad_status["ok"], json!(false));

        let bad_code = try_dispatch_wave4(
            "classifyRetryError",
            &json!({ "code": 123, "message": "err" }),
        )
        .expect("handled");
        assert_eq!(bad_code["ok"], json!(false));
    }

    #[test]
    fn compress_and_decompress_block_roundtrip() {
        let original = "oxespace terminal snapshot line\n".repeat(64);
        let compressed = try_dispatch_wave4("compressBlock", &json!({ "text": original }))
            .expect("handled");
        assert_eq!(compressed["ok"], json!(true));
        let hex = compressed["compressedHex"]
            .as_str()
            .expect("compressedHex string");
        assert!(!hex.is_empty());
        assert_eq!(compressed["originalBytes"], json!(original.len()));
        assert!(
            compressed["compressedBytes"].as_u64().expect("compressedBytes")
                < original.len() as u64
        );
        assert!(compressed["savingsPercent"].as_f64().expect("savingsPercent") > 0.0);

        let decompressed =
            try_dispatch_wave4("decompressBlock", &json!({ "compressedHex": hex }))
                .expect("handled");
        assert_eq!(decompressed["ok"], json!(true));
        assert_eq!(decompressed["text"], json!(original));

        let empty_comp =
            try_dispatch_wave4("compressBlock", &json!({ "text": "" })).expect("handled");
        assert_eq!(empty_comp["ok"], json!(true));
        let empty_hex = empty_comp["compressedHex"].as_str().expect("empty hex");
        let empty_dec = try_dispatch_wave4(
            "decompressBlock",
            &json!({ "compressedHex": empty_hex }),
        )
        .expect("handled");
        assert_eq!(empty_dec["ok"], json!(true));
        assert_eq!(empty_dec["text"], json!(""));
    }

    #[test]
    fn decompress_block_rejects_zip_bomb_exceeding_max_output_bytes() {
        let payload = "A".repeat(4096);
        let compressed = try_dispatch_wave4("compressBlock", &json!({ "text": payload }))
            .expect("handled");
        assert_eq!(compressed["ok"], json!(true));
        let hex = compressed["compressedHex"]
            .as_str()
            .expect("compressedHex string");

        let blocked = try_dispatch_wave4(
            "decompressBlock",
            &json!({ "compressedHex": hex, "maxOutputBytes": 128 }),
        )
        .expect("handled");
        assert_eq!(blocked["ok"], json!(false));
        let err = blocked["error"].as_str().expect("error string");
        assert!(err.contains("max_output_bytes"));
    }

    #[test]
    fn compress_and_decompress_block_reject_invalid_inputs() {
        let missing_text = try_dispatch_wave4("compressBlock", &json!({})).expect("handled");
        assert_eq!(missing_text["ok"], json!(false));

        let missing_hex = try_dispatch_wave4("decompressBlock", &json!({})).expect("handled");
        assert_eq!(missing_hex["ok"], json!(false));

        let odd_hex = try_dispatch_wave4(
            "decompressBlock",
            &json!({ "compressedHex": "abc" }),
        )
        .expect("handled");
        assert_eq!(odd_hex["ok"], json!(false));

        let bad_hex_chars = try_dispatch_wave4(
            "decompressBlock",
            &json!({ "compressedHex": "zzzz" }),
        )
        .expect("handled");
        assert_eq!(bad_hex_chars["ok"], json!(false));

        let bad_limit = try_dispatch_wave4(
            "decompressBlock",
            &json!({ "compressedHex": "", "maxOutputBytes": -1 }),
        )
        .expect("handled");
        assert_eq!(bad_limit["ok"], json!(false));
    }
}
