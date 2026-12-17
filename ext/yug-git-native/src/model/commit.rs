use super::{GitError, GitErrorKind};
use crate::model::BridgeResult;
use nsh_core::prelude::JsObject;
use yug_git_core::{CommitDraft, CommitFileAction, CommitPreview};

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DraftDto {
    pub message: String,
    pub selected_paths: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DraftResult {
    pub ok: bool,
    pub draft: Option<DraftDto>,
    pub error: Option<GitError>,
}
impl From<BridgeResult<Option<CommitDraft>>> for DraftResult {
    fn from(result: BridgeResult<Option<CommitDraft>>) -> Self {
        match result {
            Ok(draft) => Self {
                ok: true,
                draft: draft.map(|d| DraftDto {
                    message: d.message,
                    selected_paths: d.selected_paths,
                }),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                draft: None,
                error: Some(*error),
            },
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PreviewFile {
    pub path: String,
    pub original_path: Option<String>,
    pub action: String,
}
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PreviewDto {
    pub token: String,
    pub root: String,
    pub branch: String,
    pub head: Option<String>,
    pub amend: bool,
    pub rewrite_published_warning: bool,
    pub message: String,
    pub files: Vec<PreviewFile>,
}
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PreviewResult {
    pub ok: bool,
    pub preview: Option<PreviewDto>,
    pub error: Option<GitError>,
}

/// 一个窗口只允许确认当前预览。先分配序号，再开始后台读取。
#[derive(Default)]
pub(crate) struct PreviewSlot {
    generation: u64,
    snapshot: Option<CommitPreview>,
}
impl PreviewSlot {
    pub fn invalidate(&mut self) -> u64 {
        self.generation += 1;
        self.snapshot = None;
        self.generation
    }
    pub fn take(&mut self, id: &str, token: &str) -> BridgeResult<yug_git_core::CommitRequest> {
        if token != self.generation.to_string()
            || self
                .snapshot
                .as_ref()
                .is_none_or(|p| p.worktree_id.as_str() != id)
        {
            return Err(Self::expired());
        }
        self.snapshot
            .take()
            .map(yug_git_core::CommitRequest::new)
            .ok_or_else(Self::expired)
    }
    fn expired() -> Box<GitError> {
        GitError::new(
            GitErrorKind::InvalidRequest,
            "确认提交",
            "提交预览",
            "预览已失效",
            "请重新预览后确认",
        )
    }
    pub fn finish(
        &mut self,
        generation: u64,
        result: BridgeResult<CommitPreview>,
    ) -> PreviewResult {
        let result = result.and_then(|preview| {
            if self.generation != generation {
                return Err(Self::expired());
            }
            let dto = PreviewDto {
                token: generation.to_string(),
                root: preview.worktree_root.display().to_string(),
                branch: preview.branch.clone(),
                head: preview.head.clone(),
                amend: preview.amend,
                rewrite_published_warning: preview.rewrite_published_warning,
                message: preview.message.clone(),
                files: preview
                    .files
                    .iter()
                    .map(|f| PreviewFile {
                        path: f.path.clone(),
                        original_path: f.original_path.clone(),
                        action: match f.action {
                            CommitFileAction::Added => "新增",
                            CommitFileAction::Modified => "修改",
                            CommitFileAction::Deleted => "删除",
                            CommitFileAction::Renamed => "重命名",
                        }
                        .to_owned(),
                    })
                    .collect(),
            };
            self.snapshot = Some(preview);
            Ok(dto)
        });
        match result {
            Ok(preview) => PreviewResult {
                ok: true,
                preview: Some(preview),
                error: None,
            },
            Err(error) => PreviewResult {
                ok: false,
                preview: None,
                error: Some(*error),
            },
        }
    }
}
