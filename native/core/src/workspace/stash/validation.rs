use crate::error::{CoreError, ErrorKind};
use crate::git::branches::parse_affected_paths_from_stderr;
use crate::git::stash as git_stash;
use crate::git::status::{self, ParsedFileState};
use crate::git::worktree::{self as git_worktree, WorktreeContext};
use crate::git::CommandOutput;
use crate::git::GitCli;

use super::super::failure;
use super::support::invalid_request;

pub(super) fn preflight_stash_write(
    ctx: &WorktreeContext,
    operation: &'static str,
    check_ongoing_op: bool,
) -> Result<(), CoreError> {
    let check_stash_lock = |ctx: &WorktreeContext| -> Result<(), CoreError> {
        if let Some(lock_path) = git_worktree::find_stash_lock_file(ctx) {
            return Err(git_worktree::locked_error(operation, &lock_path));
        }
        Ok(())
    };
    if check_ongoing_op {
        git_worktree::validate_write_preflight_with_context(
            ctx,
            operation,
            ctx.root.display().to_string(),
            "请先完成或中止当前 Git 操作后再试",
            check_stash_lock,
        )
    } else {
        check_stash_lock(ctx)
    }
}

pub(super) fn ensure_no_conflicts(
    files: &[status::ParsedFile],
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<(), CoreError> {
    if files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(invalid_request(
            operation,
            ctx.root.display().to_string(),
            format!("工作树存在未解决冲突，暂不允许{operation}"),
            "请先解决所有文件冲突后再试",
        ));
    }
    Ok(())
}

pub(super) fn verify_stash_target(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    expected_commit: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    let current = git_stash::resolve_stash_ref(git, &ctx.root, reference, operation)?;
    if current.as_deref() != Some(expected_commit) {
        return Err(CoreError::new(
            ErrorKind::VersionChanged,
            operation,
            reference,
            "暂存列表已发生变化，目标引用指向的提交与预期不一致，已阻止错位操作",
            "请刷新暂存箱列表后重新确认并操作",
        ));
    }
    Ok(())
}

pub(super) fn classify_stash_failure(
    ctx: &WorktreeContext,
    target: &str,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock_path) = git_worktree::find_stash_lock_file(ctx) {
        return git_worktree::locked_error(operation, &lock_path).with_stderr(&output.stderr);
    }
    if let Some(error) = failure::local_changes_error(
        output,
        operation,
        target,
        "本地未提交改动或未跟踪文件会被暂存恢复覆盖，已中止操作",
        "请先提交、暂存或清理受影响文件后再试",
    ) {
        return error;
    }
    if let Some(error) = failure::occupied_lock_error(output, operation, target, operation) {
        return error;
    }
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let error = failure::command_failure_error(
        output,
        operation,
        target,
        "展开诊断输出查看 Git 原始错误并处理后重试",
    );
    if paths.is_empty() {
        error
    } else {
        error.with_paths(paths)
    }
}
