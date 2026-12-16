use std::fmt;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// 本机仓库列表中工作树的稳定标识，与工作树根目录路径分开保存。
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RepositoryId(String);

impl RepositoryId {
    pub(crate) fn new(value: String) -> Self {
        Self(value)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for RepositoryId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// 仓库列表中的一项；路径始终是规范化后的工作树根目录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryEntry {
    pub id: RepositoryId,
    pub path: PathBuf,
    pub pinned: bool,
}

/// 按工作树保存的提交草稿，不包含 Git 文件内容或版本状态缓存。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CommitDraft {
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub selected_paths: Vec<String>,
}
