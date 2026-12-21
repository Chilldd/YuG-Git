use nsh_core::prelude::JsObject;
use yug_git_core::DiscardResult;

use super::overview::split_refresh;
use super::{BridgeResult, GitError, WorkspaceOverviewDto};

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DiscardOutcome {
    pub ok: bool,
    pub path: Option<String>,
    pub overview: Option<WorkspaceOverviewDto>,
    pub refresh_error: Option<GitError>,
    pub error: Option<GitError>,
}

impl From<BridgeResult<DiscardResult>> for DiscardOutcome {
    fn from(result: BridgeResult<DiscardResult>) -> Self {
        match result {
            Ok(discarded) => {
                let (overview, refresh_error) = split_refresh(discarded.refresh);
                Self {
                    ok: true,
                    path: Some(discarded.path),
                    overview,
                    refresh_error,
                    error: None,
                }
            }
            Err(err) => Self {
                ok: false,
                path: None,
                overview: None,
                refresh_error: None,
                error: Some(*err),
            },
        }
    }
}
