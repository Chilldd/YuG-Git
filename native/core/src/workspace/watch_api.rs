use std::sync::Arc;

use crate::error::CoreError;
use crate::git::worktree;
use crate::git::GitCli;
use crate::history::HistoryCache;
use crate::watch::{WatchConfig, WatchEvent, WatchMode, WatchPaths, WorktreeWatcher};
use crate::write_state::write_state_for;

use super::model::Worktree;

pub(crate) fn watch_worktree_with_config(
    git: &GitCli,
    history_cache: Arc<HistoryCache>,
    worktree: &Worktree,
    mode: WatchMode,
    config: WatchConfig,
    on_event: impl Fn(WatchEvent) + Send + 'static,
) -> Result<WorktreeWatcher, CoreError> {
    const OPERATION: &str = "启动文件系统监听";
    let resolved = worktree::validate_and_resolve_paths(git, worktree.root(), OPERATION)?;
    let write_state = write_state_for(&resolved.root);
    let paths = WatchPaths {
        root: resolved.root,
        git_dir: resolved.git_dir,
        git_common_dir: resolved.git_common_dir,
    };
    WorktreeWatcher::start(
        git.clone(),
        worktree.id().clone(),
        paths,
        mode,
        config,
        write_state,
        |dir| Box::new(history_cache.register_healthy_watcher(dir)),
        on_event,
    )
}

impl crate::watch::RefsObserver for crate::history::RefsWatchRegistration {
    fn notify_refs_changed(&self) {
        self.notify_refs_changed();
    }
    fn mark_degraded(&self) {
        self.mark_degraded();
    }
}
