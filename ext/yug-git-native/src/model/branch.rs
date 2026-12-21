use nsh_core::prelude::JsObject;
use yug_git_core::{AbortMergeResult, DeleteBranchResult, MergeBranchResult, SwitchBranchResult};

use super::overview::split_refresh;
use super::{BridgeResult, GitError, WorkspaceOverviewDto};

/// 切换分支或新建并切换分支的执行结果。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SwitchBranchOutcome {
    /// 操作是否成功。
    pub ok: bool,
    /// 切换或新建后的目标分支名。
    pub branch: Option<String>,
    /// 操作完成后的最新工作树概览。
    pub overview: Option<WorkspaceOverviewDto>,
    /// 操作成功后重新读取概览失败时的错误详情。
    pub refresh_error: Option<GitError>,
    /// 操作失败时的结构化错误。
    pub error: Option<GitError>,
}

impl From<BridgeResult<SwitchBranchResult>> for SwitchBranchOutcome {
    fn from(result: BridgeResult<SwitchBranchResult>) -> Self {
        match result {
            Ok(switched) => {
                let (overview, refresh_error) = split_refresh(switched.refresh);
                Self {
                    ok: true,
                    branch: Some(switched.branch),
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                branch: None,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}

/// 合并分支（含更新并合入）的执行结果；合并冲突时 `ok` 与 `conflicted` 同为 `true` 并携带最新概览。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct MergeBranchOutcome {
    /// 命令是否进入预期完成态（含合并成功与合并冲突）。
    pub ok: bool,
    /// 被合入的目标分支名。
    pub target_branch: Option<String>,
    /// 接收合并的当前分支名。
    pub current_branch: Option<String>,
    /// 合并是否产生冲突并使仓库进入合并态。
    pub conflicted: bool,
    /// 合并产生的未解决冲突路径清单。
    pub conflicted_paths: Vec<String>,
    /// 当前分支是否已包含目标分支全部提交。
    pub already_up_to_date: bool,
    /// 是否以快进方式完成合并。
    pub fast_forward: bool,
    /// 在更新并合入流程中，目标本地分支是否从远端拉取到了新提交。
    pub updated_target: bool,
    /// 操作完成后的最新工作树概览。
    pub overview: Option<WorkspaceOverviewDto>,
    /// 操作成功后重新读取概览失败时的错误详情。
    pub refresh_error: Option<GitError>,
    /// 前置校验或命令受阻中止时的结构化错误。
    pub error: Option<GitError>,
}

impl From<BridgeResult<MergeBranchResult>> for MergeBranchOutcome {
    fn from(result: BridgeResult<MergeBranchResult>) -> Self {
        match result {
            Ok(merged) => {
                let (overview, refresh_error) = split_refresh(merged.refresh);
                Self {
                    ok: true,
                    target_branch: Some(merged.target_branch),
                    current_branch: Some(merged.current_branch),
                    conflicted: merged.conflicted,
                    conflicted_paths: merged.conflicted_paths,
                    already_up_to_date: merged.already_up_to_date,
                    fast_forward: merged.fast_forward,
                    updated_target: merged.updated_target,
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                target_branch: None,
                current_branch: None,
                conflicted: false,
                conflicted_paths: Vec::new(),
                already_up_to_date: false,
                fast_forward: false,
                updated_target: false,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}

/// 中止合并的执行结果。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct AbortMergeOutcome {
    /// 中止是否成功。
    pub ok: bool,
    /// 操作完成后的最新工作树概览。
    pub overview: Option<WorkspaceOverviewDto>,
    /// 操作成功后重新读取概览失败时的错误详情。
    pub refresh_error: Option<GitError>,
    /// 操作失败时的结构化错误。
    pub error: Option<GitError>,
}

impl From<BridgeResult<AbortMergeResult>> for AbortMergeOutcome {
    fn from(result: BridgeResult<AbortMergeResult>) -> Self {
        match result {
            Ok(aborted) => {
                let (overview, refresh_error) = split_refresh(aborted.refresh);
                Self {
                    ok: true,
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}

/// 删除本地分支的执行结果。
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DeleteBranchOutcome {
    /// 删除是否成功。
    pub ok: bool,
    /// 已删除的本地分支名。
    pub branch: Option<String>,
    /// 是否为强制删除。
    pub forced: bool,
    /// 操作完成后的最新工作树概览。
    pub overview: Option<WorkspaceOverviewDto>,
    /// 操作成功后重新读取概览失败时的错误详情。
    pub refresh_error: Option<GitError>,
    /// 删除失败（如未合并分支被阻止）时的结构化错误。
    pub error: Option<GitError>,
}

impl From<BridgeResult<DeleteBranchResult>> for DeleteBranchOutcome {
    fn from(result: BridgeResult<DeleteBranchResult>) -> Self {
        match result {
            Ok(deleted) => {
                let (overview, refresh_error) = split_refresh(deleted.refresh);
                Self {
                    ok: true,
                    branch: Some(deleted.branch),
                    forced: deleted.forced,
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                branch: None,
                forced: false,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}
