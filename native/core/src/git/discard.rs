use std::path::Path;

use crate::error::CoreError;

use super::executor::GitCli;
use super::run_in_worktree;

/// 将指定路径的暂存区与工作区同时恢复到 HEAD 状态。
pub(crate) fn restore_from_head(
    git: &GitCli,
    root: &Path,
    path: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    run_in_worktree(
        git,
        root,
        &[
            "--literal-pathspecs",
            "restore",
            "--staged",
            "--worktree",
            "--source=HEAD",
            "--",
            path,
        ],
        operation,
    )?;
    Ok(())
}

/// 仅从暂存区移除指定路径，不修改工作区文件；路径不在暂存区时静默成功。
pub(crate) fn remove_from_index(
    git: &GitCli,
    root: &Path,
    path: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    run_in_worktree(
        git,
        root,
        &[
            "--literal-pathspecs",
            "rm",
            "--cached",
            "--force",
            "--ignore-unmatch",
            "--",
            path,
        ],
        operation,
    )?;
    Ok(())
}
