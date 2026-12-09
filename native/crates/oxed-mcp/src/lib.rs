//! Native Model Context Protocol (MCP) JSON-RPC 2.0 engine (`oxed-mcp`).
//! Provides zero-copy `Content-Length` + NDJSON stream framing and deterministic tool argument validation.

pub mod framing;
pub mod registry;

pub use framing::{encode_content_length_frame, parse_mcp_frames};
pub use registry::{validate_mcp_tool_call, McpToolDescriptor, McpToolRegistry};
