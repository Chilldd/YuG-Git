use super::GitError;
use crate::model::BridgeResult;
use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{CommitDetail, CommitFileStatus, CommitSummary, HistoryPage, HistoryScope};

/// 历史查询范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum HistoryScopeDto {
    CurrentHead,
    AllBranches,
    Branch,
}

impl HistoryScopeDto {
    pub(crate) fn into_core(self, branch: Option<String>) -> HistoryScope {
        match self {
            Self::CurrentHead => HistoryScope::CurrentHead,
            Self::AllBranches => HistoryScope::AllBranches,
            Self::Branch => HistoryScope::Branch(branch.unwrap_or_default()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SummaryDto {
    pub id: String,
    pub parent_ids: Vec<String>,
    pub branches: Vec<String>,
    pub tags: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub message: String,
}

impl From<CommitSummary> for SummaryDto {
    fn from(c: CommitSummary) -> Self {
        Self {
            id: c.id,
            parent_ids: c.parent_ids,
            branches: c.branches,
            tags: c.tags,
            author_name: c.author_name,
            author_email: c.author_email,
            author_time: c.author_time,
            message: c.message,
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PageDto {
    pub start_commit: Option<String>,
    pub commits: Vec<SummaryDto>,
    pub next_offset: Option<usize>,
    pub scan_truncated: bool,
}
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PageResult {
    pub ok: bool,
    pub page: Option<PageDto>,
    pub error: Option<GitError>,
}
impl From<BridgeResult<HistoryPage>> for PageResult {
    fn from(result: BridgeResult<HistoryPage>) -> Self {
        match result {
            Ok(page) => Self {
                ok: true,
                page: Some(PageDto {
                    start_commit: page.start_commit,
                    commits: page.commits.into_iter().map(Into::into).collect(),
                    next_offset: page.next_offset,
                    scan_truncated: page.scan_truncated,
                }),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                page: None,
                error: Some(*error),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HistoryFileDto {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
}
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DetailDto {
    pub commit: SummaryDto,
    pub parent_id: Option<String>,
    pub files: Vec<HistoryFileDto>,
}
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DetailResult {
    pub ok: bool,
    pub detail: Option<DetailDto>,
    pub error: Option<GitError>,
}
impl From<BridgeResult<CommitDetail>> for DetailResult {
    fn from(result: BridgeResult<CommitDetail>) -> Self {
        let detail = match result {
            Ok(d) => d,
            Err(error) => {
                return Self {
                    ok: false,
                    detail: None,
                    error: Some(*error),
                };
            }
        };
        let files = detail
            .files
            .into_iter()
            .map(|file| {
                let status = match file.status {
                    CommitFileStatus::Added => "A",
                    CommitFileStatus::Modified => "M",
                    CommitFileStatus::Deleted => "D",
                    CommitFileStatus::Renamed => "R",
                    CommitFileStatus::Copied => "C",
                    CommitFileStatus::TypeChanged => "T",
                };
                HistoryFileDto {
                    path: file.path,
                    original_path: file.original_path,
                    status: status.to_owned(),
                }
            })
            .collect();
        Self {
            ok: true,
            detail: Some(DetailDto {
                commit: detail.commit.into(),
                parent_id: detail.base.parent_id().map(str::to_owned),
                files,
            }),
            error: None,
        }
    }
}
