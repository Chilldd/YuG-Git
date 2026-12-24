use std::collections::HashMap;
use std::fmt;

use crate::git::operations::ParsedOperation;
use crate::git::status::{ParsedCode, ParsedFile, ParsedFileState, ParsedHead, ParsedStatus};

/// 文件当前不能按文件提交的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum CommitBlockReason {
    /// 仓库中存在未解决的冲突，整个工作树只读。
    UnresolvedConflict,
    /// 正在合并、变基、挑选提交或回退提交，整个工作树只读。
    OngoingOperation,
    /// HEAD 直接指向提交而未指向分支，整个工作树只读。
    DetachedHead,
    /// 该路径同时出现在多个状态项中，无法准确确定提交范围。
    OverlappingPath,
    /// 子模块内容本期只读。
    Submodule,
    /// 未跟踪目录（例如嵌套 Git 仓库）不能按普通文件选择。
    UntrackedDirectory,
    /// 文件类型发生变化，本期只读。
    TypeChanged,
    /// 同一路径在暂存区和工作区都有变化，包括暂存删除后又出现同名未跟踪文件。
    TwoLayerChanges,
    /// Git 识别的复制状态无法按单一路径准确提交，本期只读。
    Copied,
    /// 状态记录无法对应到明确的提交内容。
    UnsupportedState,
}

impl CommitBlockReason {
    /// 面向调用方和界面展示的具体原因。
    pub fn message(self) -> &'static str {
        match self {
            Self::UnresolvedConflict => "存在未解决的冲突，整个工作树当前只读",
            Self::OngoingOperation => {
                "正在进行合并、变基、挑选提交或回退提交，整个工作树当前只读"
            }
            Self::DetachedHead => "HEAD 直接指向提交而未指向分支，整个工作树当前只读",
            Self::OverlappingPath => "该路径同时出现在其他状态项中，无法准确确定提交内容",
            Self::Submodule => "子模块本期只读，不支持按文件提交",
            Self::UntrackedDirectory => "未跟踪目录（如嵌套 Git 仓库）不能按普通文件勾选或读取差异",
            Self::TypeChanged => "文件类型发生变化，本期只读，不支持按文件提交",
            Self::TwoLayerChanges => {
                "暂存区和工作区都有变化（包括暂存删除后又出现同名未跟踪文件），请先在外部整理暂存内容"
            }
            Self::Copied => "复制状态无法按单一路径准确提交，本期只读",
            Self::UnsupportedState => "该状态无法准确对应提交内容，本期只读",
        }
    }
}

impl fmt::Display for CommitBlockReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
    }
}

/// 单个文件当前是否允许按文件提交。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileCommitEligibility {
    Allowed,
    Blocked(CommitBlockReason),
}

impl FileCommitEligibility {
    pub fn is_allowed(&self) -> bool {
        matches!(self, Self::Allowed)
    }

    pub fn block_reason(&self) -> Option<CommitBlockReason> {
        match self {
            Self::Allowed => None,
            Self::Blocked(reason) => Some(*reason),
        }
    }

    pub fn reason_message(&self) -> Option<&'static str> {
        self.block_reason().map(CommitBlockReason::message)
    }
}

pub(crate) fn evaluate_file(
    head_is_detached: bool,
    operation: Option<ParsedOperation>,
    has_unresolved_conflict: bool,
    file: &ParsedFile,
    overlapping_path: bool,
) -> FileCommitEligibility {
    let reason = if has_unresolved_conflict {
        Some(CommitBlockReason::UnresolvedConflict)
    } else if operation.is_some() {
        Some(CommitBlockReason::OngoingOperation)
    } else if head_is_detached {
        Some(CommitBlockReason::DetachedHead)
    } else if overlapping_path {
        Some(CommitBlockReason::OverlappingPath)
    } else {
        file_level_reason(file)
    };
    match reason {
        Some(reason) => FileCommitEligibility::Blocked(reason),
        None => FileCommitEligibility::Allowed,
    }
}

/// 按同一份规则计算当前状态清单中每个文件的提交资格，保持与状态清单相同顺序。
pub(crate) fn evaluate_status_files(
    status: &ParsedStatus,
    operation: Option<ParsedOperation>,
) -> Vec<FileCommitEligibility> {
    let head_is_detached = matches!(status.head, ParsedHead::Detached { .. });
    let has_unresolved_conflict = status
        .files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }));
    let path_counts = count_path_references(&status.files);
    status
        .files
        .iter()
        .map(|file| {
            evaluate_file(
                head_is_detached,
                operation,
                has_unresolved_conflict,
                file,
                has_overlapping_path(file, &path_counts),
            )
        })
        .collect()
}

fn count_path_references(files: &[ParsedFile]) -> HashMap<String, usize> {
    let mut counts = HashMap::new();
    for file in files {
        *counts.entry(file.path.clone()).or_insert(0) += 1;
        if let Some(original_path) = &file.original_path {
            *counts.entry(original_path.clone()).or_insert(0) += 1;
        }
    }
    counts
}

fn has_overlapping_path(file: &ParsedFile, counts: &HashMap<String, usize>) -> bool {
    let references = |path: &str| counts.get(path).copied().unwrap_or(0) > 1;
    references(&file.path) || file.original_path.as_deref().is_some_and(references)
}

fn file_level_reason(file: &ParsedFile) -> Option<CommitBlockReason> {
    if file.submodule {
        return Some(CommitBlockReason::Submodule);
    }
    if file.path.ends_with('/') {
        return Some(CommitBlockReason::UntrackedDirectory);
    }
    match &file.state {
        ParsedFileState::Untracked => None,
        ParsedFileState::Unmerged { .. } => Some(CommitBlockReason::UnresolvedConflict),
        ParsedFileState::Changed { index, worktree } => {
            if matches!(index, ParsedCode::TypeChanged)
                || matches!(worktree, ParsedCode::TypeChanged)
            {
                return Some(CommitBlockReason::TypeChanged);
            }
            if matches!(index, ParsedCode::Copied) || matches!(worktree, ParsedCode::Copied) {
                return Some(CommitBlockReason::Copied);
            }
            let index_changed = !matches!(index, ParsedCode::Unchanged);
            let worktree_changed = !matches!(worktree, ParsedCode::Unchanged);
            if index_changed && worktree_changed {
                Some(CommitBlockReason::TwoLayerChanges)
            } else if index_changed || worktree_changed {
                None
            } else {
                Some(CommitBlockReason::UnsupportedState)
            }
        }
    }
}

/// 无重命名且只有工作区改动时，预览和提交复核都可以复用索引条目。
pub(super) fn index_matches_head(file: &crate::git::status::ParsedFile) -> bool {
    use crate::git::status::{ParsedCode, ParsedFileState};
    file.original_path.is_none()
        && matches!(
            file.state,
            ParsedFileState::Changed {
                index: ParsedCode::Unchanged,
                worktree: ParsedCode::Modified | ParsedCode::Deleted | ParsedCode::TypeChanged,
            }
        )
}
