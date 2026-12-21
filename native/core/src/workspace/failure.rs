use crate::error::{CoreError, ErrorKind};
use crate::git::branches::parse_affected_paths_from_stderr;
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
