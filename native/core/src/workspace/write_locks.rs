use std::path::Path;
use std::sync::Arc;

use crate::error::{CoreError, ErrorKind};
use crate::git::worktree::WorktreeContext;
use crate::write_state::{common_write_state_for, write_state_for, WorktreeWriteState};

pub(crate) struct ActiveWriteGuard {
    state: Arc<WorktreeWriteState>,
}

impl ActiveWriteGuard {
    pub(crate) fn current_seq(&self) -> u64 {
        self.state.current_seq()
    }

    pub(crate) fn mark_consumed(&self, seq: u64) {
        self.state.mark_consumed(seq);
    }
}

impl Drop for ActiveWriteGuard {
    fn drop(&mut self) {
        self.state.finish_write();
    }
}

pub(crate) struct RepositoryWriteGuard {
    worktree: ActiveWriteGuard,
    _common: ActiveWriteGuard,
}

impl RepositoryWriteGuard {
    pub(crate) fn worktree_guard(&self) -> &ActiveWriteGuard {
        &self.worktree
    }
}

pub(crate) fn acquire_worktree_write(
    root: &Path,
    operation: &'static str,
) -> Result<ActiveWriteGuard, CoreError> {
    let state = write_state_for(root);
    if !state.begin_write() {
        return Err(CoreError::new(
            ErrorKind::CommitInProgress,
            operation,
            root.display().to_string(),
            "该工作树已有另一个写入操作正在执行",
            "等待当前写入操作完成并刷新状态后再重试；不会并发执行",
        ));
    }
    Ok(ActiveWriteGuard { state })
}

pub(crate) fn acquire_repository_write(
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<RepositoryWriteGuard, CoreError> {
    let common_state = common_write_state_for(&ctx.git_common_dir);
    if !common_state.begin_write() {
        return Err(CoreError::new(
            ErrorKind::CommitInProgress,
            operation,
            ctx.root.display().to_string(),
            "同一仓库已有另一个共享元数据写入操作正在执行",
            "等待当前写入操作完成并刷新状态后再重试；不会并发执行",
        ));
    }
    let common_guard = ActiveWriteGuard {
        state: common_state,
    };
    let worktree_guard = acquire_worktree_write(&ctx.root, operation)?;
    Ok(RepositoryWriteGuard {
        worktree: worktree_guard,
        _common: common_guard,
    })
}
