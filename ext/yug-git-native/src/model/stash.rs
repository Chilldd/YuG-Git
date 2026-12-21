//! 暂存箱（Stash）管理相关的桥接 DTO。

use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{
    CommitFileStatus, StashActionResult, StashDetail, StashEntry, StashFileChange, StashFileSource,
};

use super::{BridgeResult, GitError, WorkspaceOverviewDto};

/// 单条 Stash 记录。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StashEntryDto {
    pub index: usize,
    pub reference: String,
    pub commit_id: String,
    pub branch: Option<String>,
    pub message: String,
    pub created_at: i64,
}

impl From<StashEntry> for StashEntryDto {
    fn from(entry: StashEntry) -> Self {
        Self {
            index: entry.index,
            reference: entry.reference,
            commit_id: entry.commit_id,
            branch: entry.branch,
            message: entry.message,
            created_at: entry.created_at,
        }
    }
}

/// Stash 文件变动来源：已跟踪改动、仅暂存区改动或未跟踪文件。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum StashFileSourceDto {
    Tracked,
    Index,
    Untracked,
}

impl From<StashFileSourceDto> for StashFileSource {
    fn from(source: StashFileSourceDto) -> Self {
        match source {
            StashFileSourceDto::Tracked => Self::Tracked,
            StashFileSourceDto::Index => Self::Index,
            StashFileSourceDto::Untracked => Self::Untracked,
        }
    }
}

impl From<StashFileSource> for StashFileSourceDto {
    fn from(source: StashFileSource) -> Self {
        match source {
            StashFileSource::Tracked => Self::Tracked,
            StashFileSource::Index => Self::Index,
            StashFileSource::Untracked => Self::Untracked,
        }
    }
}

/// Stash 中的单个改动文件。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StashFileChangeDto {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub source: StashFileSourceDto,
}

impl From<StashFileChange> for StashFileChangeDto {
    fn from(file: StashFileChange) -> Self {
        let status = match file.status {
            CommitFileStatus::Added => "A",
            CommitFileStatus::Modified => "M",
            CommitFileStatus::Deleted => "D",
            CommitFileStatus::Renamed => "R",
            CommitFileStatus::Copied => "C",
            CommitFileStatus::TypeChanged => "T",
        };
        Self {
            path: file.path,
            original_path: file.original_path,
            status: status.to_owned(),
            source: file.source.into(),
        }
    }
}

/// 单条 Stash 的详情与文件清单。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StashDetailDto {
    pub entry: StashEntryDto,
    pub files: Vec<StashFileChangeDto>,
}

/// 读取 Stash 列表的结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StashListResult {
    pub ok: bool,
    pub stashes: Vec<StashEntryDto>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<Vec<StashEntry>>> for StashListResult {
    fn from(result: BridgeResult<Vec<StashEntry>>) -> Self {
        match result {
            Ok(items) => Self {
                ok: true,
                stashes: items.into_iter().map(Into::into).collect(),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                stashes: Vec::new(),
                error: Some(*error),
            },
        }
    }
}

/// 读取单条 Stash 详情的结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StashDetailResult {
    pub ok: bool,
    pub detail: Option<StashDetailDto>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<StashDetail>> for StashDetailResult {
    fn from(result: BridgeResult<StashDetail>) -> Self {
        match result {
            Ok(detail) => Self {
                ok: true,
                detail: Some(StashDetailDto {
                    entry: detail.entry.into(),
                    files: detail.files.into_iter().map(Into::into).collect(),
                }),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                detail: None,
                error: Some(*error),
            },
        }
    }
}

/// Stash 写操作（创建、应用、弹出、删除）的执行结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct StashActionOutcome {
    pub ok: bool,
    pub reference: Option<String>,
    pub conflicted: bool,
    pub conflicted_paths: Vec<String>,
    pub partial_warning: Option<String>,
    pub overview: Option<WorkspaceOverviewDto>,
    pub refresh_error: Option<GitError>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<StashActionResult>> for StashActionOutcome {
    fn from(result: BridgeResult<StashActionResult>) -> Self {
        match result {
            Ok(action) => Self {
                ok: true,
                reference: Some(action.reference),
                conflicted: action.conflicted,
                conflicted_paths: action.conflicted_paths,
                partial_warning: action.partial_warning,
                overview: action
                    .overview
                    .as_ref()
                    .map(WorkspaceOverviewDto::from_overview),
                refresh_error: action.refresh_error.as_ref().map(GitError::from_core),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                reference: None,
                conflicted: false,
                conflicted_paths: Vec::new(),
                partial_warning: None,
                overview: None,
                refresh_error: None,
                error: Some(*error),
            },
        }
    }
}
