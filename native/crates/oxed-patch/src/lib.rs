//! Native unified-diff parser, offset-tolerant hunk applier, and atomic SHA-256 file patcher (`oxed-patch`).

pub mod atomic;
pub mod unified;

pub use atomic::apply_patch_to_workspace_file;
pub use unified::{apply_unified_patch_text, parse_unified_hunks, PatchHunk, PatchLine};
