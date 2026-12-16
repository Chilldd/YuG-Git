//! 桥接层与 TypeScript 之间的数据类型及结构化错误转换。

use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{CoreError, ErrorKind, RepositoryEntry, Worktree};

/// 结构化错误分类，对应核心库错误和桥接层自身的前置错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum GitErrorKind {
    /// 找不到或无法启动本机 Git。
    GitUnavailable,
    /// 目录失效、不是仓库或不再对应原工作树。
    RepositoryUnavailable,
    /// 裸仓库没有工作目录。
    BareRepositoryUnsupported,
    /// 仓库列表中没有指定工作树。
    RepositoryNotRegistered,
    /// 重新定位目标已被其他条目占用。
    RepositoryPathConflict,
    /// 请求路径或参数无效。
    InvalidRequest,
    /// Git 命令执行失败。
    GitCommandFailed,
    /// Git 输出不符合约定格式。
    InvalidGitOutput,
    /// 预览生成后版本发生变化。
    VersionChanged,
    /// 同一工作树已有提交请求执行中。
    CommitInProgress,
    /// Git 锁文件阻止写入。
    GitLocked,
    /// 提交被钩子拒绝的保留分类。
    HookRejected,
    /// 缺少 Git 提交身份。
    MissingIdentity,
    /// 无法确定提交是否已创建。
    CommitResultUnknown,
    /// 本机设置读取失败。
    SettingsReadFailed,
    /// 本机设置写入失败。
    SettingsWriteFailed,
    /// 调用前尚未完成服务初始化。
    NotInitialized,
    /// 未归类的内部错误。
    Unknown,
}

/// 可供界面展示和分类处理的错误信息。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct GitError {
    /// 错误分类。
    pub kind: GitErrorKind,
    /// 出错的操作。
    pub operation: String,
    /// 操作目标。
    pub target: String,
    /// 直接原因。
    pub reason: String,
    /// 建议的下一步处理。
    pub next_step: String,
    /// 脱敏后的 Git 诊断输出。
    pub diagnostics: Option<String>,
    /// 相关 Git 相对路径。
    pub affected_paths: Vec<String>,
}

impl GitError {
    pub(crate) fn new(
        kind: GitErrorKind,
        operation: impl Into<String>,
        target: impl Into<String>,
        reason: impl Into<String>,
        next_step: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            operation: operation.into(),
            target: target.into(),
            reason: reason.into(),
            next_step: next_step.into(),
            diagnostics: None,
            affected_paths: Vec::new(),
        }
    }

    pub(crate) fn from_core(error: &CoreError) -> Self {
        let kind = match error.kind() {
            ErrorKind::GitUnavailable => GitErrorKind::GitUnavailable,
            ErrorKind::RepositoryUnavailable => GitErrorKind::RepositoryUnavailable,
            ErrorKind::BareRepositoryUnsupported => GitErrorKind::BareRepositoryUnsupported,
            ErrorKind::RepositoryNotRegistered => GitErrorKind::RepositoryNotRegistered,
            ErrorKind::RepositoryPathConflict => GitErrorKind::RepositoryPathConflict,
            ErrorKind::InvalidRequest => GitErrorKind::InvalidRequest,
            ErrorKind::GitCommandFailed => GitErrorKind::GitCommandFailed,
            ErrorKind::InvalidGitOutput => GitErrorKind::InvalidGitOutput,
            ErrorKind::VersionChanged => GitErrorKind::VersionChanged,
            ErrorKind::CommitInProgress => GitErrorKind::CommitInProgress,
            ErrorKind::GitLocked => GitErrorKind::GitLocked,
            ErrorKind::HookRejected => GitErrorKind::HookRejected,
            ErrorKind::MissingIdentity => GitErrorKind::MissingIdentity,
            ErrorKind::CommitResultUnknown => GitErrorKind::CommitResultUnknown,
            ErrorKind::SettingsReadFailed => GitErrorKind::SettingsReadFailed,
            ErrorKind::SettingsWriteFailed => GitErrorKind::SettingsWriteFailed,
            _ => GitErrorKind::Unknown,
        };
        Self {
            kind,
            operation: error.operation().to_owned(),
            target: error.target().to_owned(),
            reason: error.reason().to_owned(),
            next_step: error.next_step().to_owned(),
            diagnostics: error.diagnostics().map(str::to_owned),
            affected_paths: error.affected_paths().to_vec(),
        }
    }

    pub(crate) fn not_initialized(operation: impl Into<String>, target: impl Into<String>) -> Self {
        Self::new(
            GitErrorKind::NotInitialized,
            operation,
            target,
            "本机 Git 服务尚未初始化",
            "先初始化 Git 服务，再重试当前操作",
        )
    }

    pub(crate) fn settings_directory_unavailable() -> Self {
        Self::new(
            GitErrorKind::SettingsReadFailed,
            "初始化本机设置",
            "应用数据目录",
            "当前运行环境没有可用的应用数据目录",
            "请在提供应用数据目录的桌面环境中运行，或确认运行环境配置后重试",
        )
    }

    pub(crate) fn repository_not_registered(
        operation: impl Into<String>,
        id: impl Into<String>,
    ) -> Self {
        Self::new(
            GitErrorKind::RepositoryNotRegistered,
            operation,
            id,
            "仓库列表中不存在该工作树",
            "刷新仓库列表后重新选择",
        )
    }

    pub(crate) fn internal(
        operation: impl Into<String>,
        target: impl Into<String>,
        reason: impl Into<String>,
    ) -> Self {
        Self::new(
            GitErrorKind::Unknown,
            operation,
            target,
            reason,
            "重试当前操作；若仍然失败，请重新初始化 Git 服务",
        )
    }
}

/// 服务初始化结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct InitializeResult {
    /// 是否初始化成功。
    pub ok: bool,
    /// 失败原因。
    pub error: Option<GitError>,
}

impl InitializeResult {
    pub(crate) fn from_result(result: Result<(), GitError>) -> Self {
        match result {
            Ok(()) => Self {
                ok: true,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                error: Some(error),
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
    pub(crate) fn from_result(result: Result<String, GitError>) -> Self {
        match result {
            Ok(version) => Self {
                ok: true,
                version: Some(version),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                version: None,
                error: Some(error),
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
    pub(crate) fn from_entry(entry: &RepositoryEntry) -> Result<Self, GitError> {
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
    pub(crate) fn from_result(result: Result<Vec<RepositoryDto>, GitError>) -> Self {
        match result {
            Ok(repositories) => Self {
                ok: true,
                repositories,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                repositories: Vec::new(),
                error: Some(error),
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
    pub(crate) fn from_worktree(worktree: &Worktree, operation: &str) -> Result<Self, GitError> {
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
    pub(crate) fn from_result(result: Result<WorktreeDto, GitError>) -> Self {
        match result {
            Ok(worktree) => Self {
                ok: true,
                worktree: Some(worktree),
                error: None,
            },
            Err(error) => Self {
                ok: false,
                worktree: None,
                error: Some(error),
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
    pub(crate) fn from_result(result: Result<(), GitError>) -> Self {
        match result {
            Ok(()) => Self {
                ok: true,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                error: Some(error),
            },
        }
    }
}
