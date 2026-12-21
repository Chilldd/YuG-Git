use crate::changes::DiffContent;

/// 本地历史查询范围。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum HistoryScope {
    /// 从当前 HEAD 可达的提交历史（默认）。
    #[default]
    CurrentHead,
    /// 全部分支（及当前 HEAD，如存在）的联合拓扑历史。
    AllBranches,
    /// 指定本地分支可达的提交历史。
    Branch(String),
}

/// 历史分页请求。
///
/// 从当前 HEAD 开始查询时 `start_commit` 为 `None`；继续翻页时必须传入
/// 上一页返回的 `start_commit`，使所有页固定在同一份历史起点上。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryRequest {
    /// 固定的起始提交 ID；`None` 表示在本次请求开始时按 `scope` 确定起点。
    pub start_commit: Option<String>,
    /// 查询范围（当前 HEAD、全部分支或指定本地分支）。
    pub scope: HistoryScope,
    /// 可选的全仓库搜索关键词（匹配 SHA 前缀、作者名、作者邮箱或首行主题）。
    pub query: Option<String>,
    /// 从起始提交的历史中跳过的提交数量。
    pub offset: usize,
    /// 本页最多返回的提交数量，必须大于 0。
    pub limit: usize,
}

/// 一次历史分页查询的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryPage {
    /// 本次查询固定的起始提交 ID；仓库尚无提交或全分支查询时为 `None`。
    pub start_commit: Option<String>,
    /// 按 Git 拓扑顺序从新到旧排列的提交摘要。
    pub commits: Vec<CommitSummary>,
    /// 还有更多提交时，下一页请求应使用的 `offset`；没有更多提交时为 `None`。
    pub next_offset: Option<usize>,
    /// 全仓库搜索在达到扫描上限（50,000 条）时提前截断且未满当前页时为 `true`。
    pub scan_truncated: bool,
}

/// 历史列表中的提交摘要。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitSummary {
    /// 完整提交 ID。
    pub id: String,
    /// 完整父提交 ID 列表，保持 Git 中的父提交顺序；根提交为空。
    pub parent_ids: Vec<String>,
    /// 指向该提交的本地分支名称，按名称排序。
    pub branches: Vec<String>,
    /// 指向该提交的标签名称（含附注标签解析后的目标），按名称排序。
    pub tags: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    /// 作者时间的 Unix 时间戳（秒）。
    pub author_time: i64,
    /// 完整提交说明，保留内部换行并去掉末尾换行。
    pub message: String,
}

/// 历史提交差异的比较基准。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommitBase {
    /// 首次提交没有父提交，以空目录为比较基准。
    EmptyTree,
    /// 与指定父提交比较；默认使用第一父提交。
    Parent { commit_id: String },
}

impl CommitBase {
    pub fn parent_id(&self) -> Option<&str> {
        match self {
            Self::EmptyTree => None,
            Self::Parent { commit_id } => Some(commit_id),
        }
    }
}

/// 历史提交中单个文件的改动类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitFileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
}

/// 某个提交相对比较基准的单个改动文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitFileChange {
    /// 当前提交中的路径；重命名或复制时为重命名后的新路径。
    pub path: String,
    /// 重命名或复制前的旧路径。
    pub original_path: Option<String>,
    pub status: CommitFileStatus,
}

/// 单个提交的详情：元数据、默认比较基准和改动文件列表。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitDetail {
    pub commit: CommitSummary,
    /// 默认比较基准：首次提交为空目录，其余为第一父提交。
    pub base: CommitBase,
    pub files: Vec<CommitFileChange>,
}

/// 按提交、比较父提交和路径读取的历史文件差异。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitFileDiff {
    pub commit_id: String,
    /// 实际使用的比较基准。
    pub base: CommitBase,
    pub path: String,
    pub original_path: Option<String>,
    pub content: DiffContent,
}
