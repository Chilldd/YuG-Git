mod eligibility;
mod errors;
mod execute;
mod intent;
mod model;
mod preview;
mod snapshot;
mod validate;
mod verify;

pub(crate) use eligibility::evaluate_status_files;
pub use eligibility::{CommitBlockReason, FileCommitEligibility};
pub(crate) use execute::execute_commit_with_context;
pub use model::{
    CommitFileAction, CommitFilePreview, CommitPathAction, CommitPathPreview, CommitPreview,
    CommitRequest, CommitSelection, CommitTreeDifference, CommitVerification,
    CommitVerificationMismatch, CommittedCommit, FileEntrySnapshot,
};
pub(crate) use preview::build_preview;
