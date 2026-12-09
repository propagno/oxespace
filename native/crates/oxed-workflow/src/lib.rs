//! Native DAG task scheduler, disjoint mutation-scope wave planner, workflow state machine,
//! approval policy evaluator, transcript reducer, delegation task graph, channel router,
//! multi-provider quota ledger, and retry-budget scheduler (`oxed-workflow`).

pub mod channel_router;
pub mod dag;
pub mod delegation_engine;
pub mod policy_eval;
pub mod quota_ledger;
pub mod retry_budget;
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
pub use quota_ledger::{
    BudgetAlertLevel, LedgerEntry, ModelPricing, ProviderQuotaSummary, QuotaLedger, QuotaSnapshot,
    QuotaWindow, QuotaWindowKind, UsageRecord, WindowLimit, WINDOW_5H_MS, WINDOW_DAILY_MS,
    WINDOW_MONTHLY_MS, WINDOW_WEEKLY_MS,
};
pub use retry_budget::{
    classify_error, ErrorSignal, RetryBudget, RetryConfig, RetryDecision, RetryErrorClass,
    RetryStats,
};
pub use state_machine::{TaskRunStatus, WorkflowRunState};
pub use transcript_reducer::{
    group_turns, reduce_transcript, reduce_transcript_with_policy, ApprovalStatus,
    ConversationActiveState, ConversationEvent, MessageRole, PendingApproval, ToolCallStatus,
    TranscriptSummary, TurnDigest,
};
