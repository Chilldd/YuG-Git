use crate::error::{CoreError, ErrorKind};
use crate::git::branches::parse_affected_paths_from_stderr;
use crate::git::status::{self, ParsedFileState};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::CommandOutput;

pub(crate) fn context_lock_error(
    ctx: &WorktreeContext,
    operation: &'static str,
    output: &CommandOutput,
) -> Option<CoreError> {
    worktree::find_lock_file_in_context(ctx)
        .map(|lock| worktree::locked_error(operation, &lock).with_stderr(&output.stderr))
}

pub(crate) fn local_changes_error(
    output: &CommandOutput,
    operation: &'static str,
    target: impl Into<String>,
    reason: impl Into<String>,
    next_step: impl Into<String>,
) -> Option<CoreError> {
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    if !paths.is_empty()
        || lower.contains("would be overwritten by merge")
        || lower.contains("would be overwritten by checkout")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return Some(
            CoreError::new(
                ErrorKind::LocalChangesBlocked,
                operation,
                target,
                reason,
                next_step,
            )
            .with_paths(paths)
            .with_stderr(&output.stderr),
        );
    }
    None
}

pub(crate) fn occupied_lock_error(
    output: &CommandOutput,
    operation: &'static str,
    target: impl Into<String>,
    subject: &str,
) -> Option<CoreError> {
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    if lower.contains("unable to create") && lower.contains(".lock") {
        return Some(
            CoreError::new(
                ErrorKind::GitLocked,
                operation,
                target,
                format!("Git 锁文件被占用，未能完成{subject}"),
                "等待其他 Git 操作结束后重试",
            )
            .with_stderr(&output.stderr),
        );
    }
    None
}

pub(crate) fn command_failure_error(
    output: &CommandOutput,
    operation: &'static str,
    target: impl Into<String>,
    next_step: &'static str,
) -> CoreError {
    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("{operation}失败（{}）", output.exit_description()),
        next_step,
    )
    .with_stderr(&output.stderr)
}

/// 远程同步与分支操作共用的未解决冲突拦截，避免各模块重复判断合并冲突状态。
pub(crate) fn ensure_no_conflicts(
    files: &[status::ParsedFile],
    ctx: &WorktreeContext,
    operation: &'static str,
    next_step: &'static str,
) -> Result<(), CoreError> {
    if files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            ctx.root.display().to_string(),
            format!("工作树存在未解决冲突，暂不允许{operation}"),
            next_step,
        ));
    }
    Ok(())
}

/// 远程命令失败的统一分类：锁文件、认证、网络与通用失败。
pub(crate) fn remote_failure_error(
    ctx: &WorktreeContext,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(error) = context_lock_error(ctx, operation, output) {
        return error;
    }
    let target = ctx.root.display().to_string();
    if let Some(error) = occupied_lock_error(output, operation, target.clone(), "远程同步") {
        return error;
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("permission denied (publickey)")
        || lower.contains("invalid username or token")
        || lower.contains("access denied")
        || lower.contains("returned error: 401")
        || lower.contains("returned error: 403")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            "远端认证失败，非交互模式下无法提示输入凭据",
            "请先在终端或系统凭据管理器中完成登录/配置 SSH 密钥后重试",
        )
        .with_stderr(&output.stderr);
    }
    if lower.contains("could not resolve host")
        || lower.contains("unable to access")
        || lower.contains("connection refused")
        || lower.contains("timed out")
        || lower.contains("network is unreachable")
        || lower.contains("failed to connect")
        || lower.contains("does not appear to be a git repository")
        || lower.contains("repository not found")
        || lower.contains("could not read from remote repository")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            "无法连接远端仓库或远端地址不可用",
            "请检查网络连接、代理设置与远端仓库地址后重试",
        )
        .with_stderr(&output.stderr);
    }
    command_failure_error(
        output,
        operation,
        target,
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
}
