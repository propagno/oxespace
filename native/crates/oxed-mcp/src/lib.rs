//! Native Model Context Protocol (MCP) JSON-RPC 2.0 engine (`oxed-mcp`).
//! Provides zero-copy `Content-Length` + NDJSON stream framing, strict JSON-RPC 2.0
//! codec/correlation tracking, multi-server tool routing, deterministic tool validation,
//! resource URI templates & prompt rendering, and capability negotiation + server lifecycle FSM.

pub mod capabilities;
pub mod framing;
pub mod jsonrpc_codec;
pub mod registry;
pub mod resources;
pub mod tool_router;

pub use capabilities::{
    negotiate_capabilities, CapabilityError, ClientCapabilities, LifecycleTransition,
    NegotiatedFeatures, NegotiatedSession, PermissionDecision, ProtocolVersion, ServerCapabilities,
    ServerLifecycleFsm, ServerStatus, ToolPermissionMatrix,
};
pub use framing::{encode_content_length_frame, parse_mcp_frames};
pub use jsonrpc_codec::{
    decode_jsonrpc_message, encode_error, encode_notification, encode_request, encode_response,
    ExpiredCall, JsonRpcError, JsonRpcId, JsonRpcMessage, JsonRpcNotification, JsonRpcRequest,
    JsonRpcResponse, JsonRpcSingle, PendingCall, PendingCallTracker, ProgressToken, ProgressUpdate,
    TrackerError, ERR_INTERNAL_ERROR, ERR_INVALID_PARAMS, ERR_INVALID_REQUEST,
    ERR_METHOD_NOT_FOUND, ERR_PARSE_ERROR, JSONRPC_VERSION,
};
pub use registry::{validate_mcp_tool_call, McpToolDescriptor, McpToolRegistry};
pub use resources::{
    render_prompt_template, PromptArgument, PromptEscapeMode, PromptTemplate, RenderedPrompt,
    ResourceError, ResourceGuardrails, ResourceMatch, ResourceRegistry, ResourceTemplate,
    DEFAULT_MAX_RESOURCE_BYTES, DEFAULT_MAX_SUBSCRIPTIONS_PER_CLIENT,
};
pub use tool_router::{
    canonical_tool_name, parse_canonical_name, CallPermit, CircuitBreakerConfig, CircuitState,
    McpToolRouter, ResolvedRoute, RouteError, RoutedTool, ServerHealthSnapshot, ServerRegistration,
    ToolFilter, CANONICAL_SEPARATOR,
};
