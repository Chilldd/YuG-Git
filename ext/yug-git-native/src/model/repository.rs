//! 仓库列表、工作树标识、通用结果与系统单目录选择转换。

use crate::model::BridgeResult;
use std::path::PathBuf;

use nsh_core::file_dialog::OpenDialog;
use nsh_core::prelude::JsObject;
use yug_git_core::{RepositoryEntry, Worktree};

use super::error::{GitError, GitErrorKind};

/// 服务初始化结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct InitializeResult {
    /// 是否初始化成功。
    pub ok: bool,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl InitializeResult {
    pub(crate) fn from_result(result: BridgeResult<()>) -> Self {
        match result {
            Ok(()) => Self {
                ok: true,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                error: Some(*error),
            },
        }
    }
}

/// Git 版本读取结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct GitVersionResult {
    /// 是否读取成功。
    pub ok: bool,
    /// Git 版本文本。
    pub version: Option<String>,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl GitVersionResult {
    pub(crate) fn from_result(result: BridgeResult<String>) -> Self {
        match result {
            Ok(version) => Self {
                ok: true,
                version: Some(version),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                version: None,
                error: Some(*error),
            },
        }
    }
}

/// 仓库列表中的一项。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RepositoryDto {
    /// 仓库稳定标识。
    pub id: String,
    /// 规范化后的工作树根目录。
    pub path: String,
    /// 是否置顶。
    pub pinned: bool,
}

impl RepositoryDto {
    pub(crate) fn from_entry(entry: &RepositoryEntry) -> BridgeResult<Self> {
        let path = entry.path.to_str().ok_or_else(|| {
            GitError::new(
                GitErrorKind::InvalidGitOutput,
                "读取仓库列表",
                entry.id.as_str(),
                "仓库路径无法表示为 UTF-8",
                "在设置中重新定位该仓库，或移出无法表示的条目后重试",
            )
        })?;
        Ok(Self {
            id: entry.id.as_str().to_owned(),
            path: path.to_owned(),
            pinned: entry.pinned,
        })
    }
}

/// 仓库列表读取结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RepositoriesResult {
    /// 是否读取成功。
    pub ok: bool,
    /// 仓库列表。
    pub repositories: Vec<RepositoryDto>,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl RepositoriesResult {
    pub(crate) fn from_result(result: BridgeResult<Vec<RepositoryDto>>) -> Self {
        match result {
            Ok(repositories) => Self {
                ok: true,
                repositories,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                repositories: Vec::new(),
                error: Some(*error),
            },
        }
    }
}

/// 已打开的工作树。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WorktreeDto {
    /// 工作树标识。
    pub id: String,
    /// 规范化后的工作树根目录。
    pub root: String,
}

impl WorktreeDto {
    pub(crate) fn from_worktree(worktree: &Worktree, operation: &str) -> BridgeResult<Self> {
        let root = worktree.root().to_str().ok_or_else(|| {
            GitError::new(
                GitErrorKind::Unknown,
                operation,
                worktree.id().as_str(),
                "工作树路径无法表示为 UTF-8",
                "确认目录路径编码后重新选择该仓库",
            )
        })?;
        Ok(Self {
            id: worktree.id().as_str().to_owned(),
            root: root.to_owned(),
        })
    }
}

/// 工作树操作结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WorktreeResult {
    /// 是否操作成功。
    pub ok: bool,
    /// 工作树信息。
    pub worktree: Option<WorktreeDto>,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl WorktreeResult {
    pub(crate) fn from_result(result: BridgeResult<WorktreeDto>) -> Self {
        match result {
            Ok(worktree) => Self {
                ok: true,
                worktree: Some(worktree),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                worktree: None,
                error: Some(*error),
            },
        }
    }
}

/// 无返回值操作的结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct OperationResult {
    /// 是否操作成功。
    pub ok: bool,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl OperationResult {
    pub(crate) fn from_result(result: BridgeResult<()>) -> Self {
        match result {
            Ok(()) => Self {
                ok: true,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                error: Some(*error),
            },
        }
    }
}

/// 目录选择结果；取消时成功但没有目录。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PickFolderResult {
    /// 选择流程是否正常完成。
    pub ok: bool,
    /// 用户选中的单个目录；取消时为空。
    pub folder: Option<String>,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl PickFolderResult {
    pub(crate) fn from_result(result: BridgeResult<Option<String>>) -> Self {
        match result {
            Ok(folder) => Self {
                ok: true,
                folder,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                folder: None,
                error: Some(*error),
            },
        }
    }
}

/// 构造单目录选择对话框。
pub(crate) fn folder_dialog() -> OpenDialog {
    OpenDialog::folders()
        .multiple(false)
        .title("选择 Git 仓库目录")
}

/// 将系统目录选择结果收敛为单个 UTF-8 路径；空列表视为取消。
pub(crate) fn single_folder(paths: Option<Vec<PathBuf>>) -> BridgeResult<Option<String>> {
    let Some(paths) = paths else {
        return Ok(None);
    };
    let Some(path) = paths.into_iter().next() else {
        return Ok(None);
    };
    match path.into_os_string().into_string() {
        Ok(folder) => Ok(Some(folder)),
        Err(_) => Err(GitError::new(
            GitErrorKind::InvalidRequest,
            "选择仓库目录",
            "系统目录选择框",
            "所选目录路径无法表示为 UTF-8",
            "选择一个路径编码可表示的本地目录后重试",
        )),
    }
}
