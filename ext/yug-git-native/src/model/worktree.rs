//! Worktree 管理相关的桥接 DTO。

use nsh_core::prelude::JsObject;
use yug_git_core::{LinkedWorktree, RemoveWorktreeResult};

use super::{BridgeResult, GitError};

/// 单个关联工作树的展示信息。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LinkedWorktreeDto {
    pub path: String,
    pub is_main: bool,
    pub is_current: bool,
    pub head_commit: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub lock_reason: Option<String>,
    pub prunable: bool,
    pub prunable_reason: Option<String>,
    pub dirty: Option<bool>,
    pub merged_into_base: Option<bool>,
}

impl From<LinkedWorktree> for LinkedWorktreeDto {
    fn from(item: LinkedWorktree) -> Self {
        Self {
            path: item.path,
            is_main: item.is_main,
            is_current: item.is_current,
            head_commit: item.head_commit,
            branch: item.branch,
            detached: item.detached,
            locked: item.locked,
            lock_reason: item.lock_reason,
            prunable: item.prunable,
            prunable_reason: item.prunable_reason,
            dirty: item.dirty,
            merged_into_base: item.merged_into_base,
        }
    }
}

/// 读取关联工作树列表的结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WorktreeListResult {
    pub ok: bool,
    pub worktrees: Vec<LinkedWorktreeDto>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<Vec<LinkedWorktree>>> for WorktreeListResult {
    fn from(result: BridgeResult<Vec<LinkedWorktree>>) -> Self {
        match result {
            Ok(items) => Self {
                ok: true,
                worktrees: items.into_iter().map(Into::into).collect(),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                worktrees: Vec::new(),
                error: Some(*error),
            },
        }
    }
}

/// 新建关联工作树的执行结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CreateWorktreeOutcome {
    pub ok: bool,
    pub worktree: Option<LinkedWorktreeDto>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<LinkedWorktree>> for CreateWorktreeOutcome {
    fn from(result: BridgeResult<LinkedWorktree>) -> Self {
        match result {
            Ok(item) => Self {
                ok: true,
                worktree: Some(item.into()),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                worktree: None,
                error: Some(*error),
            },
        }
    }
}

/// 移除或清理关联工作树的执行结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RemoveWorktreeOutcome {
    pub ok: bool,
    pub path: Option<String>,
    pub removed_branch: Option<String>,
    pub branch_delete_skipped_reason: Option<String>,
    pub pruned: bool,
    pub removed_repository_ids: Vec<String>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<RemoveWorktreeResult>> for RemoveWorktreeOutcome {
    fn from(result: BridgeResult<RemoveWorktreeResult>) -> Self {
        match result {
            Ok(removed) => Self {
                ok: true,
                path: Some(removed.path),
                removed_branch: removed.removed_branch,
                branch_delete_skipped_reason: removed.branch_delete_skipped_reason,
                pruned: removed.pruned,
                removed_repository_ids: removed
                    .removed_repository_ids
                    .into_iter()
                    .map(|id| id.as_str().to_owned())
                    .collect(),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                path: None,
                removed_branch: None,
                branch_delete_skipped_reason: None,
                pruned: false,
                removed_repository_ids: Vec::new(),
                error: Some(*error),
            },
        }
    }
}
