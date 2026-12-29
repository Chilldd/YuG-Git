use crate::git::history::ParsedCommitStatus;

mod cache;
mod model;
mod query;

pub(crate) use cache::{HistoryCache, RefsWatchRegistration};
pub use model::{
    CommitBase, CommitDetail, CommitFileChange, CommitFileDiff, CommitFileStatus, CommitSummary,
    HistoryPage, HistoryRequest, HistoryScope,
};
pub(crate) use query::{read_commit_detail, read_commit_file_diff, read_commit_file_diff_with_limit, read_history};

pub(crate) fn map_commit_file_status(status: ParsedCommitStatus) -> CommitFileStatus {
    match status {
        ParsedCommitStatus::Added => CommitFileStatus::Added,
        ParsedCommitStatus::Modified => CommitFileStatus::Modified,
        ParsedCommitStatus::Deleted => CommitFileStatus::Deleted,
        ParsedCommitStatus::Renamed => CommitFileStatus::Renamed,
        ParsedCommitStatus::Copied => CommitFileStatus::Copied,
        ParsedCommitStatus::TypeChanged => CommitFileStatus::TypeChanged,
    }
}
