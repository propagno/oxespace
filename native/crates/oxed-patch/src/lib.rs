//! Native unified-diff parser, offset-tolerant hunk applier, 3-way merge engine, and atomic SHA-256 file patcher (`oxed-patch`).

pub mod atomic;
pub mod merge3;
pub mod txn_batch;
pub mod unified;

pub use atomic::apply_patch_to_workspace_file;
pub use merge3::{
    merge_three_way, ConflictStrategy, MergeConflict, MergeOptions, MergeResult,
};
pub use txn_batch::{FileOpKind, FilePatchOp, PatchTransaction, TxnFileOutcome, TxnResult};
pub use unified::{apply_unified_patch_text, parse_unified_hunks, PatchHunk, PatchLine};
