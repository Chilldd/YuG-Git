use std::path::{Path, PathBuf};

use crate::commit::{CommittedCommit, FileCommitEligibility};
use crate::error::CoreError;
use crate::settings::RepositoryId;

/// 已打开并登记在本机仓库列表中的工作树。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Worktree {
    id: RepositoryId,
    root: PathBuf,
}

impl Worktree {
    pub(crate) fn new(id: RepositoryId, root: PathBuf) -> Self {
        Self { id, root }
    }

    pub fn id(&self) -> &RepositoryId {
        &self.id
    }

    /// 规范化后的工作树根目录绝对路径。
    pub fn root(&self) -> &Path {
        &self.root
    }
}

/// 本地最后已知的上游领先与落后提交数。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AheadBehind {
    pub ahead: u32,
    pub behind: u32,
}

/// 上游跟踪信息；上游存在但本地跟踪引用无法计算时保留名称并将计数置空。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpstreamTracking {
    pub name: String,
    pub ahead_behind: Option<AheadBehind>,
}

/// 当前 HEAD 指向：正常分支、尚无提交的分支或分离的提交。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Head {
    Unborn {
        branch: String,
    },
    Branch {
        name: String,
        commit: String,
        upstream: Option<UpstreamTracking>,
    },
    Detached {
        commit: String,
    },
}

impl Head {
    pub fn branch(&self) -> Option<&str> {
        match self {
            Self::Unborn { branch } | Self::Branch { name: branch, .. } => Some(branch),
            Self::Detached { .. } => None,
        }
    }

    pub fn commit(&self) -> Option<&str> {
        match self {
            Self::Branch { commit, .. } | Self::Detached { commit } => Some(commit),
            Self::Unborn { .. } => None,
        }
    }

    pub fn upstream(&self) -> Option<&UpstreamTracking> {
        match self {
            Self::Branch { upstream, .. } => upstream.as_ref(),
            Self::Unborn { .. } | Self::Detached { .. } => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalBranch {
    pub name: String,
    pub commit: String,
    pub is_current: bool,
    pub upstream: Option<UpstreamTracking>,
}

/// 进行中的 Git 操作；当前概览只识别这些会改变提交行为的操作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OngoingOperation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

/// Git 状态列表中一列的状态码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusCode {
    Unchanged,
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
    Unmerged,
    Untracked,
}

/// 文件在暂存区与工作区中的状态。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileState {
    Changed {
        index: StatusCode,
        worktree: StatusCode,
    },
    Untracked,
    Unmerged {
        index: StatusCode,
        worktree: StatusCode,
    },
}

impl FileState {
    pub fn index_status(&self) -> Option<StatusCode> {
        match self {
            Self::Changed { index, .. } | Self::Unmerged { index, .. } => Some(*index),
            Self::Untracked => None,
        }
    }

    pub fn worktree_status(&self) -> Option<StatusCode> {
        match self {
            Self::Changed { worktree, .. } | Self::Unmerged { worktree, .. } => Some(*worktree),
            Self::Untracked => None,
        }
    }
}

/// 以 Git 相对路径表示的文件状态，路径使用 `/` 分隔且保留原始字节内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStatus {
    pub path: String,
    pub original_path: Option<String>,
    pub state: FileState,
    pub kind: FileKind,
    /// 当前工作树与文件状态下是否允许按文件提交，以及被阻止的具体原因。
    pub eligibility: FileCommitEligibility,
}

/// 状态项对应的条目类型；类型变化仍通过 `StatusCode::TypeChanged` 表示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Regular,
    Submodule,
    /// 未跟踪目录（例如嵌套 Git 仓库），不按普通文件处理。
    Directory,
}

impl FileStatus {
    pub fn is_unmerged(&self) -> bool {
        matches!(self.state, FileState::Unmerged { .. })
    }

    pub fn is_submodule(&self) -> bool {
        self.kind == FileKind::Submodule
    }

    pub fn is_committable(&self) -> bool {
        self.eligibility.is_allowed()
    }
}

/// 一次重新读取得到的工作树概览，不缓存 Git 状态。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceOverview {
    pub head: Head,
    pub branches: Vec<LocalBranch>,
    pub operation: Option<OngoingOperation>,
    pub files: Vec<FileStatus>,
}

impl WorkspaceOverview {
    /// 工作区干净表示 Git 未报告任何变更、未跟踪或冲突文件；忽略文件不计入。
    pub fn is_clean(&self) -> bool {
        self.files.is_empty()
    }

    pub fn current_branch(&self) -> Option<&str> {
        self.head.branch()
    }
}

/// 提交结果与提交后重新读取结果分开保留；刷新失败不会丢失已创建的提交信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitResult {
    pub committed: CommittedCommit,
    pub refresh: CommitRefresh,
}

impl CommitResult {
    pub fn commit_id(&self) -> &str {
        &self.committed.commit_id
    }
}

/// 写操作完成后的工作树重新读取结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OverviewRefresh {
    Refreshed(WorkspaceOverview),
    Failed(CoreError),
}

impl OverviewRefresh {
    pub fn from_result(result: Result<WorkspaceOverview, CoreError>) -> Self {
        match result {
            Ok(overview) => Self::Refreshed(overview),
            Err(error) => Self::Failed(error),
        }
    }

    pub fn into_parts(self) -> (Option<WorkspaceOverview>, Option<CoreError>) {
        match self {
            Self::Refreshed(overview) => (Some(overview), None),
            Self::Failed(error) => (None, Some(error)),
        }
    }
}

/// 提交成功后的工作树重新读取结果。
pub type CommitRefresh = OverviewRefresh;

/// 单文件撤销改动后的工作树重新读取结果。
pub type DiscardRefresh = OverviewRefresh;

/// 单文件撤销改动结果；撤销完成后刷新失败时仍保留已完成信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscardResult {
    pub path: String,
    pub refresh: DiscardRefresh,
}

/// 远程同步完成后重新读取工作树概览的结果。
pub type RemoteSyncRefresh = OverviewRefresh;

/// 仅快进拉取结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullResult {
    pub branch: String,
    pub upstream: String,
    pub before_head: String,
    pub after_head: String,
    pub updated: bool,
    pub refresh: RemoteSyncRefresh,
}

/// 推送结果；若分支原无上游且本次自动发布，则 `published` 为 `true`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushResult {
    pub branch: String,
    pub remote: String,
    pub remote_branch: String,
    pub published: bool,
    pub refresh: RemoteSyncRefresh,
}

/// 获取远端引用结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchResult {
    pub refresh: RemoteSyncRefresh,
}

/// 分支写操作完成后重新读取工作树概览的结果。
pub type BranchOpRefresh = OverviewRefresh;

/// 切换分支或新建并切换分支结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwitchBranchResult {
    pub branch: String,
    pub refresh: BranchOpRefresh,
}

/// 合并分支（含更新并合入）结果；合并产生冲突时 `conflicted` 为 `true` 并携带最新概览与冲突路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeBranchResult {
    pub target_branch: String,
    pub current_branch: String,
    pub conflicted: bool,
    pub conflicted_paths: Vec<String>,
    pub already_up_to_date: bool,
    pub fast_forward: bool,
    pub updated_target: bool,
    pub refresh: BranchOpRefresh,
}

/// 中止正在进行的合并结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AbortMergeResult {
    pub refresh: BranchOpRefresh,
}

/// 删除本地分支结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeleteBranchResult {
    pub branch: String,
    pub forced: bool,
    pub refresh: BranchOpRefresh,
}
