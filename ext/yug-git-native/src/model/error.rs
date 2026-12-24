//! 桥接层结构化错误类型及核心库错误映射。

use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{CoreError, ErrorKind};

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
    /// 目标本地分支包含尚未合并的提交，普通删除被拒绝。
    BranchNotMerged,
    /// 非强制移除工作树时检测到未提交改动或未跟踪文件。
    WorktreeDirty,
    /// 目标工作树处于锁定状态，拒绝移除。
    WorktreeLocked,
    /// 切换分支、合并或拉取因本地未提交改动或未跟踪文件将被覆盖而受阻。
    LocalChangesBlocked,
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
    ) -> Box<Self> {
        Box::new(Self {
            kind,
            operation: operation.into(),
            target: target.into(),
            reason: reason.into(),
            next_step: next_step.into(),
            diagnostics: None,
            affected_paths: Vec::new(),
        })
    }

    pub(crate) fn map_error_kind(kind: ErrorKind) -> GitErrorKind {
        match kind {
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
            ErrorKind::BranchNotMerged => GitErrorKind::BranchNotMerged,
            ErrorKind::WorktreeDirty => GitErrorKind::WorktreeDirty,
            ErrorKind::WorktreeLocked => GitErrorKind::WorktreeLocked,
            ErrorKind::LocalChangesBlocked => GitErrorKind::LocalChangesBlocked,
            _ => GitErrorKind::Unknown,
        }
    }

    pub(crate) fn from_core(error: &CoreError) -> Self {
        Self {
            kind: Self::map_error_kind(error.kind()),
            operation: error.operation().to_owned(),
            target: error.target().to_owned(),
            reason: error.reason().to_owned(),
            next_step: error.next_step().to_owned(),
            diagnostics: error.diagnostics().map(str::to_owned),
            affected_paths: error.affected_paths().to_vec(),
        }
    }

    pub(crate) fn not_initialized(
        operation: impl Into<String>,
        target: impl Into<String>,
    ) -> Box<Self> {
        Self::new(
            GitErrorKind::NotInitialized,
            operation,
            target,
            "本机 Git 服务尚未初始化",
            "先初始化 Git 服务，再重试当前操作",
        )
    }

    pub(crate) fn settings_directory_unavailable() -> Box<Self> {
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
    ) -> Box<Self> {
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
    ) -> Box<Self> {
        Self::new(
            GitErrorKind::Unknown,
            operation,
            target,
            reason,
            "重试当前操作；若仍然失败，请重新初始化 Git 服务",
        )
    }
}

impl From<CoreError> for Box<GitError> {
    fn from(error: CoreError) -> Self {
        Box::new(GitError::from_core(&error))
    }
}
