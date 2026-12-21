//! 工作树概览、分支上游与文件两列状态的桥接 DTO 及转换。

use crate::model::BridgeResult;
use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{
    AheadBehind, CommitBlockReason, FileCommitEligibility, FileKind, FileState, FileStatus, Head,
    LocalBranch, OngoingOperation, OverviewRefresh, StatusCode, UpstreamTracking,
    WorkspaceOverview,
};

use super::error::GitError;

/// 当前 HEAD 的指向类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum HeadKind {
    /// 指向正常本地分支。
    Branch,
    /// 指向尚无提交的分支。
    Unborn,
    /// 直接指向提交。
    Detached,
}

/// 当前 HEAD 状态。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HeadDto {
    /// HEAD 指向类型。
    pub kind: HeadKind,
    /// 当前分支名称；分离 HEAD 时为空。
    pub branch: Option<String>,
    /// 当前提交 ID；尚无提交时为空。
    pub commit: Option<String>,
    /// 当前分支的上游跟踪信息。
    pub upstream: Option<UpstreamTrackingDto>,
}

/// 上游领先与落后提交数。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AheadBehindDto {
    /// 本地领先上游的提交数。
    pub ahead: u32,
    /// 本地落后上游的提交数。
    pub behind: u32,
}

/// 本地已知的上游跟踪信息；无法计算数量时保持为空。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct UpstreamTrackingDto {
    /// 上游名称。
    pub name: String,
    /// 领先与落后数量；本地跟踪引用无法计算时为空。
    pub ahead_behind: Option<AheadBehindDto>,
}

/// 本地分支及其上游跟踪信息。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LocalBranchDto {
    /// 分支名称。
    pub name: String,
    /// 分支指向的完整提交 ID。
    pub commit: String,
    /// 是否为当前分支。
    pub is_current: bool,
    /// 上游跟踪信息。
    pub upstream: Option<UpstreamTrackingDto>,
}

/// 状态列中的单个状态码。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum StatusCodeDto {
    /// 该列无变化。
    Unchanged,
    /// 修改。
    Modified,
    /// 新增。
    Added,
    /// 删除。
    Deleted,
    /// 重命名。
    Renamed,
    /// 复制。
    Copied,
    /// 类型变化。
    TypeChanged,
    /// 未合并冲突。
    Unmerged,
    /// 未跟踪。
    Untracked,
}

/// 文件状态种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum FileStateKind {
    /// 普通暂存区或工作区变化。
    Changed,
    /// 未跟踪文件或目录。
    Untracked,
    /// 未合并冲突。
    Unmerged,
}

/// 文件在暂存区与工作区的两列状态。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FileStateDto {
    /// 状态种类。
    pub kind: FileStateKind,
    /// 暂存区状态；未跟踪时为空。
    pub index: Option<StatusCodeDto>,
    /// 工作区状态；未跟踪时为空。
    pub worktree: Option<StatusCodeDto>,
}

/// 文件条目类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum FileKindDto {
    /// 普通文件。
    Regular,
    /// 子模块。
    Submodule,
    /// 未跟踪目录（例如嵌套 Git 仓库）。
    Directory,
}

/// 文件不能按文件提交的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CommitBlockReasonDto {
    /// 存在未解决的冲突。
    UnresolvedConflict,
    /// 正在合并、变基、挑选提交或回退提交。
    OngoingOperation,
    /// HEAD 直接指向提交。
    DetachedHead,
    /// 路径同时出现在其他状态项中。
    OverlappingPath,
    /// 子模块只读。
    Submodule,
    /// 未跟踪目录只读。
    UntrackedDirectory,
    /// 文件类型发生变化。
    TypeChanged,
    /// 暂存区与工作区都有变化。
    TwoLayerChanges,
    /// 复制状态只读。
    Copied,
    /// 状态无法准确对应提交内容。
    UnsupportedState,
}

/// 文件的提交资格与阻止原因。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FileEligibilityDto {
    /// 是否允许按文件提交。
    pub allowed: bool,
    /// 阻止原因；允许提交时为空。
    pub block_reason: Option<CommitBlockReasonDto>,
    /// 面向界面展示的阻止原因说明。
    pub reason_message: Option<String>,
}

/// 工作树概览中的单个文件项。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FileStatusDto {
    /// Git 相对路径。
    pub path: String,
    /// 重命名前的旧路径。
    pub original_path: Option<String>,
    /// 暂存区与工作区两列状态。
    pub state: FileStateDto,
    /// 文件条目类型。
    pub kind: FileKindDto,
    /// 文件提交资格。
    pub eligibility: FileEligibilityDto,
}

/// 进行中的 Git 操作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum OngoingOperationDto {
    /// 合并。
    Merge,
    /// 变基。
    Rebase,
    /// 挑选提交。
    CherryPick,
    /// 回退提交。
    Revert,
}

/// 一次工作树概览读取结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WorkspaceOverviewDto {
    /// 当前 HEAD 状态。
    pub head: HeadDto,
    /// 本地分支列表。
    pub branches: Vec<LocalBranchDto>,
    /// 进行中的 Git 操作。
    pub operation: Option<OngoingOperationDto>,
    /// 状态文件列表。
    pub files: Vec<FileStatusDto>,
    /// 工作区是否没有变更。
    pub is_clean: bool,
}

/// 工作树概览读取结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct OverviewResult {
    /// 是否读取成功。
    pub ok: bool,
    /// 工作树概览。
    pub overview: Option<WorkspaceOverviewDto>,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl OverviewResult {
    pub(crate) fn from_result(result: BridgeResult<WorkspaceOverviewDto>) -> Self {
        match result {
            Ok(overview) => Self {
                ok: true,
                overview: Some(overview),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                overview: None,
                error: Some(*error),
            },
        }
    }
}

pub(crate) fn split_refresh(
    refresh: OverviewRefresh,
) -> (Option<WorkspaceOverviewDto>, Option<GitError>) {
    match refresh {
        OverviewRefresh::Refreshed(overview) => {
            (Some(WorkspaceOverviewDto::from_overview(&overview)), None)
        }
        OverviewRefresh::Failed(error) => (None, Some(GitError::from_core(&error))),
    }
}

impl WorkspaceOverviewDto {
    pub(crate) fn from_overview(overview: &WorkspaceOverview) -> Self {
        Self {
            head: map_head(&overview.head),
            branches: overview.branches.iter().map(map_branch).collect(),
            operation: overview.operation.map(map_operation),
            files: overview.files.iter().map(map_file).collect(),
            is_clean: overview.is_clean(),
        }
    }
}

fn map_head(head: &Head) -> HeadDto {
    match head {
        Head::Branch {
            name,
            commit,
            upstream,
        } => HeadDto {
            kind: HeadKind::Branch,
            branch: Some(name.clone()),
            commit: Some(commit.clone()),
            upstream: upstream.as_ref().map(map_upstream),
        },
        Head::Unborn { branch } => HeadDto {
            kind: HeadKind::Unborn,
            branch: Some(branch.clone()),
            commit: None,
            upstream: None,
        },
        Head::Detached { commit } => HeadDto {
            kind: HeadKind::Detached,
            branch: None,
            commit: Some(commit.clone()),
            upstream: None,
        },
    }
}

fn map_branch(branch: &LocalBranch) -> LocalBranchDto {
    LocalBranchDto {
        name: branch.name.clone(),
        commit: branch.commit.clone(),
        is_current: branch.is_current,
        upstream: branch.upstream.as_ref().map(map_upstream),
    }
}

fn map_upstream(upstream: &UpstreamTracking) -> UpstreamTrackingDto {
    UpstreamTrackingDto {
        name: upstream.name.clone(),
        ahead_behind: upstream.ahead_behind.map(map_ahead_behind),
    }
}

fn map_ahead_behind(counts: AheadBehind) -> AheadBehindDto {
    AheadBehindDto {
        ahead: counts.ahead,
        behind: counts.behind,
    }
}

fn map_operation(operation: OngoingOperation) -> OngoingOperationDto {
    match operation {
        OngoingOperation::Merge => OngoingOperationDto::Merge,
        OngoingOperation::Rebase => OngoingOperationDto::Rebase,
        OngoingOperation::CherryPick => OngoingOperationDto::CherryPick,
        OngoingOperation::Revert => OngoingOperationDto::Revert,
    }
}

fn map_file(file: &FileStatus) -> FileStatusDto {
    FileStatusDto {
        path: file.path.clone(),
        original_path: file.original_path.clone(),
        state: map_file_state(&file.state),
        kind: match file.kind {
            FileKind::Regular => FileKindDto::Regular,
            FileKind::Submodule => FileKindDto::Submodule,
            FileKind::Directory => FileKindDto::Directory,
        },
        eligibility: map_eligibility(file.eligibility),
    }
}

fn map_file_state(state: &FileState) -> FileStateDto {
    match state {
        FileState::Changed { index, worktree } => FileStateDto {
            kind: FileStateKind::Changed,
            index: Some(map_status_code(*index)),
            worktree: Some(map_status_code(*worktree)),
        },
        FileState::Untracked => FileStateDto {
            kind: FileStateKind::Untracked,
            index: None,
            worktree: None,
        },
        FileState::Unmerged { index, worktree } => FileStateDto {
            kind: FileStateKind::Unmerged,
            index: Some(map_status_code(*index)),
            worktree: Some(map_status_code(*worktree)),
        },
    }
}

fn map_status_code(code: StatusCode) -> StatusCodeDto {
    match code {
        StatusCode::Unchanged => StatusCodeDto::Unchanged,
        StatusCode::Modified => StatusCodeDto::Modified,
        StatusCode::Added => StatusCodeDto::Added,
        StatusCode::Deleted => StatusCodeDto::Deleted,
        StatusCode::Renamed => StatusCodeDto::Renamed,
        StatusCode::Copied => StatusCodeDto::Copied,
        StatusCode::TypeChanged => StatusCodeDto::TypeChanged,
        StatusCode::Unmerged => StatusCodeDto::Unmerged,
        StatusCode::Untracked => StatusCodeDto::Untracked,
    }
}

fn map_eligibility(eligibility: FileCommitEligibility) -> FileEligibilityDto {
    match eligibility {
        FileCommitEligibility::Allowed => FileEligibilityDto {
            allowed: true,
            block_reason: None,
            reason_message: None,
        },
        FileCommitEligibility::Blocked(reason) => FileEligibilityDto {
            allowed: false,
            block_reason: Some(map_block_reason(reason)),
            reason_message: Some(reason.message().to_owned()),
        },
    }
}

fn map_block_reason(reason: CommitBlockReason) -> CommitBlockReasonDto {
    match reason {
        CommitBlockReason::UnresolvedConflict => CommitBlockReasonDto::UnresolvedConflict,
        CommitBlockReason::OngoingOperation => CommitBlockReasonDto::OngoingOperation,
        CommitBlockReason::DetachedHead => CommitBlockReasonDto::DetachedHead,
        CommitBlockReason::OverlappingPath => CommitBlockReasonDto::OverlappingPath,
        CommitBlockReason::Submodule => CommitBlockReasonDto::Submodule,
        CommitBlockReason::UntrackedDirectory => CommitBlockReasonDto::UntrackedDirectory,
        CommitBlockReason::TypeChanged => CommitBlockReasonDto::TypeChanged,
        CommitBlockReason::TwoLayerChanges => CommitBlockReasonDto::TwoLayerChanges,
        CommitBlockReason::Copied => CommitBlockReasonDto::Copied,
        CommitBlockReason::UnsupportedState => CommitBlockReasonDto::UnsupportedState,
        _ => CommitBlockReasonDto::UnsupportedState,
    }
}
