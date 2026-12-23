//! Strict JSON-RPC 2.0 encoder/decoder (single + batch) and in-flight request
//! correlation table with deadline reaping and MCP progress-token routing (`oxed-mcp`).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fmt;

/// Required JSON-RPC protocol version string.
pub const JSONRPC_VERSION: &str = "2.0";

/// Standard JSON-RPC 2.0 error codes.
pub const ERR_PARSE_ERROR: i64 = -32700;
pub const ERR_INVALID_REQUEST: i64 = -32600;
pub const ERR_METHOD_NOT_FOUND: i64 = -32601;
pub const ERR_INVALID_PARAMS: i64 = -32602;
pub const ERR_INTERNAL_ERROR: i64 = -32603;

/// JSON-RPC 2.0 request/response identifier (integer or string).
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(untagged)]
pub enum JsonRpcId {
    Number(i64),
    String(String),
}

impl JsonRpcId {
    pub fn to_value(&self) -> Value {
        match self {
            Self::Number(n) => Value::from(*n),
            Self::String(s) => Value::from(s.as_str()),
        }
    }

    pub fn from_value(value: &Value) -> Result<Self, JsonRpcError> {
        match value {
            Value::Number(n) => n.as_i64().map(Self::Number).ok_or_else(|| {
                JsonRpcError::invalid_request("JSON-RPC 'id' number must be a 64-bit integer")
            }),
            Value::String(s) => Ok(Self::String(s.clone())),
            _ => Err(JsonRpcError::invalid_request(
                "JSON-RPC 'id' must be a string or integer",
            )),
        }
    }
}

impl From<i64> for JsonRpcId {
    fn from(value: i64) -> Self {
        Self::Number(value)
    }
}

impl From<i32> for JsonRpcId {
    fn from(value: i32) -> Self {
        Self::Number(i64::from(value))
    }
}

impl From<String> for JsonRpcId {
    fn from(value: String) -> Self {
        Self::String(value)
    }
}

impl From<&str> for JsonRpcId {
    fn from(value: &str) -> Self {
        Self::String(value.to_string())
    }
}

impl fmt::Display for JsonRpcId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Number(n) => write!(f, "{n}"),
            Self::String(s) => write!(f, "{s}"),
        }
    }
}

/// Standard JSON-RPC 2.0 error object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl JsonRpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn with_data(code: i64, message: impl Into<String>, data: Value) -> Self {
        Self {
            code,
            message: message.into(),
            data: Some(data),
        }
    }

    pub fn parse_error(detail: impl Into<String>) -> Self {
        Self::new(ERR_PARSE_ERROR, detail)
    }

    pub fn invalid_request(detail: impl Into<String>) -> Self {
        Self::new(ERR_INVALID_REQUEST, detail)
    }

    pub fn method_not_found(method: impl Into<String>) -> Self {
        Self::new(
            ERR_METHOD_NOT_FOUND,
            format!("method not found: {}", method.into()),
        )
    }

    pub fn invalid_params(detail: impl Into<String>) -> Self {
        Self::new(ERR_INVALID_PARAMS, detail)
    }

    pub fn internal_error(detail: impl Into<String>) -> Self {
        Self::new(ERR_INTERNAL_ERROR, detail)
    }
}

impl fmt::Display for JsonRpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "JSON-RPC error {}: {}", self.code, self.message)
    }
}

impl std::error::Error for JsonRpcError {}

/// Decoded JSON-RPC 2.0 request (has `id` and `method`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcRequest {
    pub id: JsonRpcId,
    pub method: String,
    pub params: Option<Value>,
}

/// Decoded JSON-RPC 2.0 notification (has `method`, no `id`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcNotification {
    pub method: String,
    pub params: Option<Value>,
}

/// Decoded JSON-RPC 2.0 response (either `result` or `error`, never both).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JsonRpcResponse {
    pub id: Option<JsonRpcId>,
    pub result: Option<Value>,
    pub error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    pub fn is_success(&self) -> bool {
        self.result.is_some() && self.error.is_none()
    }

    pub fn is_error(&self) -> bool {
        self.error.is_some()
    }
}

/// A single decoded JSON-RPC 2.0 message.
#[derive(Debug, Clone, PartialEq)]
pub enum JsonRpcSingle {
    Request(JsonRpcRequest),
    Notification(JsonRpcNotification),
    Response(JsonRpcResponse),
}

/// Top-level decoded JSON-RPC 2.0 payload: either a single message or a non-empty batch.
#[derive(Debug, Clone, PartialEq)]
pub enum JsonRpcMessage {
    Single(JsonRpcSingle),
    Batch(Vec<Result<JsonRpcSingle, JsonRpcError>>),
}

/// Strictly decodes a raw JSON string into a [`JsonRpcMessage`] (single or batch).
///
/// Enforces JSON-RPC 2.0 rules:
/// - Malformed JSON returns `ERR_PARSE_ERROR` (`-32700`).
/// - Non-object/non-array payloads and empty batch arrays `[]` return `ERR_INVALID_REQUEST` (`-32600`).
/// - Each message must declare `"jsonrpc": "2.0"`.
/// - Requests/notifications require a non-empty string `"method"` and optional structured `"params"` (array or object).
/// - Responses must have `"id"` and exactly one of `"result"` or `"error"`.
pub fn decode_jsonrpc_message(raw: &str) -> Result<JsonRpcMessage, JsonRpcError> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|err| JsonRpcError::parse_error(format!("invalid JSON: {err}")))?;

    match value {
        Value::Object(map) => Ok(JsonRpcMessage::Single(decode_single_object(&map)?)),
        Value::Array(items) => {
            if items.is_empty() {
                return Err(JsonRpcError::invalid_request(
                    "JSON-RPC batch array must not be empty",
                ));
            }
            let decoded = items
                .iter()
                .map(|item| match item {
                    Value::Object(map) => decode_single_object(map),
                    _ => Err(JsonRpcError::invalid_request(
                        "batch item must be a JSON object",
                    )),
                })
                .collect();
            Ok(JsonRpcMessage::Batch(decoded))
        }
        _ => Err(JsonRpcError::invalid_request(
            "JSON-RPC payload must be an object or non-empty array",
        )),
    }
}

fn decode_single_object(obj: &Map<String, Value>) -> Result<JsonRpcSingle, JsonRpcError> {
    match obj.get("jsonrpc").and_then(Value::as_str) {
        Some(JSONRPC_VERSION) => {}
        _ => {
            return Err(JsonRpcError::invalid_request(
                "missing or invalid 'jsonrpc' field (expected \"2.0\")",
            ));
        }
    }

    let has_method = obj.contains_key("method");
    let has_result = obj.contains_key("result");
    let has_error = obj.contains_key("error");

    if has_method && (has_result || has_error) {
        return Err(JsonRpcError::invalid_request(
            "message cannot contain both 'method' and 'result'/'error'",
        ));
    }

    if has_method {
        let method = obj
            .get("method")
            .and_then(Value::as_str)
            .filter(|m| !m.trim().is_empty())
            .ok_or_else(|| {
                JsonRpcError::invalid_request("'method' must be a non-empty string")
            })?
            .to_string();

        let params = match obj.get("params") {
            None => None,
            Some(v @ Value::Array(_)) | Some(v @ Value::Object(_)) => Some(v.clone()),
            Some(_) => {
                return Err(JsonRpcError::invalid_params(
                    "'params' must be an array or object when present",
                ));
            }
        };

        if let Some(id_val) = obj.get("id") {
            if id_val.is_null() {
                return Err(JsonRpcError::invalid_request(
                    "request 'id' must not be null",
                ));
            }
            let id = JsonRpcId::from_value(id_val)?;
            Ok(JsonRpcSingle::Request(JsonRpcRequest {
                id,
                method,
                params,
            }))
        } else {
            Ok(JsonRpcSingle::Notification(JsonRpcNotification {
                method,
                params,
            }))
        }
    } else if has_result || has_error {
        if has_result && has_error {
            return Err(JsonRpcError::invalid_request(
                "response cannot contain both 'result' and 'error'",
            ));
        }
        let id_val = obj.get("id").ok_or_else(|| {
            JsonRpcError::invalid_request("response must include an 'id' field")
        })?;

        if has_result {
            if id_val.is_null() {
                return Err(JsonRpcError::invalid_request(
                    "success response 'id' must not be null",
                ));
            }
            let id = JsonRpcId::from_value(id_val)?;
            let result = obj.get("result").cloned();
            Ok(JsonRpcSingle::Response(JsonRpcResponse {
                id: Some(id),
                result,
                error: None,
            }))
        } else {
            let id = if id_val.is_null() {
                None
            } else {
                Some(JsonRpcId::from_value(id_val)?)
            };
            let err_obj = obj
                .get("error")
                .and_then(Value::as_object)
                .ok_or_else(|| {
                    JsonRpcError::invalid_request("response 'error' must be a JSON object")
                })?;
            let code = err_obj
                .get("code")
                .and_then(Value::as_i64)
                .ok_or_else(|| {
                    JsonRpcError::invalid_request("error object must contain integer 'code'")
                })?;
            let message = err_obj
                .get("message")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    JsonRpcError::invalid_request("error object must contain string 'message'")
                })?
                .to_string();
            let data = err_obj.get("data").cloned();
            Ok(JsonRpcSingle::Response(JsonRpcResponse {
                id,
                result: None,
                error: Some(JsonRpcError {
                    code,
                    message,
                    data,
                }),
            }))
        }
    } else {
        Err(JsonRpcError::invalid_request(
            "message must contain 'method', 'result', or 'error'",
        ))
    }
}

/// Encodes a JSON-RPC 2.0 request object.
pub fn encode_request(id: JsonRpcId, method: &str, params: Option<Value>) -> Value {
    let mut obj = Map::new();
    obj.insert("jsonrpc".to_string(), Value::from(JSONRPC_VERSION));
    obj.insert("id".to_string(), id.to_value());
    obj.insert("method".to_string(), Value::from(method));
    if let Some(p) = params {
        obj.insert("params".to_string(), p);
    }
    Value::Object(obj)
}

/// Encodes a JSON-RPC 2.0 success response object.
pub fn encode_response(id: JsonRpcId, result: Value) -> Value {
    let mut obj = Map::new();
    obj.insert("jsonrpc".to_string(), Value::from(JSONRPC_VERSION));
    obj.insert("id".to_string(), id.to_value());
    obj.insert("result".to_string(), result);
    Value::Object(obj)
}

/// Encodes a JSON-RPC 2.0 error response object (`id: None` serializes as `null`).
pub fn encode_error(id: Option<JsonRpcId>, error: JsonRpcError) -> Value {
    let mut err_obj = Map::new();
    err_obj.insert("code".to_string(), Value::from(error.code));
    err_obj.insert("message".to_string(), Value::from(error.message));
    if let Some(data) = error.data {
        err_obj.insert("data".to_string(), data);
    }

    let mut obj = Map::new();
    obj.insert("jsonrpc".to_string(), Value::from(JSONRPC_VERSION));
    obj.insert(
        "id".to_string(),
        id.map_or(Value::Null, |rpc_id| rpc_id.to_value()),
    );
    obj.insert("error".to_string(), Value::Object(err_obj));
    Value::Object(obj)
}

/// Encodes a JSON-RPC 2.0 notification object (no `id`).
pub fn encode_notification(method: &str, params: Option<Value>) -> Value {
    let mut obj = Map::new();
    obj.insert("jsonrpc".to_string(), Value::from(JSONRPC_VERSION));
    obj.insert("method".to_string(), Value::from(method));
    if let Some(p) = params {
        obj.insert("params".to_string(), p);
    }
    Value::Object(obj)
}

/// MCP progress token identifying an in-flight call's progress stream.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ProgressToken {
    Number(i64),
    String(String),
}

impl ProgressToken {
    pub fn from_value(value: &Value) -> Option<Self> {
        match value {
            Value::Number(n) => n.as_i64().map(Self::Number),
            Value::String(s) if !s.is_empty() => Some(Self::String(s.clone())),
            _ => None,
        }
    }
}

impl From<i64> for ProgressToken {
    fn from(value: i64) -> Self {
        Self::Number(value)
    }
}

impl From<String> for ProgressToken {
    fn from(value: String) -> Self {
        Self::String(value)
    }
}

impl From<&str> for ProgressToken {
    fn from(value: &str) -> Self {
        Self::String(value.to_string())
    }
}

/// Parsed MCP `notifications/progress` update routed to an in-flight call.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProgressUpdate {
    pub progress_token: ProgressToken,
    pub progress: f64,
    pub total: Option<f64>,
    pub message: Option<String>,
}

/// An in-flight JSON-RPC call tracked by [`PendingCallTracker`].
#[derive(Debug, Clone, PartialEq)]
pub struct PendingCall {
    pub id: JsonRpcId,
    pub method: String,
    pub deadline_ms: u64,
    pub progress_token: Option<ProgressToken>,
    pub last_progress: Option<ProgressUpdate>,
}

/// Record emitted when a tracked call exceeds its deadline during [`PendingCallTracker::reap_expired`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpiredCall {
    pub id: JsonRpcId,
    pub method: String,
    pub deadline_ms: u64,
    pub expired_at_ms: u64,
}

/// Error returned when registering a duplicate call ID or progress token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrackerError {
    DuplicateRequestId(JsonRpcId),
    DuplicateProgressToken(ProgressToken),
}

impl fmt::Display for TrackerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DuplicateRequestId(id) => write!(f, "duplicate pending request id '{id}'"),
            Self::DuplicateProgressToken(tok) => {
                write!(f, "duplicate active progress token '{tok:?}'")
            }
        }
    }
}

impl std::error::Error for TrackerError {}

/// In-flight JSON-RPC 2.0 request correlation table supporting deadline reaping
/// and MCP progress-token notification routing.
#[derive(Debug, Default)]
pub struct PendingCallTracker {
    pending: HashMap<JsonRpcId, PendingCall>,
    progress_index: HashMap<ProgressToken, JsonRpcId>,
}

impl PendingCallTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers an in-flight request with a deadline timestamp (ms).
    pub fn register(
        &mut self,
        id: JsonRpcId,
        method: impl Into<String>,
        deadline_ms: u64,
    ) -> Result<(), TrackerError> {
        if self.pending.contains_key(&id) {
            return Err(TrackerError::DuplicateRequestId(id));
        }
        self.pending.insert(
            id.clone(),
            PendingCall {
                id,
                method: method.into(),
                deadline_ms,
                progress_token: None,
                last_progress: None,
            },
        );
        Ok(())
    }

    /// Registers an in-flight request bound to an MCP [`ProgressToken`] for progress routing.
    pub fn register_with_progress(
        &mut self,
        id: JsonRpcId,
        method: impl Into<String>,
        deadline_ms: u64,
        progress_token: ProgressToken,
    ) -> Result<(), TrackerError> {
        if self.pending.contains_key(&id) {
            return Err(TrackerError::DuplicateRequestId(id));
        }
        if self.progress_index.contains_key(&progress_token) {
            return Err(TrackerError::DuplicateProgressToken(progress_token));
        }
        self.progress_index
            .insert(progress_token.clone(), id.clone());
        self.pending.insert(
            id.clone(),
            PendingCall {
                id,
                method: method.into(),
                deadline_ms,
                progress_token: Some(progress_token),
                last_progress: None,
            },
        );
        Ok(())
    }

    /// Completes and removes an in-flight request by ID, cleaning up any progress token binding.
    pub fn complete(&mut self, id: &JsonRpcId) -> Option<PendingCall> {
        let call = self.pending.remove(id)?;
        if let Some(tok) = &call.progress_token {
            self.progress_index.remove(tok);
        }
        Some(call)
    }

    /// Reaps all pending calls whose `deadline_ms <= now_ms`, returning them sorted by `(deadline_ms, id)`.
    pub fn reap_expired(&mut self, now_ms: u64) -> Vec<ExpiredCall> {
        let expired_ids: Vec<JsonRpcId> = self
            .pending
            .iter()
            .filter_map(|(id, call)| {
                if now_ms >= call.deadline_ms {
                    Some(id.clone())
                } else {
                    None
                }
            })
            .collect();

        let mut expired = Vec::with_capacity(expired_ids.len());
        for id in expired_ids {
            if let Some(call) = self.complete(&id) {
                expired.push(ExpiredCall {
                    id: call.id,
                    method: call.method,
                    deadline_ms: call.deadline_ms,
                    expired_at_ms: now_ms,
                });
            }
        }
        expired.sort_by(|a, b| a.deadline_ms.cmp(&b.deadline_ms).then_with(|| a.id.cmp(&b.id)));
        expired
    }

    /// Routes a [`ProgressUpdate`] to its owning pending call, updating `last_progress`
    /// and returning the correlated [`JsonRpcId`].
    pub fn route_progress(&mut self, update: ProgressUpdate) -> Option<JsonRpcId> {
        let request_id = self.progress_index.get(&update.progress_token)?.clone();
        let call = self.pending.get_mut(&request_id)?;
        call.last_progress = Some(update);
        Some(request_id)
    }

    /// Parses an MCP `notifications/progress` notification and routes it to the owning request ID.
    pub fn route_progress_notification(
        &mut self,
        notification: &JsonRpcNotification,
    ) -> Option<JsonRpcId> {
        if notification.method != "notifications/progress" {
            return None;
        }
        let params = notification.params.as_ref()?.as_object()?;
        let progress_token = ProgressToken::from_value(params.get("progressToken")?)?;
        let progress = params.get("progress")?.as_f64()?;
        let total = params.get("total").and_then(Value::as_f64);
        let message = params
            .get("message")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        self.route_progress(ProgressUpdate {
            progress_token,
            progress,
            total,
            message,
        })
    }

    pub fn get(&self, id: &JsonRpcId) -> Option<&PendingCall> {
        self.pending.get(id)
    }

    pub fn len(&self) -> usize {
        self.pending.len()
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn encodes_and_decodes_single_request_response_error_and_notification() {
        let req_val = encode_request(
            JsonRpcId::from(1),
            "tools/call",
            Some(json!({ "name": "search" })),
        );
        let decoded_req = decode_jsonrpc_message(&req_val.to_string()).unwrap();
        assert_eq!(
            decoded_req,
            JsonRpcMessage::Single(JsonRpcSingle::Request(JsonRpcRequest {
                id: JsonRpcId::Number(1),
                method: "tools/call".to_string(),
                params: Some(json!({ "name": "search" })),
            }))
        );

        let resp_val = encode_response(JsonRpcId::from("req-2"), json!({ "ok": true }));
        let decoded_resp = decode_jsonrpc_message(&resp_val.to_string()).unwrap();
        match decoded_resp {
            JsonRpcMessage::Single(JsonRpcSingle::Response(r)) => {
                assert!(r.is_success());
                assert!(!r.is_error());
                assert_eq!(r.id, Some(JsonRpcId::String("req-2".to_string())));
                assert_eq!(r.result, Some(json!({ "ok": true })));
            }
            other => panic!("unexpected decoded response: {other:?}"),
        }

        let err_val = encode_error(
            None,
            JsonRpcError::with_data(ERR_INVALID_PARAMS, "missing query", json!({ "field": "query" })),
        );
        let decoded_err = decode_jsonrpc_message(&err_val.to_string()).unwrap();
        match decoded_err {
            JsonRpcMessage::Single(JsonRpcSingle::Response(r)) => {
                assert!(r.is_error());
                assert_eq!(r.id, None);
                let err = r.error.unwrap();
                assert_eq!(err.code, ERR_INVALID_PARAMS);
                assert_eq!(err.data, Some(json!({ "field": "query" })));
            }
            other => panic!("unexpected decoded error: {other:?}"),
        }

        let notif_val = encode_notification("notifications/initialized", None);
        let decoded_notif = decode_jsonrpc_message(&notif_val.to_string()).unwrap();
        assert_eq!(
            decoded_notif,
            JsonRpcMessage::Single(JsonRpcSingle::Notification(JsonRpcNotification {
                method: "notifications/initialized".to_string(),
                params: None,
            }))
        );
    }

    #[test]
    fn validates_strict_jsonrpc_errors_and_mixed_batches() {
        // Malformed JSON -> -32700 Parse error
        let parse_err = decode_jsonrpc_message("{not json").unwrap_err();
        assert_eq!(parse_err.code, ERR_PARSE_ERROR);

        // Empty batch -> -32600 Invalid Request
        let empty_batch_err = decode_jsonrpc_message("[]").unwrap_err();
        assert_eq!(empty_batch_err.code, ERR_INVALID_REQUEST);

        // Wrong version -> -32600 Invalid Request
        let bad_ver = decode_jsonrpc_message(r#"{"jsonrpc":"1.0","id":1,"method":"ping"}"#).unwrap_err();
        assert_eq!(bad_ver.code, ERR_INVALID_REQUEST);

        // Scalar params -> -32602 Invalid params
        let bad_params = decode_jsonrpc_message(r#"{"jsonrpc":"2.0","id":1,"method":"ping","params":42}"#).unwrap_err();
        assert_eq!(bad_params.code, ERR_INVALID_PARAMS);

        // Response containing both result and error -> -32600
        let both = decode_jsonrpc_message(
            r#"{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":-32603,"message":"boom"}}"#,
        )
        .unwrap_err();
        assert_eq!(both.code, ERR_INVALID_REQUEST);

        // Mixed batch preserves valid entries alongside per-item errors
        let batch_raw = json!([
            encode_request(JsonRpcId::from(10), "tools/list", None),
            { "jsonrpc": "2.0", "id": null, "method": "bad_null_id" },
            encode_notification("notifications/progress", Some(json!({ "progressToken": "p1", "progress": 50 }))),
            123
        ])
        .to_string();

        match decode_jsonrpc_message(&batch_raw).unwrap() {
            JsonRpcMessage::Batch(items) => {
                assert_eq!(items.len(), 4);
                assert!(matches!(items[0], Ok(JsonRpcSingle::Request(_))));
                assert_eq!(items[1].as_ref().unwrap_err().code, ERR_INVALID_REQUEST);
                assert!(matches!(items[2], Ok(JsonRpcSingle::Notification(_))));
                assert_eq!(items[3].as_ref().unwrap_err().code, ERR_INVALID_REQUEST);
            }
            other => panic!("expected batch, got {other:?}"),
        }
    }

    #[test]
    fn tracks_pending_calls_reaps_expired_and_routes_progress_tokens() {
        let mut tracker = PendingCallTracker::new();
        tracker
            .register(JsonRpcId::from(1), "tools/list", 1_000)
            .unwrap();
        tracker
            .register_with_progress(
                JsonRpcId::from("call-2"),
                "tools/call",
                2_000,
                ProgressToken::from("tok-2"),
            )
            .unwrap();
        tracker
            .register(JsonRpcId::from(3), "resources/read", 1_500)
            .unwrap();

        // Duplicate ID rejected
        assert_eq!(
            tracker
                .register(JsonRpcId::from(1), "dup", 3_000)
                .unwrap_err(),
            TrackerError::DuplicateRequestId(JsonRpcId::from(1))
        );

        // Route progress notification to call-2
        let notif = JsonRpcNotification {
            method: "notifications/progress".to_string(),
            params: Some(json!({
                "progressToken": "tok-2",
                "progress": 42.0,
                "total": 100.0,
                "message": "indexing"
            })),
        };
        let routed_id = tracker.route_progress_notification(&notif);
        assert_eq!(routed_id, Some(JsonRpcId::from("call-2")));
        let call2 = tracker.get(&JsonRpcId::from("call-2")).unwrap();
        assert_eq!(call2.last_progress.as_ref().unwrap().progress, 42.0);
        assert_eq!(
            call2.last_progress.as_ref().unwrap().message.as_deref(),
            Some("indexing")
        );

        // Reap at t=1500 expires calls 1 (deadline 1000) and 3 (deadline 1500), keeps call-2
        let expired = tracker.reap_expired(1_500);
        assert_eq!(expired.len(), 2);
        assert_eq!(expired[0].id, JsonRpcId::from(1));
        assert_eq!(expired[1].id, JsonRpcId::from(3));
        assert_eq!(tracker.len(), 1);

        // Complete call-2 and verify its progress token is cleaned up
        let completed = tracker.complete(&JsonRpcId::from("call-2")).unwrap();
        assert_eq!(completed.method, "tools/call");
        assert!(tracker.is_empty());
        assert_eq!(tracker.route_progress_notification(&notif), None);
    }
}
