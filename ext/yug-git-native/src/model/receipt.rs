use super::{GitError, WorkspaceOverviewDto};
use crate::model::BridgeResult;
use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{CommitRefresh, CommitResult, CommitVerification, FileEntrySnapshot};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PropEnum)]
pub enum Verification {
    Matched,
    Mismatched,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct EntryDifference {
    pub path: String,
    pub expected: Option<String>,
    pub actual: Option<String>,
}

fn entry(value: Option<FileEntrySnapshot>) -> Option<String> {
    value.map(|v| format!("{} {}", v.mode, v.object_id))
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ReceiptDto {
    pub commit_id: String,
    pub branch: String,
    pub parent_ids: Vec<String>,
    pub verification: Verification,
    pub differences: Vec<EntryDifference>,
    pub verification_error: Option<GitError>,
    pub overview: Option<WorkspaceOverviewDto>,
    pub refresh_error: Option<GitError>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct CommitOutcome {
    pub ok: bool,
    pub committed: Option<ReceiptDto>,
    pub error: Option<GitError>,
}

impl From<CommitResult> for ReceiptDto {
    fn from(result: CommitResult) -> Self {
        let c = result.committed;
        let mut differences = Vec::new();
        let mut verification_error = None;
        let verification = match c.verification {
            CommitVerification::Matched => Verification::Matched,
            CommitVerification::Unavailable { error } => {
                verification_error = Some(GitError::from_core(&error));
                Verification::Unavailable
            }
            CommitVerification::Mismatched(m) => {
                if m.expected_branch != m.actual_branch.as_deref().unwrap_or_default() {
                    differences.push(EntryDifference {
                        path: "分支".into(),
                        expected: Some(m.expected_branch),
                        actual: m.actual_branch,
                    });
                }
                if m.expected_parents != m.actual_parents {
                    differences.push(EntryDifference {
                        path: "父提交".into(),
                        expected: Some(m.expected_parents.join(", ")),
                        actual: Some(m.actual_parents.join(", ")),
                    });
                }
                differences.extend(m.differences.into_iter().map(|d| EntryDifference {
                    path: d.path,
                    expected: entry(d.expected),
                    actual: entry(d.actual),
                }));
                Verification::Mismatched
            }
        };
        let (overview, refresh_error) = match result.refresh {
            CommitRefresh::Refreshed(ov) => (Some(WorkspaceOverviewDto::from_overview(&ov)), None),
            CommitRefresh::Failed(error) => (None, Some(GitError::from_core(&error))),
        };
        Self {
            commit_id: c.commit_id,
            branch: c.branch,
            parent_ids: c.parent_ids,
            verification,
            differences,
            verification_error,
            overview,
            refresh_error,
        }
    }
}

impl From<BridgeResult<CommitResult>> for CommitOutcome {
    fn from(result: BridgeResult<CommitResult>) -> Self {
        match result {
            Ok(c) => Self {
                ok: true,
                committed: Some(c.into()),
                error: None,
            },
            Err(e) => Self {
                ok: false,
                committed: None,
                error: Some(*e),
            },
        }
    }
}
