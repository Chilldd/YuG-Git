use crate::error::{CoreError, ErrorKind};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;
use crate::history::HistoryCache;

use super::model::Worktree;
use super::write_locks::{acquire_repository_write, acquire_worktree_write};

pub(crate) fn run_repository_write<T>(
    git: &GitCli,
    history_cache: &HistoryCache,
    worktree: &Worktree,
    operation: &'static str,
    run: impl FnOnce(&WorktreeContext) -> Result<T, CoreError>,
) -> Result<T, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, worktree.root(), operation)?;
    let _guard = acquire_repository_write(&ctx, operation)?;
    let result = run(&ctx);
    history_cache.invalidate_refs();
    result
}

pub(crate) fn run_worktree_write<T>(
    worktree: &Worktree,
    operation: &'static str,
    run: impl FnOnce() -> Result<T, CoreError>,
) -> Result<T, CoreError> {
    let _guard = acquire_worktree_write(worktree.root(), operation)?;
    run()
}

pub(crate) fn invalid_path(path: &str, operation: &'static str, reason: &str) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        path,
        reason,
        "刷新文件列表后重新选择文件",
    )
}
