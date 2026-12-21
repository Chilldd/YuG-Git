use std::fmt;

/// 预期错误的分类。
///
/// 调用方应按分类展示原因和下一步，并保留兜底分支。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ErrorKind {
    /// 找不到或无法启动本机 Git。
    GitUnavailable,
    /// 目录已失效、不是仓库或不再对应原来的工作树。
    RepositoryUnavailable,
    /// 目标是没有工作目录的裸仓库。
    BareRepositoryUnsupported,
    /// 仓库列表中不存在指定的工作树。
    RepositoryNotRegistered,
    /// 重新定位后的工作树根目录已被另一个条目占用。
    RepositoryPathConflict,
    /// 请求中的文件路径不在当前工作树状态清单中，或不是可读取的文件。
    InvalidRequest,
    /// Git 命令正常启动但以失败状态退出。
    GitCommandFailed,
    /// Git 输出不符合当前命令约定的机器格式。
    InvalidGitOutput,
    /// 当前分支、HEAD、工作树状态或所选文件版本与提交预览不一致。
    VersionChanged,
    /// 同一工作树已有另一个提交请求正在执行。
    CommitInProgress,
    /// Git 锁文件被其他操作占用，未执行提交写入。
    GitLocked,
    /// 提交被 Git 钩子拒绝（保留分类；当前不根据提交退出码单独推断）。
    HookRejected,
    /// 找不到或无法确定 Git 提交身份。
    MissingIdentity,
    /// 无法确定提交是否已创建，需要重新读取历史和暂存区核对。
    CommitResultUnknown,
    /// 本机设置文件无法读取或解析。
    SettingsReadFailed,
    /// 本机设置文件无法写入或替换。
    SettingsWriteFailed,
    /// 目标本地分支包含尚未合并的提交，普通删除被拒绝。
    BranchNotMerged,
    /// 非强制移除工作树时检测到未提交改动或未跟踪文件。
    WorktreeDirty,
    /// 目标工作树处于锁定状态，拒绝移除。
    WorktreeLocked,
    /// 切换分支、合并或拉取因本地未提交改动或未跟踪文件将被覆盖而受阻。
    LocalChangesBlocked,
}

/// 核心库对外返回的错误，包含操作、目标、原因和下一步建议。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreError {
    kind: ErrorKind,
    details: Box<ErrorDetails>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ErrorDetails {
    operation: String,
    target: String,
    reason: String,
    next_step: String,
    diagnostics: Option<String>,
    paths: Vec<String>,
}

impl CoreError {
    pub(crate) fn new(
        kind: ErrorKind,
        operation: impl Into<String>,
        target: impl Into<String>,
        reason: impl Into<String>,
        next_step: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            details: Box::new(ErrorDetails {
                operation: operation.into(),
                target: target.into(),
                reason: reason.into(),
                next_step: next_step.into(),
                diagnostics: None,
                paths: Vec::new(),
            }),
        }
    }

    pub(crate) fn with_stderr(mut self, stderr: &[u8]) -> Self {
        if let Some(text) = sanitize_diagnostics(stderr) {
            self.details.diagnostics = Some(text);
        }
        self
    }

    pub(crate) fn with_paths(mut self, paths: Vec<String>) -> Self {
        self.details.paths = paths;
        self
    }

    pub(crate) fn extend_paths(mut self, paths: impl IntoIterator<Item = String>) -> Self {
        for path in paths {
            if !self.details.paths.contains(&path) {
                self.details.paths.push(path);
            }
        }
        self
    }

    pub fn kind(&self) -> ErrorKind {
        self.kind
    }

    pub fn operation(&self) -> &str {
        &self.details.operation
    }

    pub fn target(&self) -> &str {
        &self.details.target
    }

    pub fn reason(&self) -> &str {
        &self.details.reason
    }

    pub fn next_step(&self) -> &str {
        &self.details.next_step
    }

    /// 脱敏并截断后的 Git 标准错误输出，仅用于界面折叠展示。
    pub fn diagnostics(&self) -> Option<&str> {
        self.details.diagnostics.as_deref()
    }

    /// 与错误相关的 Git 相对路径：版本变化时受影响的路径，或失败后保留的路径。
    pub fn affected_paths(&self) -> &[String] {
        &self.details.paths
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}（{}）：{}；下一步：{}",
            self.details.operation,
            self.details.target,
            self.details.reason,
            self.details.next_step
        )?;
        if !self.details.paths.is_empty() {
            write!(f, "；相关路径：{}", self.details.paths.join("、"))?;
        }
        Ok(())
    }
}

impl std::error::Error for CoreError {}

fn sanitize_diagnostics(stderr: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    const LIMIT: usize = 2000;
    if trimmed.chars().count() <= LIMIT {
        return Some(trimmed.to_owned());
    }
    let mut shortened: String = trimmed.chars().take(LIMIT).collect();
    shortened.push('…');
    Some(shortened)
}
