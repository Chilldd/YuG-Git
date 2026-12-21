use std::sync::Arc;

use nsh_core::prelude::*;
use yug_git_core::RemoveWorktreeRequest;

use crate::model::worktree::RemoveWorktreeOutcome;
use crate::model::{
    OperationResult, WatchEventDto, WatchModeDto, WatchStartResult, WorktreeResult,
};
use crate::watch_slot::{CoalescedEventChannel, drop_watcher_async};

use super::{GitClient, invalidate_preview_for_repository_lifecycle, run_blocking};

pub(super) async fn remove_repository(this: Instance<GitClient>, id: String) -> OperationResult {
    let (shared, watcher) = this.with_mut(|client| {
        invalidate_preview_for_repository_lifecycle(&mut client.preview);
        let watcher = client.watch.stop_if_matching(&id);
        (client.shared.clone(), watcher)
    });
    let target = id.clone();
    OperationResult::from_result(
        run_blocking("从列表移除仓库", target, move || {
            drop(watcher);
            shared.remove_repository(&id)
        })
        .await,
    )
}

pub(super) async fn relocate_repository(
    this: Instance<GitClient>,
    id: String,
    folder: String,
) -> WorktreeResult {
    let (shared, watcher) = this.with_mut(|client| {
        invalidate_preview_for_repository_lifecycle(&mut client.preview);
        let watcher = client.watch.stop_if_matching(&id);
        (client.shared.clone(), watcher)
    });
    let target = id.clone();
    WorktreeResult::from_result(
        run_blocking("重新定位仓库", target, move || {
            drop(watcher);
            shared.relocate_repository(&id, &folder)
        })
        .await,
    )
}

pub(super) async fn remove_worktree(
    this: Instance<GitClient>,
    id: String,
    path: String,
    force: bool,
    delete_branch: bool,
) -> RemoveWorktreeOutcome {
    let shared = this.with_mut(|client| {
        invalidate_preview_for_repository_lifecycle(&mut client.preview);
        client.shared.clone()
    });
    let cleanup = Arc::clone(&shared);
    let target = path.clone();
    let result = run_blocking("移除工作树", target, move || {
        shared.with_tree(&id, "移除工作树", |service, tree| {
            service.remove_worktree(
                tree,
                RemoveWorktreeRequest {
                    path,
                    force,
                    delete_branch,
                },
            )
        })
    })
    .await;
    if let Ok(ref removed) = result {
        cleanup.forget_repositories(&removed.removed_repository_ids);
        if !removed.removed_repository_ids.is_empty() {
            let stale = this.with_mut(|client| {
                let mut watchers = Vec::new();
                for removed_id in &removed.removed_repository_ids {
                    if let Some(watcher) = client.watch.stop_if_matching(removed_id.as_str()) {
                        watchers.push(watcher);
                    }
                }
                watchers
            });
            for watcher in stale {
                drop_watcher_async(watcher);
            }
        }
    }
    result.into()
}

pub(super) async fn start_watch(
    this: Instance<GitClient>,
    id: String,
    mode: WatchModeDto,
    listener: Callback<WatchEventDto>,
) -> WatchStartResult {
    let (shared, generation, old_watcher) = this.with_mut(|c| {
        let (generation, old_watcher) = c.watch.begin_start(id.clone());
        (c.shared.clone(), generation, old_watcher)
    });
    if let Some(old) = old_watcher {
        drop_watcher_async(old);
    }

    let channel = CoalescedEventChannel::new();
    let send_channel = Arc::clone(&channel);
    let target = id.clone();
    let id_for_watch = id.clone();
    let core_mode = mode.into();

    let started = run_blocking("启动文件系统监听", target, move || {
        shared.with_tree(&id_for_watch, "启动文件系统监听", move |service, tree| {
            service.watch_worktree(tree, core_mode, move |event| {
                send_channel.send(event);
            })
        })
    })
    .await;

    let watcher = match started {
        Ok(watcher) => watcher,
        Err(error) => {
            this.with_mut(|c| c.watch.finish_start_failed(generation));
            channel.close();
            return WatchStartResult::from_result(Err(error));
        }
    };

    let stale = this.with_mut(|c| c.watch.install(generation, id, watcher, channel, listener));
    if let Some(stale_watcher) = stale {
        drop_watcher_async(stale_watcher);
    }
    WatchStartResult::from_result(Ok(()))
}
