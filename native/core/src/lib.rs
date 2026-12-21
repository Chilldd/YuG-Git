//! 本机 Git 核心库。
//!
//! 通过本机 Git CLI 读取已有仓库，提供工作树概览、按需差异、本地历史、
//! 按文件提交预览与普通提交，以及仓库列表和提交草稿的本机持久化。

mod changes;
mod commit;
mod error;
mod git;
mod history;
mod paths;
pub mod settings;
mod watch;
pub mod workspace;
mod write_state;

pub use changes::{DiffComparison, DiffContent, FileDiff, DIFF_PREVIEW_LIMIT_BYTES};
pub use commit::{
    CommitBlockReason, CommitFileAction, CommitFilePreview, CommitPathAction, CommitPathPreview,
    CommitPreview, CommitRequest, CommitSelection, CommitTreeDifference, CommitVerification,
    CommitVerificationMismatch, CommittedCommit, FileCommitEligibility, FileEntrySnapshot,
};
pub use error::{CoreError, ErrorKind};
pub use git::GitCli;
pub use history::{
    CommitBase, CommitDetail, CommitFileChange, CommitFileDiff, CommitFileStatus, CommitSummary,
    HistoryPage, HistoryRequest, HistoryScope,
};
pub use settings::{CommitDraft, RepositoryEntry, RepositoryId, SettingsStore};
pub use watch::{WatchConfig, WatchEvent, WatchMode, WorktreeWatcher, MAX_TOUCHED_PATHS};
pub use workspace::{
    AbortMergeResult, AheadBehind, BranchOpRefresh, CommitRefresh, CommitResult,
    CreateStashRequest, CreateWorktreeRequest, DeleteBranchResult, DiscardRefresh, DiscardResult,
    FetchResult, FileKind, FileState, FileStatus, Head, LinkedWorktree, LocalBranch,
    MergeBranchResult, OngoingOperation, OverviewRefresh, PullResult, PushResult,
    RemoteSyncRefresh, RemoveWorktreeRequest, RemoveWorktreeResult, StashActionResult, StashDetail,
    StashEntry, StashFileChange, StashFileSource, StatusCode, SwitchBranchResult, UpstreamTracking,
    WorkspaceOverview, WorkspaceService, Worktree,
};
