//! Native DAG task scheduler, disjoint mutation-scope wave planner, workflow state machine,
//! approval policy evaluator, and transcript reducer (`oxed-workflow`).

pub mod dag;
pub mod policy_eval;
pub mod state_machine;
pub mod transcript_reducer;

pub use dag::plan_execution_waves;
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
