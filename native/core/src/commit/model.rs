use std::path::PathBuf;

use crate::error::CoreError;
use crate::settings::RepositoryId;

/// 生成提交预览时选择的提交说明与文件路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitSelection {
    /// 完整提交说明，不能为空或仅包含空白。
    pub message: String,
    /// 选中的 `FileStatus.path` 列表；重命名状态项会自动展开为旧、新两个路径。
    /// 追加到上次提交（Amend）时允许为空，表示仅修改提交说明。
    pub paths: Vec<String>,
    /// 是否追加到上次提交（Amend）。
    pub amend: bool,
}

/// Git 索引、大小写无关的工作区内容或提交树中的单个文件条目。
///
/// `object_id` 是按 Git 换行与过滤规则计算出的 blob 摘要，不是磁盘原始字节的摘要。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntrySnapshot {
    /// Git 模式，例如 `100644` 或 `100755`。
    pub mode: String,
    pub object_id: String,
}

/// 单个路径在本次提交中产生的改动类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitPathAction {
    Added,
    Modified,
    Deleted,
}

/// 选中状态项在本次提交中的整体改动类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitFileAction {
    Added,
    Modified,
    Deleted,
    Renamed,
}

/// 选中项中一个具体路径的快照；重命名会同时包含旧、新两端。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitPathPreview {
    /// Git 相对路径，使用 `/` 分隔。
    pub path: String,
    pub action: CommitPathAction,
    /// 预览生成时的暂存区条目；未跟踪或暂存删除时为 `None`。
    pub staged: Option<FileEntrySnapshot>,
    /// 将要提交的工作区内容摘要；删除时用 `None` 表示路径缺失。
    pub worktree: Option<FileEntrySnapshot>,
}

/// 选中状态项的提交预览。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitFilePreview {
    /// 状态项路径；重命名时为新路径。
    pub path: String,
    /// 重命名前的旧路径。
    pub original_path: Option<String>,
    pub action: CommitFileAction,
    /// 实际参与提交校验与写入的路径快照；重命名包含旧、新两端。
    pub paths: Vec<CommitPathPreview>,
}

/// 一次提交预览，绑定生成时的原工作树、分支、HEAD、路径版本和提交说明。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitPreview {
    pub worktree_id: RepositoryId,
    pub worktree_root: PathBuf,
    pub branch: String,
    /// 生成预览时的 HEAD 提交 ID；尚无提交的分支为 `None`。
    pub head: Option<String>,
    /// 是否为追加到上次提交（Amend）。
    pub amend: bool,
    /// 预期新提交的父提交 ID 列表；普通提交为 `[head]`（或首次提交为空），Amend 为原 `HEAD` 的父提交。
    pub expected_parents: Vec<String>,
    /// Amend 时上游已存在且本地领先数为 0，提示上次提交可能已推送至远端。
    pub rewrite_published_warning: bool,
    pub message: String,
    /// 按选择顺序排列的文件预览。
    pub files: Vec<CommitFilePreview>,
}

/// 不可变提交请求，只能由后端生成的提交预览构造。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitRequest {
    preview: CommitPreview,
}

impl CommitRequest {
    pub fn new(preview: CommitPreview) -> Self {
        Self { preview }
    }

    pub fn preview(&self) -> &CommitPreview {
        &self.preview
    }

    pub(crate) fn into_preview(self) -> CommitPreview {
        self.preview
    }
}

impl From<CommitPreview> for CommitRequest {
    fn from(preview: CommitPreview) -> Self {
        Self::new(preview)
    }
}

/// 提交树中单个路径的预期条目与实际条目差异。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitTreeDifference {
    pub path: String,
    /// 按预览计算出的提交树条目；预期路径不存在时为 `None`。
    pub expected: Option<FileEntrySnapshot>,
    /// 实际新提交中的条目；实际路径不存在时为 `None`。
    pub actual: Option<FileEntrySnapshot>,
}

/// 新提交与预览不一致的具体内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitVerificationMismatch {
    pub expected_branch: String,
    pub actual_branch: Option<String>,
    pub expected_parents: Vec<String>,
    pub actual_parents: Vec<String>,
    pub differences: Vec<CommitTreeDifference>,
}

/// 提交成功后对新提交父提交、分支和实际文件树的核对结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommitVerification {
    /// 分支、父提交和实际改动路径及内容均与预览一致。
    Matched,
    /// 提交已创建，但实际结果与预览不一致；不重写历史。
    Mismatched(CommitVerificationMismatch),
    /// 提交命令成功，但无法读取足够信息完成核对。
    Unavailable { error: CoreError },
}

impl CommitVerification {
    pub fn is_matched(&self) -> bool {
        matches!(self, Self::Matched)
    }
}

/// 已创建的提交及其核对结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommittedCommit {
    pub commit_id: String,
    /// 提交目标分支名称。
    pub branch: String,
    /// 新提交的父提交 ID；首次提交为空。
    pub parent_ids: Vec<String>,
    pub verification: CommitVerification,
}
