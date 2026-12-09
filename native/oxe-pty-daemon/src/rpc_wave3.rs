//! Wave 3 daemon RPC dispatch helpers bridging Wave I2 & I3 native engines
//! (`oxed-query`, `oxed-git`, `oxed-index`, `oxed-patch`, and `oxed-runtime`)
//! onto the local NDJSON daemon protocol.

use oxed_git::worktree_mgr::{list_worktrees, plan_worktree_prune};
use oxed_index::code_chunker::{chunk_source_file, ChunkOptions};
use oxed_patch::merge3::{merge_three_way, ConflictStrategy, MergeOptions};
use oxed_query::conn_profile::{
    parse_connection_url, scrub_connection_url, validate_connection_profile,
};
use oxed_query::query_planner::{plan_safe_query, QueryPlanOptions, SqlDialect};
use oxed_runtime::log_ring::{classify_severity, strip_ansi};
use serde_json::{json, Value};
use std::path::Path;

/// Dispatches Wave 3 JSON RPC requests by `req_type`.
///
/// Returns `Some(json!({ "ok": true, ... }))` or `Some(json!({ "ok": false, "error": ... }))`
/// when `req_type` is a recognized Wave 3 RPC, or `None` otherwise.
pub fn try_dispatch_wave3(req_type: &str, req: &Value) -> Option<Value> {
    match req_type {
        "planSafeQuery" => Some(handle_plan_safe_query(req)),
        "parseConnectionUrl" => Some(handle_parse_connection_url(req)),
        "scrubConnectionUrl" => Some(handle_scrub_connection_url(req)),
        "listGitWorktrees" => Some(handle_list_git_worktrees(req)),
        "planWorktreePrune" => Some(handle_plan_worktree_prune(req)),
        "chunkSourceFile" => Some(handle_chunk_source_file(req)),
        "mergeThreeWay" => Some(handle_merge_three_way(req)),
        "stripAnsiLog" => Some(handle_strip_ansi_log(req)),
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

fn optional_u64(req: &Value, field: &str) -> Result<Option<u64>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_u64()
            .map(Some)
            .ok_or_else(|| err_json(format!("Field '{field}' must be a non-negative integer"))),
    }
}

fn optional_bool(req: &Value, field: &str) -> Result<Option<bool>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(err_json(format!("Field '{field}' must be a boolean"))),
    }
}

fn handle_plan_safe_query(req: &Value) -> Value {
    let sql = match required_str(req, "sql") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let dialect = match optional_str(req, "dialect") {
        Ok(d) => d,
        Err(e) => return e,
    };
    let max_rows = match optional_u64(req, "maxRows") {
        Ok(v) => v,
        Err(e) => return e,
    };
    let offset = match optional_u64(req, "offset") {
        Ok(v) => v,
        Err(e) => return e,
    };
    let read_only = match optional_bool(req, "readOnly") {
        Ok(v) => v,
        Err(e) => return e,
    };

    let options = QueryPlanOptions {
        dialect: SqlDialect::from_name(dialect),
        read_only_only: read_only.unwrap_or(false),
        max_rows,
        offset,
        ..QueryPlanOptions::default()
    };

    let plan = plan_safe_query(sql, &options);
    json!({
        "ok": true,
        "plan": plan.to_json(),
    })
}

fn handle_parse_connection_url(req: &Value) -> Value {
    let url = match required_str(req, "url") {
        Ok(u) => u,
        Err(e) => return e,
    };

    match parse_connection_url(url) {
        Ok(profile) => {
            let validation = validate_connection_profile(&profile);
            json!({
                "ok": true,
                "profile": profile.to_json(),
                "validation": validation.to_json(),
            })
        }
        Err(err) => err_json(err.to_string()),
    }
}

fn handle_scrub_connection_url(req: &Value) -> Value {
    let url = match required_str(req, "url") {
        Ok(u) => u,
        Err(e) => return e,
    };

    let scrubbed = scrub_connection_url(url);
    json!({
        "ok": true,
        "scrubbed": scrubbed,
    })
}

fn handle_list_git_worktrees(req: &Value) -> Value {
    let root = match required_str(req, "root") {
        Ok(r) => r,
        Err(e) => return e,
    };
    if root.trim().is_empty() {
        return err_json("Field 'root' must not be empty");
    }

    match list_worktrees(Path::new(root)) {
        Ok(worktrees) => {
            let mut items = Vec::with_capacity(worktrees.len());
            for wt in worktrees {
                match serde_json::from_str::<Value>(&wt.to_json()) {
                    Ok(v) => items.push(v),
                    Err(e) => return err_json(format!("Failed to serialize worktree info: {e}")),
                }
            }
            json!({
                "ok": true,
                "worktrees": items,
            })
        }
        Err(err) => err_json(err),
    }
}

fn handle_plan_worktree_prune(req: &Value) -> Value {
    let root = match required_str(req, "root") {
        Ok(r) => r,
        Err(e) => return e,
    };
    if root.trim().is_empty() {
        return err_json("Field 'root' must not be empty");
    }

    match plan_worktree_prune(Path::new(root)) {
        Ok(plan) => match serde_json::from_str::<Value>(&plan.to_json()) {
            Ok(plan_json) => json!({
                "ok": true,
                "plan": plan_json,
            }),
            Err(e) => err_json(format!("Failed to serialize worktree prune plan: {e}")),
        },
        Err(err) => err_json(err),
    }
}

fn handle_chunk_source_file(req: &Value) -> Value {
    let path = match required_str(req, "path") {
        Ok(p) => p,
        Err(e) => return e,
    };
    let content = match required_str(req, "content") {
        Ok(c) => c,
        Err(e) => return e,
    };
    let max_chunk_tokens = match optional_u64(req, "maxChunkTokens") {
        Ok(v) => v.map(|n| usize::try_from(n).unwrap_or(usize::MAX)),
        Err(e) => return e,
    };

    let mut options = ChunkOptions::default();
    if let Some(max_tokens) = max_chunk_tokens {
        options.max_chunk_tokens = max_tokens;
    }

    let chunks = chunk_source_file(path, content, &options);
    json!({
        "ok": true,
        "chunks": chunks,
    })
}

fn handle_merge_three_way(req: &Value) -> Value {
    let base = match required_str(req, "base") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let ours = match required_str(req, "ours") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let theirs = match required_str(req, "theirs") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let strategy_str = match optional_str(req, "strategy") {
        Ok(s) => s,
        Err(e) => return e,
    };

    let strategy = match strategy_str {
        None => ConflictStrategy::Markers,
        Some("markers") => ConflictStrategy::Markers,
        Some("ours") => ConflictStrategy::Ours,
        Some("theirs") => ConflictStrategy::Theirs,
        Some("union") => ConflictStrategy::Union,
        Some(other) => {
            return err_json(format!(
                "Invalid merge strategy '{other}' (expected markers, ours, theirs, or union)"
            ));
        }
    };

    let options = MergeOptions {
        strategy,
        ..MergeOptions::default()
    };

    let result = merge_three_way(base, ours, theirs, &options);
    json!({
        "ok": true,
        "merged": result.merged,
        "hasConflicts": result.has_conflicts,
        "conflictCount": result.conflicts.len(),
    })
}

fn handle_strip_ansi_log(req: &Value) -> Value {
    let text = match required_str(req, "text") {
        Ok(t) => t,
        Err(e) => return e,
    };
    let is_stderr = match optional_bool(req, "isStderr") {
        Ok(v) => v.unwrap_or(false),
        Err(e) => return e,
    };

    let clean = strip_ansi(text);
    let severity = classify_severity(&clean, is_stderr);
    json!({
        "ok": true,
        "clean": clean,
        "severity": severity,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(prefix: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unknown_rpc_returns_none() {
        assert!(try_dispatch_wave3("nonExistentWave3Rpc", &json!({})).is_none());
    }

    #[test]
    fn plan_safe_query_rewrites_select_and_blocks_writes_in_read_only() {
        let res = try_dispatch_wave3(
            "planSafeQuery",
            &json!({
                "sql": "SELECT id, name FROM users WHERE active = true",
                "dialect": "postgres",
                "maxRows": 50,
                "offset": 10,
                "readOnly": true
            }),
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        let plan = &res["plan"];
        assert_eq!(plan["dialect"], "postgres");
        assert_eq!(plan["allowed"], true);
        assert_eq!(plan["readOnly"], true);
        assert_eq!(plan["rewritten"], true);
        assert_eq!(plan["appliedLimit"], 50);
        assert_eq!(plan["appliedOffset"], 10);

        let blocked = try_dispatch_wave3(
            "planSafeQuery",
            &json!({
                "sql": "DELETE FROM users WHERE id = 1",
                "readOnly": true
            }),
        )
        .unwrap();
        assert_eq!(blocked["ok"], true);
        assert_eq!(blocked["plan"]["allowed"], false);
        assert_eq!(blocked["plan"]["readOnly"], false);

        // Error cases
        assert_eq!(
            try_dispatch_wave3("planSafeQuery", &json!({})).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3(
                "planSafeQuery",
                &json!({ "sql": "SELECT 1", "maxRows": "not-a-number" })
            )
            .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3(
                "planSafeQuery",
                &json!({ "sql": "SELECT 1", "readOnly": "yes" })
            )
            .unwrap()["ok"],
            false
        );
    }

    #[test]
    fn parse_connection_url_validates_and_omits_password() {
        let res = try_dispatch_wave3(
            "parseConnectionUrl",
            &json!({
                "url": "postgres://alice:s3cr3t@localhost:5432/appdb?sslmode=require"
            }),
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        assert_eq!(res["profile"]["dialect"], "postgres");
        assert_eq!(res["profile"]["username"], "alice");
        assert_eq!(res["profile"]["hasPassword"], true);
        assert!(res["profile"].get("password").is_none());
        assert_eq!(res["profile"]["database"], "appdb");
        assert_eq!(res["validation"]["valid"], true);

        // Error cases
        assert_eq!(
            try_dispatch_wave3("parseConnectionUrl", &json!({})).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("parseConnectionUrl", &json!({ "url": "not-a-url" })).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3(
                "parseConnectionUrl",
                &json!({ "url": "ftp://example.com/db" })
            )
            .unwrap()["ok"],
            false
        );
    }

    #[test]
    fn scrub_connection_url_masks_credentials() {
        let res = try_dispatch_wave3(
            "scrubConnectionUrl",
            &json!({
                "url": "postgresql://admin:topsecret@db.internal:5432/prod?token=abc123"
            }),
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        let scrubbed = res["scrubbed"].as_str().unwrap();
        assert!(!scrubbed.contains("topsecret"));
        assert!(!scrubbed.contains("abc123"));
        assert!(scrubbed.contains("***"));

        // Error case: missing url
        assert_eq!(
            try_dispatch_wave3("scrubConnectionUrl", &json!({})).unwrap()["ok"],
            false
        );
    }

    #[test]
    fn list_git_worktrees_and_plan_prune_on_synthetic_repo() {
        let repo = make_temp_dir("oxe-wave3-wt");
        let dot_git = repo.join(".git");
        fs::create_dir_all(dot_git.join("worktrees").join("stale-wt")).unwrap();
        fs::write(dot_git.join("HEAD"), "ref: refs/heads/main\n").unwrap();

        // Point linked worktree to a non-existent directory so it is prunable.
        let missing_wt = repo.join("deleted-wt").join(".git");
        fs::write(
            dot_git.join("worktrees").join("stale-wt").join("gitdir"),
            format!("{}\n", missing_wt.display()),
        )
        .unwrap();
        fs::write(
            dot_git.join("worktrees").join("stale-wt").join("HEAD"),
            "ref: refs/heads/feat/stale\n",
        )
        .unwrap();

        let root_str = repo.to_string_lossy().to_string();

        let list_res = try_dispatch_wave3("listGitWorktrees", &json!({ "root": root_str })).unwrap();
        assert_eq!(list_res["ok"], true);
        let worktrees = list_res["worktrees"].as_array().unwrap();
        assert_eq!(worktrees.len(), 2);
        assert_eq!(worktrees[0]["name"], "main");
        assert_eq!(worktrees[0]["branch"], "main");
        assert_eq!(worktrees[1]["name"], "stale-wt");
        assert_eq!(worktrees[1]["isPrunable"], true);

        let prune_res =
            try_dispatch_wave3("planWorktreePrune", &json!({ "root": root_str })).unwrap();
        assert_eq!(prune_res["ok"], true);
        assert_eq!(prune_res["plan"]["totalWorktrees"], 2);
        assert_eq!(prune_res["plan"]["healthyCount"], 1);
        assert_eq!(prune_res["plan"]["prunable"].as_array().unwrap().len(), 1);
        assert_eq!(prune_res["plan"]["prunable"][0]["name"], "stale-wt");

        // Error cases
        assert_eq!(
            try_dispatch_wave3("listGitWorktrees", &json!({})).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("listGitWorktrees", &json!({ "root": "" })).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3(
                "listGitWorktrees",
                &json!({ "root": repo.join("does-not-exist").to_string_lossy() })
            )
            .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("planWorktreePrune", &json!({})).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("planWorktreePrune", &json!({ "root": "   " })).unwrap()["ok"],
            false
        );

        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn chunk_source_file_splits_rust_symbols_and_validates() {
        let src = "use std::fmt;\n\npub fn alpha() -> i32 {\n    1\n}\n\npub fn beta() -> i32 {\n    2\n}\n";
        let res = try_dispatch_wave3(
            "chunkSourceFile",
            &json!({
                "path": "src/lib.rs",
                "content": src,
                "maxChunkTokens": 256
            }),
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        let chunks = res["chunks"].as_array().unwrap();
        assert!(!chunks.is_empty());
        assert_eq!(chunks[0]["language"], "rust");

        // Error cases
        assert_eq!(
            try_dispatch_wave3("chunkSourceFile", &json!({ "path": "a.rs" })).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("chunkSourceFile", &json!({ "content": "fn x() {}" })).unwrap()
                ["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3(
                "chunkSourceFile",
                &json!({ "path": "a.rs", "content": "fn x() {}", "maxChunkTokens": -5 })
            )
            .unwrap()["ok"],
            false
        );
    }

    #[test]
    fn merge_three_way_handles_clean_and_conflicting_merges() {
        // Clean non-overlapping merge
        let clean = try_dispatch_wave3(
            "mergeThreeWay",
            &json!({
                "base": "line1\nline2\nline3\n",
                "ours": "line1-ours\nline2\nline3\n",
                "theirs": "line1\nline2\nline3-theirs\n"
            }),
        )
        .unwrap();
        assert_eq!(clean["ok"], true);
        assert_eq!(clean["hasConflicts"], false);
        assert_eq!(clean["conflictCount"], 0);
        assert_eq!(clean["merged"], "line1-ours\nline2\nline3-theirs\n");

        // Conflicting merge with markers (default)
        let conflict = try_dispatch_wave3(
            "mergeThreeWay",
            &json!({
                "base": "a\nb\nc\n",
                "ours": "a\nb-ours\nc\n",
                "theirs": "a\nb-theirs\nc\n",
                "strategy": "markers"
            }),
        )
        .unwrap();
        assert_eq!(conflict["ok"], true);
        assert_eq!(conflict["hasConflicts"], true);
        assert_eq!(conflict["conflictCount"], 1);
        assert!(conflict["merged"].as_str().unwrap().contains("<<<<<<<"));

        // Conflicting merge with strategy=ours / theirs / union
        let ours = try_dispatch_wave3(
            "mergeThreeWay",
            &json!({
                "base": "a\nb\nc\n",
                "ours": "a\nb-ours\nc\n",
                "theirs": "a\nb-theirs\nc\n",
                "strategy": "ours"
            }),
        )
        .unwrap();
        assert_eq!(ours["ok"], true);
        assert_eq!(ours["hasConflicts"], true);
        assert_eq!(ours["merged"], "a\nb-ours\nc\n");

        let theirs = try_dispatch_wave3(
            "mergeThreeWay",
            &json!({
                "base": "a\nb\nc\n",
                "ours": "a\nb-ours\nc\n",
                "theirs": "a\nb-theirs\nc\n",
                "strategy": "theirs"
            }),
        )
        .unwrap();
        assert_eq!(theirs["ok"], true);
        assert_eq!(theirs["merged"], "a\nb-theirs\nc\n");

        let union = try_dispatch_wave3(
            "mergeThreeWay",
            &json!({
                "base": "a\nb\nc\n",
                "ours": "a\nb-ours\nc\n",
                "theirs": "a\nb-theirs\nc\n",
                "strategy": "union"
            }),
        )
        .unwrap();
        assert_eq!(union["ok"], true);
        assert_eq!(union["merged"], "a\nb-ours\nb-theirs\nc\n");

        // Error cases
        assert_eq!(
            try_dispatch_wave3(
                "mergeThreeWay",
                &json!({ "base": "a", "ours": "b", "theirs": "c", "strategy": "unknown" })
            )
            .unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("mergeThreeWay", &json!({ "base": "a", "ours": "b" })).unwrap()
                ["ok"],
            false
        );
    }

    #[test]
    fn strip_ansi_log_strips_escapes_and_classifies_severity() {
        let warn = try_dispatch_wave3(
            "stripAnsiLog",
            &json!({
                "text": "\x1b[33mWARN\x1b[0m disk usage at 85%"
            }),
        )
        .unwrap();
        assert_eq!(warn["ok"], true);
        assert_eq!(warn["clean"], "WARN disk usage at 85%");
        assert_eq!(warn["severity"], "warn");

        let err = try_dispatch_wave3(
            "stripAnsiLog",
            &json!({
                "text": "\x1b[31mERROR\x1b[0m connection refused"
            }),
        )
        .unwrap();
        assert_eq!(err["ok"], true);
        assert_eq!(err["clean"], "ERROR connection refused");
        assert_eq!(err["severity"], "error");

        let stderr_default = try_dispatch_wave3(
            "stripAnsiLog",
            &json!({
                "text": "untagged stderr output",
                "isStderr": true
            }),
        )
        .unwrap();
        assert_eq!(stderr_default["ok"], true);
        assert_eq!(stderr_default["severity"], "error");

        // Error cases
        assert_eq!(
            try_dispatch_wave3("stripAnsiLog", &json!({})).unwrap()["ok"],
            false
        );
        assert_eq!(
            try_dispatch_wave3("stripAnsiLog", &json!({ "text": "ok", "isStderr": "yes" }))
                .unwrap()["ok"],
            false
        );
    }
}
