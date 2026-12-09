//! Native DAG task scheduler, disjoint mutation-scope wave planner, workflow state machine,
//! approval policy evaluator, transcript reducer, delegation task graph, and channel router
//! (`oxed-workflow`).

pub mod channel_router;
pub mod dag;
pub mod delegation_engine;
pub mod policy_eval;
pub mod state_machine;
pub mod transcript_reducer;

pub use channel_router::{
    extract_mentions, AccessMode, ChainPolicy, ChannelMember, ChannelRouter, DispatchTarget,
    ExtractedMention, IncomingMessage, MemberKind, RouteDecision, SkipReason, SkippedTarget,
};
pub use dag::plan_execution_waves;
pub use delegation_engine::{
    CancelSubtreeResult, DelegationCheckpoint, DelegationError, DelegationGraph, DelegationLimits,
    DelegationStatus, DelegationSummary, DelegationTask, SpawnRequest, TimedOutTask,
};
pub use policy_eval::{
    classify_tool_kind, detect_destructive_pattern, evaluate_approval_policy, ApprovalPolicy,
    ApprovalRequest, DecisionKind, PolicyDecision, PolicyMode, ToolKind,
};
pub use state_machine::{TaskRunStatus, WorkflowRunState};
pub use transcript_reducer::{
    group_turns, reduce_transcript, reduce_transcript_with_policy, ApprovalStatus,
    ConversationActiveState, ConversationEvent, MessageRole, PendingApproval, ToolCallStatus,
    TranscriptSummary, TurnDigest,
};
