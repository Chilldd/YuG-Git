use nsh_core::prelude::JsObject;
use yug_git_core::{FetchResult, PullResult, PushResult, RemoteSyncRefresh};

use super::{BridgeResult, GitError, WorkspaceOverviewDto};

fn split_refresh(
    refresh: RemoteSyncRefresh,
) -> (Option<WorkspaceOverviewDto>, Option<GitError>) {
    match refresh {
        RemoteSyncRefresh::Refreshed(ov) => (Some(WorkspaceOverviewDto::from_overview(&ov)), None),
        RemoteSyncRefresh::Failed(err) => (None, Some(GitError::from_core(&err))),
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PullOutcome {
    pub ok: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub before_head: Option<String>,
    pub after_head: Option<String>,
    pub updated: bool,
    pub overview: Option<WorkspaceOverviewDto>,
    pub refresh_error: Option<GitError>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<PullResult>> for PullOutcome {
    fn from(result: BridgeResult<PullResult>) -> Self {
        match result {
            Ok(pulled) => {
                let (overview, refresh_error) = split_refresh(pulled.refresh);
                Self {
                    ok: true,
                    branch: Some(pulled.branch),
                    upstream: Some(pulled.upstream),
                    before_head: Some(pulled.before_head),
                    after_head: Some(pulled.after_head),
                    updated: pulled.updated,
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                branch: None,
                upstream: None,
                before_head: None,
                after_head: None,
                updated: false,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PushOutcome {
    pub ok: bool,
    pub branch: Option<String>,
    pub remote: Option<String>,
    pub remote_branch: Option<String>,
    pub published: bool,
    pub overview: Option<WorkspaceOverviewDto>,
    pub refresh_error: Option<GitError>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<PushResult>> for PushOutcome {
    fn from(result: BridgeResult<PushResult>) -> Self {
        match result {
            Ok(pushed) => {
                let (overview, refresh_error) = split_refresh(pushed.refresh);
                Self {
                    ok: true,
                    branch: Some(pushed.branch),
                    remote: Some(pushed.remote),
                    remote_branch: Some(pushed.remote_branch),
                    published: pushed.published,
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                branch: None,
                remote: None,
                remote_branch: None,
                published: false,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct FetchOutcome {
    pub ok: bool,
    pub overview: Option<WorkspaceOverviewDto>,
    pub refresh_error: Option<GitError>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<FetchResult>> for FetchOutcome {
    fn from(result: BridgeResult<FetchResult>) -> Self {
        match result {
            Ok(fetched) => {
                let (overview, refresh_error) = split_refresh(fetched.refresh);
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
