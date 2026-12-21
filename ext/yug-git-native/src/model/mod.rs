//! 桥接层与 TypeScript 之间的数据类型及结构化错误转换。

pub(crate) type BridgeResult<T> = Result<T, Box<GitError>>;

mod error;
mod overview;
mod repository;

pub use error::{GitError, GitErrorKind};
#[cfg(test)]
pub(crate) use overview::{
    CommitBlockReasonDto, FileKindDto, FileStateKind, HeadKind, StatusCodeDto,
};
pub use overview::{OverviewResult, WorkspaceOverviewDto};
pub use repository::{
    GitVersionResult, InitializeResult, OperationResult, PickFolderResult, RepositoriesResult,
    RepositoryDto, WorktreeDto, WorktreeResult,
};

pub(crate) use repository::{folder_dialog, single_folder};

mod diff;
pub use diff::{Comparison, DiffResult};

mod history;
pub use history::{DetailResult, HistoryScopeDto, PageResult};

pub(crate) mod branch;
pub(crate) mod commit;
pub(crate) mod discard;
pub(crate) mod receipt;
pub(crate) mod remote;
pub(crate) mod stash;
mod watch;
pub use watch::{WatchEventDto, WatchModeDto, WatchStartResult};
pub(crate) mod worktree;
