use super::GitError;
use crate::model::BridgeResult;
use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{DiffComparison, DiffContent};
/// 比较的两个版本。
#[derive(Debug, Clone, Copy, PartialEq, PropEnum)]
pub enum Comparison {
    HeadToWorktree,
    HeadToIndex,
    IndexToWorktree,
}
impl From<Comparison> for DiffComparison {
    fn from(c: Comparison) -> Self {
        match c {
            Comparison::HeadToWorktree => Self::HeadToWorktree,
            Comparison::HeadToIndex => Self::HeadToIndex,
            Comparison::IndexToWorktree => Self::IndexToWorktree,
        }
    }
}
/// 文本补丁、二进制摘要或受限原因。
#[derive(Debug, Clone, PartialEq, PropEnum)]
pub enum ContentKind {
    Text,
    Binary,
    Limited,
}
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiffPayload {
    pub kind: ContentKind,
    pub text: String,
    pub truncated: bool,
}
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DiffResult {
    pub ok: bool,
    pub content: Option<DiffPayload>,
    pub error: Option<GitError>,
}
impl DiffResult {
    pub(crate) fn from_result(result: BridgeResult<DiffContent>) -> Self {
        match result {
            Err(error) => Self {
                ok: false,
                content: None,
                error: Some(*error),
            },
            Ok(content) => {
                let (kind, text, truncated) = match content {
                    DiffContent::Text { patch, truncated } => (ContentKind::Text, patch, truncated),
                    DiffContent::Binary { summary } => (ContentKind::Binary, summary, false),
                    DiffContent::Limited { reason } => (ContentKind::Limited, reason, false),
                };
                Self {
                    ok: true,
                    content: Some(DiffPayload {
                        kind,
                        text,
                        truncated,
                    }),
                    error: None,
                }
            }
        }
    }
}
