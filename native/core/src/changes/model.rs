/// 读取文件差异时指定的比较双方。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffComparison {
    /// 当前提交与工作区比较；首次提交前以空目录为当前提交。
    HeadToWorktree,
    /// 当前提交与暂存区比较；首次提交前与空目录比较。
    HeadToIndex,
    /// 暂存区与工作区比较。
    IndexToWorktree,
}

/// 文本差异预览的字节上限；超过后保留有效前缀并显式标记截断。
pub const DIFF_PREVIEW_LIMIT_BYTES: usize = 128 * 1024;
/// 用户主动加载时的硬上限，不缓存扩大后的补丁。
pub const DIFF_LARGE_LIMIT_BYTES: usize = 1024 * 1024;

/// 一次文件差异读取的结果内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiffContent {
    Text { patch: String, truncated: bool },
    Binary { summary: String },
    Limited { reason: String },
}

/// 指定工作树、文件及比较双方后按需读取的差异。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDiff {
    /// 当前状态项中的路径；重命名时为新路径。
    pub path: String,
    /// 重命名或复制前的原路径。
    pub original_path: Option<String>,
    pub comparison: DiffComparison,
    pub content: DiffContent,
}
