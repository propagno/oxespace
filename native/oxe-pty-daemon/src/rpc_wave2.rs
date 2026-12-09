//! Wave 2 daemon RPC dispatch helpers bridging `oxed-remote`, `oxed-query`,
//! and `oxed-runtime` native engines onto the local NDJSON daemon protocol.

use oxed_query::pg_introspect;
use oxed_remote::fingerprint;
use oxed_runtime::docker_full;
use oxed_runtime::evaluate_cron;
use oxed_runtime::journal_wal::{crc32_ieee, JournalWal};
use oxed_search::thread_extract::{
    extract_linked_prs_from_events, extract_thread_media_from_events, ThreadEventInput,
};
use oxed_security::command_guard::{analyze_command, CommandRisk};
use oxed_security::dlp_redactor::{redact_sensitive_text, RedactOptions};
use oxed_workflow::policy_eval::{evaluate_approval_policy, ApprovalPolicy, ApprovalRequest};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

const MAX_CRON_COUNT: usize = 64;
const CRON_BATCH_LIMIT: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct WalRpcEntry {
    seq: u64,
    kind: String,
    payload: Value,
}

/// Dispatches Wave 2 JSON RPC requests by `req_type`.
///
/// Returns `Some(json!({ "ok": true, ... }))` or `Some(json!({ "ok": false, "error": ... }))`
/// when `req_type` is a recognized Wave 2 RPC, or `None` otherwise.
pub fn try_dispatch_wave2(req_type: &str, req: &Value) -> Option<Value> {
    match req_type {
        "remoteFingerprint" => Some(handle_remote_fingerprint(req)),
        "pgIntrospectSql" => Some(handle_pg_introspect_sql(req)),
        "dockerParseContainers" => Some(handle_docker_parse_containers(req)),
        "walAppend" => Some(handle_wal_append(req)),
        "walReplay" => Some(handle_wal_replay(req)),
        "cronNextRuns" => Some(handle_cron_next_runs(req)),
        "extractThreadMedia" => Some(handle_extract_thread_media(req)),
        "extractLinkedPrs" => Some(handle_extract_linked_prs(req)),
        "redactSensitiveText" => Some(handle_redact_sensitive_text(req)),
        "analyzeCommandRisk" => Some(handle_analyze_command_risk(req)),
        "evaluateApprovalPolicy" => Some(handle_evaluate_approval_policy(req)),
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

fn bytes_to_hex_lower(bytes: &[u8]) -> String {
    const LUT: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(LUT[(b >> 4) as usize] as char);
        out.push(LUT[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn decode_hex(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    if trimmed.len() % 2 != 0 {
        return Err("Invalid hex input: odd length".to_string());
    }
    let bytes = trimmed.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i < bytes.len() {
        let hi = hex_nibble(bytes[i])
            .ok_or_else(|| format!("Invalid hex character at index {i}"))?;
        let lo = hex_nibble(bytes[i + 1])
            .ok_or_else(|| format!("Invalid hex character at index {}", i + 1))?;
        out.push((hi << 4) | lo);
        i += 2;
    }
    Ok(out)
}

fn base64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if cleaned.len() % 4 == 1 {
        return Err("Invalid base64 input length".to_string());
    }

    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    let mut i = 0;
    while i < cleaned.len() {
        let remaining = cleaned.len() - i;
        let b0 = cleaned[i];
        let b1 = cleaned[i + 1];
        let b2 = if remaining > 2 { cleaned[i + 2] } else { b'=' };
        let b3 = if remaining > 3 { cleaned[i + 3] } else { b'=' };

        let v0 = base64_val(b0)
            .ok_or_else(|| format!("Invalid base64 character at index {i}"))?;
        let v1 = base64_val(b1)
            .ok_or_else(|| format!("Invalid base64 character at index {}", i + 1))?;

        out.push((v0 << 2) | (v1 >> 4));

        if b2 == b'=' {
            if b3 != b'=' || i + 4 < cleaned.len() {
                return Err("Invalid base64 padding".to_string());
            }
            break;
        }
        let v2 = base64_val(b2)
            .ok_or_else(|| format!("Invalid base64 character at index {}", i + 2))?;
        out.push((v1 << 4) | (v2 >> 2));

        if b3 == b'=' {
            if i + 4 < cleaned.len() {
                return Err("Invalid base64 padding".to_string());
            }
            break;
        }
        let v3 = base64_val(b3)
            .ok_or_else(|| format!("Invalid base64 character at index {}", i + 3))?;
        out.push((v2 << 6) | v3);

        i += 4;
    }
    Ok(out)
}

fn handle_remote_fingerprint(req: &Value) -> Value {
    let secret = match required_str(req, "secret") {
        Ok(s) => s,
        Err(e) => return e,
    };

    let encoding = req
        .get("encoding")
        .and_then(Value::as_str)
        .unwrap_or("utf8");

    let secret_bytes = match encoding {
        "utf8" | "raw" => secret.as_bytes().to_vec(),
        "hex" => match decode_hex(secret) {
            Ok(b) => b,
            Err(e) => return err_json(e),
        },
        "base64" => match decode_base64(secret) {
            Ok(b) => b,
            Err(e) => return err_json(e),
        },
        other => {
            return err_json(format!(
                "Unsupported secret encoding: {other} (expected utf8, hex, or base64)"
            ))
        }
    };

    let digest = fingerprint::sha256_fingerprint_bytes(&secret_bytes);
    let hex = bytes_to_hex_lower(&digest);
    let formatted = fingerprint::format_fingerprint_hex(&digest);

    json!({
        "ok": true,
        "hex": hex,
        "formatted": formatted,
    })
}

fn quote_pg_literal(value: &str, label: &str) -> Result<String, String> {
    // Reuse `quote_pg_ident` validation semantics (rejects empty and NUL bytes).
    pg_introspect::quote_pg_ident(value).map_err(|_| {
        if value.is_empty() {
            format!("PostgreSQL {label} must not be empty")
        } else {
            format!("PostgreSQL {label} must not contain NUL bytes")
        }
    })?;
    Ok(format!("'{}'", value.replace('\'', "''")))
}

fn list_foreign_keys_sql(schema: &str, table: Option<&str>) -> Result<String, String> {
    let quoted_schema = quote_pg_literal(schema, "schema")?;
    let table_filter = match table {
        Some(t) => {
            let quoted_table = quote_pg_literal(t, "table")?;
            format!(" AND tc.table_name = {quoted_table}")
        }
        None => String::new(),
    };
    Ok(format!(
        "SELECT tc.constraint_name, tc.table_name, kcu.column_name, \
         ccu.table_schema AS foreign_table_schema, \
         ccu.table_name AS foreign_table_name, \
         ccu.column_name AS foreign_column_name \
         FROM information_schema.table_constraints AS tc \
         JOIN information_schema.key_column_usage AS kcu \
           ON tc.constraint_name = kcu.constraint_name \
          AND tc.table_schema = kcu.table_schema \
         JOIN information_schema.constraint_column_usage AS ccu \
           ON ccu.constraint_name = tc.constraint_name \
          AND ccu.table_schema = tc.table_schema \
         WHERE tc.constraint_type = 'FOREIGN KEY' \
           AND tc.table_schema = {quoted_schema}{table_filter} \
         ORDER BY tc.table_name ASC, tc.constraint_name ASC"
    ))
}

fn handle_pg_introspect_sql(req: &Value) -> Value {
    let kind = match required_str(req, "kind") {
        Ok(k) => k,
        Err(e) => return e,
    };
    let schema = req.get("schema").and_then(Value::as_str);
    let table = req.get("table").and_then(Value::as_str);

    let sql_res = match kind {
        "schemas" => Ok(pg_introspect::list_schemas_sql()),
        "tables" => match schema {
            Some(s) => pg_introspect::list_tables_sql(s),
            None => Err("Missing required string field: schema".to_string()),
        },
        "columns" => match (schema, table) {
            (Some(s), Some(t)) => pg_introspect::list_columns_sql(s, t),
            (None, _) => Err("Missing required string field: schema".to_string()),
            (_, None) => Err("Missing required string field: table".to_string()),
        },
        "indexes" => match (schema, table) {
            (Some(s), Some(t)) => pg_introspect::list_indexes_sql(s, t),
            (None, _) => Err("Missing required string field: schema".to_string()),
            (_, None) => Err("Missing required string field: table".to_string()),
        },
        "foreignKeys" => match schema {
            Some(s) => list_foreign_keys_sql(s, table),
            None => Err("Missing required string field: schema".to_string()),
        },
        other => Err(format!("Unsupported pgIntrospectSql kind: {other}")),
    };

    match sql_res {
        Ok(sql) => json!({ "ok": true, "sql": sql }),
        Err(err) => err_json(err),
    }
}

fn handle_docker_parse_containers(req: &Value) -> Value {
    let raw_json = match required_str(req, "json") {
        Ok(s) => s,
        Err(e) => return e,
    };

    match docker_full::parse_containers_json(raw_json.as_bytes()) {
        Ok(containers) => json!({
            "ok": true,
            "containers": containers,
        }),
        Err(err) => err_json(err),
    }
}

fn handle_wal_append(req: &Value) -> Value {
    let path = match required_str(req, "path") {
        Ok(p) if !p.trim().is_empty() => p,
        Ok(_) => return err_json("WAL path must not be empty"),
        Err(e) => return e,
    };
    let kind = match required_str(req, "kind") {
        Ok(k) if !k.trim().is_empty() => k,
        Ok(_) => return err_json("WAL kind must not be empty"),
        Err(e) => return e,
    };
    let Some(payload) = req.get("payload") else {
        return err_json("Missing required field: payload");
    };

    let wal = match JournalWal::open(path) {
        Ok(w) => w,
        Err(e) => return err_json(format!("Failed to open WAL: {e}")),
    };

    let next_seq = match wal.read_recover::<Value>() {
        Ok(recovered) => recovered
            .records
            .iter()
            .filter_map(|v| v.get("seq").and_then(Value::as_u64))
            .max()
            .map(|max_seq| max_seq.saturating_add(1))
            .unwrap_or((recovered.valid_lines as u64).saturating_add(1)),
        Err(_) => 1,
    };

    let entry = WalRpcEntry {
        seq: next_seq,
        kind: kind.to_string(),
        payload: payload.clone(),
    };

    let serialized = match serde_json::to_string(&entry) {
        Ok(s) => s,
        Err(e) => return err_json(format!("Failed to serialize WAL entry: {e}")),
    };
    let crc32 = crc32_ieee(serialized.as_bytes());

    if let Err(e) = wal.append(&entry) {
        return err_json(format!("Failed to append WAL entry: {e}"));
    }

    json!({
        "ok": true,
        "seq": next_seq,
        "crc32": crc32,
    })
}

fn handle_wal_replay(req: &Value) -> Value {
    let path = match required_str(req, "path") {
        Ok(p) if !p.trim().is_empty() => p,
        Ok(_) => return err_json("WAL path must not be empty"),
        Err(e) => return e,
    };

    if !Path::new(path).exists() {
        return json!({
            "ok": true,
            "entries": [],
            "corruptedCount": 0,
        });
    }

    let wal = match JournalWal::open(path) {
        Ok(w) => w,
        Err(e) => return err_json(format!("Failed to open WAL: {e}")),
    };

    match wal.read_recover::<Value>() {
        Ok(recovered) => json!({
            "ok": true,
            "entries": recovered.records,
            "corruptedCount": recovered.corrupted_lines,
        }),
        Err(e) => err_json(format!("Failed to replay WAL: {e}")),
    }
}

fn handle_cron_next_runs(req: &Value) -> Value {
    let expression = match required_str(req, "expression") {
        Ok(e) => e,
        Err(e) => return e,
    };

    let from_epoch_secs = match req.get("fromEpochSecs").and_then(Value::as_i64) {
        Some(secs) if secs >= 0 => secs,
        Some(_) => return err_json("fromEpochSecs must be non-negative"),
        None => return err_json("Missing required integer field: fromEpochSecs"),
    };

    let requested_count = match req.get("count") {
        Some(v) => match v.as_u64() {
            Some(c) => (c as usize).min(MAX_CRON_COUNT),
            None => return err_json("Invalid integer field: count"),
        },
        None => 5,
    };

    let mut cursor_ms = (from_epoch_secs as u64).saturating_mul(1_000);
    let mut timestamps: Vec<i64> = Vec::with_capacity(requested_count);

    if requested_count == 0 {
        let probe = evaluate_cron(expression, cursor_ms, 1);
        if !probe.valid {
            return err_json(
                probe
                    .error
                    .unwrap_or_else(|| "Invalid cron expression".to_string()),
            );
        }
        return json!({
            "ok": true,
            "timestamps": timestamps,
        });
    }

    while timestamps.len() < requested_count {
        let batch_size = (requested_count - timestamps.len()).min(CRON_BATCH_LIMIT);
        let eval = evaluate_cron(expression, cursor_ms, batch_size);
        if !eval.valid {
            return err_json(
                eval.error
                    .unwrap_or_else(|| "Invalid cron expression".to_string()),
            );
        }
        if eval.next_runs_ms.is_empty() {
            break;
        }
        let mut last_ms = cursor_ms;
        for run_ms in eval.next_runs_ms {
            last_ms = run_ms;
            timestamps.push((run_ms / 1_000) as i64);
            if timestamps.len() >= requested_count {
                break;
            }
        }
        if last_ms <= cursor_ms {
            break;
        }
        cursor_ms = last_ms;
    }

    json!({
        "ok": true,
        "timestamps": timestamps,
    })
}

fn handle_extract_thread_media(req: &Value) -> Value {
    let raw_events = match req.get("events") {
        Some(v) => v,
        None => return err_json("Missing required array field: events"),
    };
    let events: Vec<ThreadEventInput> = match serde_json::from_value(raw_events.clone()) {
        Ok(e) => e,
        Err(e) => return err_json(format!("Invalid events payload: {e}")),
    };
    let extracted = extract_thread_media_from_events(&events);
    json!({
        "ok": true,
        "turnPaths": extracted.turn_paths,
        "attachments": extracted.attachments,
        "toolTargets": extracted.tool_targets,
        "markdownTargets": extracted.markdown_targets,
    })
}

fn handle_extract_linked_prs(req: &Value) -> Value {
    let raw_events = match req.get("events") {
        Some(v) => v,
        None => return err_json("Missing required array field: events"),
    };
    let events: Vec<ThreadEventInput> = match serde_json::from_value(raw_events.clone()) {
        Ok(e) => e,
        Err(e) => return err_json(format!("Invalid events payload: {e}")),
    };
    let prs = extract_linked_prs_from_events(&events);
    json!({
        "ok": true,
        "prs": prs,
    })
}

fn handle_redact_sensitive_text(req: &Value) -> Value {
    let input = match required_str(req, "input") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let result = redact_sensitive_text(input, &RedactOptions::default());
    json!({
        "ok": true,
        "redacted": result.redacted,
        "redactionCount": result.redaction_count,
        "categories": result.categories,
    })
}

fn handle_analyze_command_risk(req: &Value) -> Value {
    let command = match required_str(req, "command") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let report = analyze_command(command);
    let risk = match report.risk {
        CommandRisk::Safe => "safe",
        CommandRisk::Caution => "caution",
        CommandRisk::High => "high",
        CommandRisk::Blocked => "blocked",
    };
    json!({
        "ok": true,
        "risk": risk,
        "reasons": report.reasons,
        "normalizedTokens": report.normalized_tokens,
        "touchesProtectedPath": report.touches_protected_path,
        "isGitMutating": report.is_git_mutating,
        "isDestructive": report.is_destructive,
    })
}

fn handle_evaluate_approval_policy(req: &Value) -> Value {
    let raw_policy = match req.get("policy") {
        Some(v) => v,
        None => return err_json("Missing required object field: policy"),
    };
    let raw_request = match req.get("request") {
        Some(v) => v,
        None => return err_json("Missing required object field: request"),
    };
    let policy: ApprovalPolicy = match serde_json::from_value(raw_policy.clone()) {
        Ok(p) => p,
        Err(e) => return err_json(format!("Invalid policy payload: {e}")),
    };
    let request: ApprovalRequest = match serde_json::from_value(raw_request.clone()) {
        Ok(r) => r,
        Err(e) => return err_json(format!("Invalid request payload: {e}")),
    };
    let decision = evaluate_approval_policy(&policy, &request);
    json!({
        "ok": true,
        "decision": decision.decision,
        "reason": decision.reason,
        "silent": decision.silent,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_WAL_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_wal_path(label: &str) -> std::path::PathBuf {
        let seq = TEST_WAL_SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "oxe_pty_daemon_wave2_wal_{label}_{}_{seq}.ndjson",
            std::process::id()
        ))
    }

    #[test]
    fn unknown_rpc_type_returns_none() {
        assert!(try_dispatch_wave2("notAWave2Rpc", &json!({})).is_none());
    }

    #[test]
    fn remote_fingerprint_supports_utf8_hex_base64_and_errors() {
        // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
        let empty = try_dispatch_wave2("remoteFingerprint", &json!({ "secret": "" })).unwrap();
        assert_eq!(empty["ok"], true);
        assert_eq!(
            empty["hex"],
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            empty["formatted"],
            "E3:B0:C4:42:98:FC:1C:14:9A:FB:F4:C8:99:6F:B9:24:27:AE:41:E4:64:9B:93:4C:A4:95:99:1B:78:52:B8:55"
        );

        // "hello" in utf8, hex (68656c6c6f), and base64 (aGVsbG8=) must match identically.
        let utf8 = try_dispatch_wave2("remoteFingerprint", &json!({ "secret": "hello" })).unwrap();
        let hex_res = try_dispatch_wave2(
            "remoteFingerprint",
            &json!({ "secret": "68656c6c6f", "encoding": "hex" }),
        )
        .unwrap();
        let b64_res = try_dispatch_wave2(
            "remoteFingerprint",
            &json!({ "secret": "aGVsbG8=", "encoding": "base64" }),
        )
        .unwrap();
        assert_eq!(utf8["ok"], true);
        assert_eq!(utf8["hex"], hex_res["hex"]);
        assert_eq!(utf8["hex"], b64_res["hex"]);
        assert_eq!(utf8["formatted"], b64_res["formatted"]);

        // Error cases
        let missing = try_dispatch_wave2("remoteFingerprint", &json!({})).unwrap();
        assert_eq!(missing["ok"], false);
        let bad_hex = try_dispatch_wave2(
            "remoteFingerprint",
            &json!({ "secret": "zz", "encoding": "hex" }),
        )
        .unwrap();
        assert_eq!(bad_hex["ok"], false);
        let bad_b64 = try_dispatch_wave2(
            "remoteFingerprint",
            &json!({ "secret": "!!!", "encoding": "base64" }),
        )
        .unwrap();
        assert_eq!(bad_b64["ok"], false);
        let bad_enc = try_dispatch_wave2(
            "remoteFingerprint",
            &json!({ "secret": "abc", "encoding": "latin1" }),
        )
        .unwrap();
        assert_eq!(bad_enc["ok"], false);
    }

    #[test]
    fn pg_introspect_sql_covers_all_kinds_and_validation() {
        let schemas =
            try_dispatch_wave2("pgIntrospectSql", &json!({ "kind": "schemas" })).unwrap();
        assert_eq!(schemas["ok"], true);
        assert!(schemas["sql"]
            .as_str()
            .unwrap()
            .contains("information_schema.schemata"));

        let tables = try_dispatch_wave2(
            "pgIntrospectSql",
            &json!({ "kind": "tables", "schema": "public" }),
        )
        .unwrap();
        assert_eq!(tables["ok"], true);
        assert!(tables["sql"]
            .as_str()
            .unwrap()
            .contains("table_schema = 'public'"));

        let cols = try_dispatch_wave2(
            "pgIntrospectSql",
            &json!({ "kind": "columns", "schema": "public", "table": "users" }),
        )
        .unwrap();
        assert_eq!(cols["ok"], true);
        assert!(cols["sql"]
            .as_str()
            .unwrap()
            .contains("information_schema.columns"));

        let idxs = try_dispatch_wave2(
            "pgIntrospectSql",
            &json!({ "kind": "indexes", "schema": "public", "table": "users" }),
        )
        .unwrap();
        assert_eq!(idxs["ok"], true);
        assert!(idxs["sql"]
            .as_str()
            .unwrap()
            .contains("pg_catalog.pg_indexes"));

        let fks_all = try_dispatch_wave2(
            "pgIntrospectSql",
            &json!({ "kind": "foreignKeys", "schema": "public" }),
        )
        .unwrap();
        assert_eq!(fks_all["ok"], true);
        assert!(fks_all["sql"]
            .as_str()
            .unwrap()
            .contains("FOREIGN KEY"));

        let fks_table = try_dispatch_wave2(
            "pgIntrospectSql",
            &json!({ "kind": "foreignKeys", "schema": "public", "table": "orders' OR '1'='1" }),
        )
        .unwrap();
        assert_eq!(fks_table["ok"], true);
        assert!(fks_table["sql"]
            .as_str()
            .unwrap()
            .contains("'orders'' OR ''1''=''1'"));

        // Error cases
        assert_eq!(
            try_dispatch_wave2("pgIntrospectSql", &json!({})).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2("pgIntrospectSql", &json!({ "kind": "tables" })).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2(
                "pgIntrospectSql",
                &json!({ "kind": "columns", "schema": "public" })
            )
            .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2("pgIntrospectSql", &json!({ "kind": "triggers" })).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2(
                "pgIntrospectSql",
                &json!({ "kind": "tables", "schema": "" })
            )
            .unwrap()["ok"],
            false
        );
    }

    #[test]
    fn docker_parse_containers_parses_and_handles_invalid_json() {
        let payload = r#"[
            {
                "Id": "abc123",
                "Names": ["/api"],
                "Image": "alpine:3.20",
                "State": "running",
                "Status": "Up 1 minute",
                "Created": 1767225600,
                "Ports": [{ "IP": "127.0.0.1", "PrivatePort": 8080, "PublicPort": 18080, "Type": "tcp" }],
                "Labels": { "env": "test" }
            }
        ]"#;
        let ok_res = try_dispatch_wave2("dockerParseContainers", &json!({ "json": payload }))
            .unwrap();
        assert_eq!(ok_res["ok"], true);
        let containers = ok_res["containers"].as_array().unwrap();
        assert_eq!(containers.len(), 1);
        assert_eq!(containers[0]["name"], "api");
        assert_eq!(containers[0]["ports"][0]["container_port"], 8080);

        let bad_json =
            try_dispatch_wave2("dockerParseContainers", &json!({ "json": "{not-array" })).unwrap();
        assert_eq!(bad_json["ok"], false);

        let missing = try_dispatch_wave2("dockerParseContainers", &json!({})).unwrap();
        assert_eq!(missing["ok"], false);
    }

    #[test]
    fn wal_append_and_replay_roundtrip_and_corruption_counting() {
        let path = temp_wal_path("roundtrip");
        let path_str = path.to_string_lossy().into_owned();

        // Replaying non-existent WAL returns empty without error
        let empty = try_dispatch_wave2("walReplay", &json!({ "path": path_str })).unwrap();
        assert_eq!(empty["ok"], true);
        assert_eq!(empty["entries"].as_array().unwrap().len(), 0);
        assert_eq!(empty["corruptedCount"], 0);

        let r1 = try_dispatch_wave2(
            "walAppend",
            &json!({ "path": path_str, "kind": "task.start", "payload": { "id": "t1" } }),
        )
        .unwrap();
        assert_eq!(r1["ok"], true);
        assert_eq!(r1["seq"], 1);
        assert!(r1["crc32"].as_u64().unwrap() > 0);

        // Inject a corrupted line into the WAL file
        {
            let mut f = OpenOptions::new().append(true).open(&path).unwrap();
            f.write_all(b"00000000|{\"seq\":99,\"kind\":\"tampered\",\"payload\":null}\n")
                .unwrap();
        }

        let r2 = try_dispatch_wave2(
            "walAppend",
            &json!({ "path": path_str, "kind": "task.done", "payload": { "id": "t1", "ok": true } }),
        )
        .unwrap();
        assert_eq!(r2["ok"], true);
        assert_eq!(r2["seq"], 2);

        let replay = try_dispatch_wave2("walReplay", &json!({ "path": path_str })).unwrap();
        assert_eq!(replay["ok"], true);
        assert_eq!(replay["corruptedCount"], 1);
        let entries = replay["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["seq"], 1);
        assert_eq!(entries[0]["kind"], "task.start");
        assert_eq!(entries[1]["seq"], 2);
        assert_eq!(entries[1]["kind"], "task.done");

        // Error cases
        assert_eq!(
            try_dispatch_wave2("walAppend", &json!({ "path": "", "kind": "x", "payload": 1 }))
                .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2("walAppend", &json!({ "path": path_str, "kind": "x" }))
                .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2("walReplay", &json!({})).unwrap()["ok"],
            false
        );

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn cron_next_runs_computes_timestamps_caps_at_64_and_validates() {
        // 2026-01-01T00:00:00Z = 1_767_225_600
        let base_secs = 1_767_225_600i64;
        let res = try_dispatch_wave2(
            "cronNextRuns",
            &json!({
                "expression": "*/5 * * * *",
                "fromEpochSecs": base_secs,
                "count": 3
            }),
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        let ts = res["timestamps"].as_array().unwrap();
        assert_eq!(ts.len(), 3);
        assert_eq!(ts[0].as_i64().unwrap(), base_secs + 300);
        assert_eq!(ts[1].as_i64().unwrap(), base_secs + 600);
        assert_eq!(ts[2].as_i64().unwrap(), base_secs + 900);

        // Requesting more than 64 is capped at 64 and spans multiple 20-item batches seamlessly.
        let capped = try_dispatch_wave2(
            "cronNextRuns",
            &json!({
                "expression": "* * * * *",
                "fromEpochSecs": base_secs,
                "count": 100
            }),
        )
        .unwrap();
        assert_eq!(capped["ok"], true);
        let capped_ts = capped["timestamps"].as_array().unwrap();
        assert_eq!(capped_ts.len(), 64);
        assert_eq!(capped_ts[0].as_i64().unwrap(), base_secs + 60);
        assert_eq!(capped_ts[63].as_i64().unwrap(), base_secs + 64 * 60);

        // Zero count returns empty array for valid expression, error for invalid.
        let zero = try_dispatch_wave2(
            "cronNextRuns",
            &json!({ "expression": "* * * * *", "fromEpochSecs": base_secs, "count": 0 }),
        )
        .unwrap();
        assert_eq!(zero["ok"], true);
        assert!(zero["timestamps"].as_array().unwrap().is_empty());

        // Error cases
        assert_eq!(
            try_dispatch_wave2(
                "cronNextRuns",
                &json!({ "expression": "bad cron", "fromEpochSecs": base_secs, "count": 2 })
            )
            .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2(
                "cronNextRuns",
                &json!({ "expression": "* * * * *", "fromEpochSecs": -10, "count": 2 })
            )
            .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave2("cronNextRuns", &json!({ "expression": "* * * * *" })).unwrap()["ok"],
            false
        );
    }
}
