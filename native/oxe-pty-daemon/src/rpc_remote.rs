//! Remote Gateway daemon RPC dispatch helpers bridging `oxed-remote`
//! (`topic_router` and `delta_sync`) onto the local NDJSON daemon protocol.

use oxed_remote::delta_sync::{
    DeltaSyncConfig, DeltaSyncEngine, SyncMutation, SyncPacket, DEFAULT_MAX_LOG_ENTRIES,
};
use oxed_remote::topic_router::{is_valid_topic, topic_matches, SubscriberScope};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const DEFAULT_REMOTE_SNAPSHOT_THRESHOLD_RATIO: f64 = 0.7;

/// Dispatches Remote Gateway JSON RPC requests by `req_type`.
///
/// Returns `Some(json!({ "ok": true, ... }))` or `Some(json!({ "ok": false, "error": ... }))`
/// when `req_type` is a recognized Remote Gateway RPC, or `None` otherwise.
pub fn try_dispatch_remote(req_type: &str, req: &Value) -> Option<Value> {
    match req_type {
        "remoteTopicMatch" => Some(handle_remote_topic_match(req)),
        "remoteDeltaCompute" => Some(handle_remote_delta_compute(req)),
        "remoteRouteTopics" => Some(handle_remote_route_topics(req)),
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

fn optional_non_negative_f64(req: &Value, field: &str) -> Result<Option<f64>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v.as_f64().ok_or_else(|| {
                err_json(format!("Field '{field}' must be a finite non-negative number"))
            })?;
            if !n.is_finite() || n < 0.0 {
                return Err(err_json(format!(
                    "Field '{field}' must be a finite non-negative number"
                )));
            }
            Ok(Some(n))
        }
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
            err_json(format!("Field '{field}.{k}' must be a string value"))
        })?;
        map.insert(k.clone(), s.to_string());
    }
    Ok(map)
}

fn required_string_array(req: &Value, field: &str) -> Result<Vec<String>, Value> {
    let arr = req
        .get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| err_json(format!("Missing required array field: {field}")))?;
    let mut out = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let s = item
            .as_str()
            .ok_or_else(|| err_json(format!("{field}[{idx}] must be a string")))?;
        out.push(s.to_string());
    }
    Ok(out)
}

fn optional_string_array(req: &Value, field: &str) -> Result<Option<Vec<String>>, Value> {
    match req.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for (idx, item) in arr.iter().enumerate() {
                let s = item
                    .as_str()
                    .ok_or_else(|| err_json(format!("{field}[{idx}] must be a string")))?;
                out.push(s.to_string());
            }
            Ok(Some(out))
        }
        Some(_) => Err(err_json(format!("Field '{field}' must be an array of strings"))),
    }
}

fn handle_remote_topic_match(req: &Value) -> Value {
    let pattern = match required_str(req, "pattern") {
        Ok(p) => p,
        Err(e) => return e,
    };
    let topic = match required_str(req, "topic") {
        Ok(t) => t,
        Err(e) => return e,
    };

    let valid_topic = is_valid_topic(topic);
    let matched = topic_matches(pattern, topic);

    json!({
        "ok": true,
        "matched": matched,
        "validTopic": valid_topic,
    })
}

fn handle_remote_delta_compute(req: &Value) -> Value {
    let base = match required_string_map(req, "base") {
        Ok(m) => m,
        Err(e) => return e,
    };
    let current = match required_string_map(req, "current") {
        Ok(m) => m,
        Err(e) => return e,
    };
    let snapshot_threshold_ratio = match optional_non_negative_f64(req, "snapshotThresholdRatio") {
        Ok(Some(v)) => v,
        Ok(None) => DEFAULT_REMOTE_SNAPSHOT_THRESHOLD_RATIO,
        Err(e) => return e,
    };

    let max_log_entries = base
        .len()
        .saturating_add(current.len())
        .saturating_add(16)
        .max(DEFAULT_MAX_LOG_ENTRIES);

    let mut engine = DeltaSyncEngine::new(DeltaSyncConfig {
        max_log_entries,
        snapshot_threshold_ratio,
    });

    for (k, v) in &base {
        engine.upsert(k.clone(), v.as_bytes().to_vec());
    }
    let base_seq = engine.current_seq();

    for k in base.keys() {
        if !current.contains_key(k) {
            engine.delete(k);
        }
    }
    for (k, v) in &current {
        engine.upsert_if_changed(k.clone(), v.as_bytes().to_vec());
    }

    match engine.compute_sync(base_seq) {
        SyncPacket::Delta { mutations, .. } => {
            let serialized: Vec<Value> = mutations
                .into_iter()
                .map(|m| match m {
                    SyncMutation::Upsert { seq, key, value } => json!({
                        "op": "upsert",
                        "key": key,
                        "value": String::from_utf8_lossy(&value),
                        "seq": seq,
                    }),
                    SyncMutation::Delete { seq, key } => json!({
                        "op": "delete",
                        "key": key,
                        "seq": seq,
                    }),
                })
                .collect();
            let mutation_count = serialized.len();
            json!({
                "ok": true,
                "mode": "delta",
                "mutations": serialized,
                "mutationCount": mutation_count,
            })
        }
        SyncPacket::FullSnapshot { seq, state, .. } => {
            let serialized: Vec<Value> = state
                .into_iter()
                .map(|(key, value)| {
                    json!({
                        "op": "upsert",
                        "key": key,
                        "value": String::from_utf8_lossy(&value),
                        "seq": seq,
                    })
                })
                .collect();
            let mutation_count = serialized.len();
            json!({
                "ok": true,
                "mode": "snapshot",
                "mutations": serialized,
                "mutationCount": mutation_count,
            })
        }
    }
}

fn handle_remote_route_topics(req: &Value) -> Value {
    let subscriptions = match required_string_array(req, "subscriptions") {
        Ok(s) => s,
        Err(e) => return e,
    };
    let topic = match required_str(req, "topic") {
        Ok(t) => t,
        Err(e) => return e,
    };
    let allowed_prefixes = match optional_string_array(req, "allowedPrefixes") {
        Ok(p) => p,
        Err(e) => return e,
    };

    if !is_valid_topic(topic) {
        return err_json(format!("Invalid topic: '{topic}'"));
    }

    let scope = match allowed_prefixes {
        Some(prefixes) => SubscriberScope::with_topic_prefixes(prefixes),
        None => SubscriberScope::allow_all(),
    };

    if !scope.allows(topic, None) {
        return json!({
            "ok": true,
            "matchedSubscriptions": Vec::<String>::new(),
            "filteredByAcl": true,
        });
    }

    let matched_subscriptions: Vec<String> = subscriptions
        .into_iter()
        .filter(|pattern| topic_matches(pattern, topic))
        .collect();

    json!({
        "ok": true,
        "matchedSubscriptions": matched_subscriptions,
        "filteredByAcl": false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_rpc_returns_none() {
        assert!(try_dispatch_remote("notARemoteRpc", &json!({})).is_none());
    }

    #[test]
    fn remote_topic_match_handles_exact_wildcards_and_invalid_topics() {
        let exact = try_dispatch_remote(
            "remoteTopicMatch",
            &json!({
                "pattern": "workspace:w1",
                "topic": "workspace:w1",
            }),
        )
        .unwrap();
        assert_eq!(exact["ok"], true);
        assert_eq!(exact["matched"], true);
        assert_eq!(exact["validTopic"], true);

        let wildcard = try_dispatch_remote(
            "remoteTopicMatch",
            &json!({
                "pattern": "thread:*:events",
                "topic": "thread:t42:events",
            }),
        )
        .unwrap();
        assert_eq!(wildcard["ok"], true);
        assert_eq!(wildcard["matched"], true);
        assert_eq!(wildcard["validTopic"], true);

        let mismatch = try_dispatch_remote(
            "remoteTopicMatch",
            &json!({
                "pattern": "workspace:*",
                "topic": "thread:t42:events",
            }),
        )
        .unwrap();
        assert_eq!(mismatch["ok"], true);
        assert_eq!(mismatch["matched"], false);
        assert_eq!(mismatch["validTopic"], true);

        let invalid_topic = try_dispatch_remote(
            "remoteTopicMatch",
            &json!({
                "pattern": "workspace:*",
                "topic": "workspace:*",
            }),
        )
        .unwrap();
        assert_eq!(invalid_topic["ok"], true);
        assert_eq!(invalid_topic["matched"], false);
        assert_eq!(invalid_topic["validTopic"], false);
    }

    #[test]
    fn remote_topic_match_validates_required_fields() {
        let missing_pattern = try_dispatch_remote(
            "remoteTopicMatch",
            &json!({
                "topic": "workspace:w1",
            }),
        )
        .unwrap();
        assert_eq!(missing_pattern["ok"], false);
        assert!(missing_pattern["error"]
            .as_str()
            .unwrap()
            .contains("pattern"));

        let missing_topic = try_dispatch_remote(
            "remoteTopicMatch",
            &json!({
                "pattern": "workspace:*",
            }),
        )
        .unwrap();
        assert_eq!(missing_topic["ok"], false);
        assert!(missing_topic["error"].as_str().unwrap().contains("topic"));
    }

    #[test]
    fn remote_delta_compute_emits_delta_for_small_changes() {
        let res = try_dispatch_remote(
            "remoteDeltaCompute",
            &json!({
                "base": {
                    "k1": "v1",
                    "k2": "v2",
                    "k3": "v3",
                    "k4": "v4",
                    "k5": "v5",
                },
                "current": {
                    "k1": "v1",
                    "k2": "v2-updated",
                    "k3": "v3",
                    "k4": "v4",
                    "k6": "v6",
                },
            }),
        )
        .unwrap();

        assert_eq!(res["ok"], true);
        assert_eq!(res["mode"], "delta");
        assert_eq!(res["mutationCount"], 3);

        let mutations = res["mutations"].as_array().unwrap();
        assert_eq!(mutations.len(), 3);
        assert!(mutations
            .iter()
            .any(|m| m["op"] == "delete" && m["key"] == "k5"));
        assert!(mutations
            .iter()
            .any(|m| m["op"] == "upsert" && m["key"] == "k2" && m["value"] == "v2-updated"));
        assert!(mutations
            .iter()
            .any(|m| m["op"] == "upsert" && m["key"] == "k6" && m["value"] == "v6"));
    }

    #[test]
    fn remote_delta_compute_emits_empty_delta_when_identical() {
        let res = try_dispatch_remote(
            "remoteDeltaCompute",
            &json!({
                "base": { "a": "1", "b": "2" },
                "current": { "a": "1", "b": "2" },
            }),
        )
        .unwrap();

        assert_eq!(res["ok"], true);
        assert_eq!(res["mode"], "delta");
        assert_eq!(res["mutationCount"], 0);
        assert!(res["mutations"].as_array().unwrap().is_empty());
    }

    #[test]
    fn remote_delta_compute_falls_back_to_snapshot_above_threshold() {
        let res = try_dispatch_remote(
            "remoteDeltaCompute",
            &json!({
                "base": {
                    "k1": "v1",
                    "k2": "v2",
                    "k3": "v3",
                    "k4": "v4",
                },
                "current": {
                    "k1": "n1",
                    "k2": "n2",
                    "k3": "n3",
                    "k4": "v4",
                },
                "snapshotThresholdRatio": 0.7,
            }),
        )
        .unwrap();

        // 3 changed / 4 total = 0.75 > 0.7 -> snapshot fallback
        assert_eq!(res["ok"], true);
        assert_eq!(res["mode"], "snapshot");
        assert_eq!(res["mutationCount"], 4);
        let mutations = res["mutations"].as_array().unwrap();
        assert_eq!(mutations.len(), 4);
        assert!(mutations.iter().all(|m| m["op"] == "upsert"));
    }

    #[test]
    fn remote_delta_compute_rejects_invalid_inputs() {
        let missing_base = try_dispatch_remote(
            "remoteDeltaCompute",
            &json!({ "current": {} }),
        )
        .unwrap();
        assert_eq!(missing_base["ok"], false);

        let non_string_val = try_dispatch_remote(
            "remoteDeltaCompute",
            &json!({
                "base": { "k1": 123 },
                "current": {},
            }),
        )
        .unwrap();
        assert_eq!(non_string_val["ok"], false);

        let negative_ratio = try_dispatch_remote(
            "remoteDeltaCompute",
            &json!({
                "base": {},
                "current": {},
                "snapshotThresholdRatio": -0.5,
            }),
        )
        .unwrap();
        assert_eq!(negative_ratio["ok"], false);
    }

    #[test]
    fn remote_route_topics_matches_and_enforces_acl_prefixes() {
        let unrestricted = try_dispatch_remote(
            "remoteRouteTopics",
            &json!({
                "subscriptions": ["workspace:*", "workspace:w1:git", "thread:*:events"],
                "topic": "workspace:w1:git",
            }),
        )
        .unwrap();
        assert_eq!(unrestricted["ok"], true);
        assert_eq!(unrestricted["filteredByAcl"], false);
        assert_eq!(
            unrestricted["matchedSubscriptions"],
            json!(["workspace:*", "workspace:w1:git"])
        );

        let acl_allowed = try_dispatch_remote(
            "remoteRouteTopics",
            &json!({
                "subscriptions": ["workspace:*", "thread:*:events"],
                "topic": "workspace:w1:git",
                "allowedPrefixes": ["workspace:w1"],
            }),
        )
        .unwrap();
        assert_eq!(acl_allowed["ok"], true);
        assert_eq!(acl_allowed["filteredByAcl"], false);
        assert_eq!(acl_allowed["matchedSubscriptions"], json!(["workspace:*"]));

        let acl_blocked = try_dispatch_remote(
            "remoteRouteTopics",
            &json!({
                "subscriptions": ["workspace:*", "workspace:w2:git"],
                "topic": "workspace:w2:git",
                "allowedPrefixes": ["workspace:w1"],
            }),
        )
        .unwrap();
        assert_eq!(acl_blocked["ok"], true);
        assert_eq!(acl_blocked["filteredByAcl"], true);
        assert_eq!(acl_blocked["matchedSubscriptions"], json!([]));
    }

    #[test]
    fn remote_route_topics_rejects_invalid_topic_and_bad_args() {
        let invalid_topic = try_dispatch_remote(
            "remoteRouteTopics",
            &json!({
                "subscriptions": ["workspace:*"],
                "topic": "workspace:*",
            }),
        )
        .unwrap();
        assert_eq!(invalid_topic["ok"], false);
        assert!(invalid_topic["error"]
            .as_str()
            .unwrap()
            .contains("Invalid topic"));

        let bad_subs = try_dispatch_remote(
            "remoteRouteTopics",
            &json!({
                "subscriptions": ["workspace:*", 42],
                "topic": "workspace:w1",
            }),
        )
        .unwrap();
        assert_eq!(bad_subs["ok"], false);

        let bad_acl = try_dispatch_remote(
            "remoteRouteTopics",
            &json!({
                "subscriptions": ["workspace:*"],
                "topic": "workspace:w1",
                "allowedPrefixes": "workspace:w1",
            }),
        )
        .unwrap();
        assert_eq!(bad_acl["ok"], false);
    }
}
