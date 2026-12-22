use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use notify::event::{CreateKind, EventKind, ModifyKind, RemoveKind};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::{CoreError, ErrorKind};
use crate::git::worktree;
use crate::git::GitCli;
use crate::history::{HistoryCache, RefsWatchRegistration};
use crate::paths::{path_is_within, same_path};
use crate::settings::RepositoryId;
use crate::write_state::WorktreeWriteState;

use super::coalescer::{EventCoalescer, PollAction};
use super::ignore_cache::{probe_ignored_ancestor, CacheLookup, IgnoredDirCache};
use super::model::{WatchConfig, WatchEvent, WatchMode, WatchPaths};
use super::paths::{classify_git_rel, classify_path, is_gitignore_file, GitSignal, PathZone};

struct SharedState {
    coalescer: Mutex<CoordinatorState>,
    condvar: Condvar,
    stopped: AtomicBool,
    probe_in_flight: AtomicBool,
    probe_handle: Mutex<Option<JoinHandle<()>>>,
    ignore_cache: IgnoredDirCache,
    refs_watch: OnceLock<Arc<RefsWatchRegistration>>,
}

struct CoordinatorState {
    coalescer: EventCoalescer,
    stopped: bool,
}

/// 单个活跃工作树的文件系统监听器句柄。
///
/// 持有底层 OS watcher 与 1 个休眠等待 `Condvar` 的协调线程；
/// Drop 或 `stop()` 时立即释放 OS 目录句柄并退出协调线程。
pub struct WorktreeWatcher {
    watcher: Option<RecommendedWatcher>,
    shared: Arc<SharedState>,
    coordinator: Option<JoinHandle<()>>,
    _write_wake_hook: Arc<dyn Fn() + Send + Sync>,
}

impl WorktreeWatcher {
    pub(crate) fn start(
        git: GitCli,
        worktree_id: RepositoryId,
        paths: WatchPaths,
        mode: WatchMode,
        config: WatchConfig,
        write_state: Arc<WorktreeWriteState>,
        history_cache: Arc<HistoryCache>,
        on_event: impl Fn(WatchEvent) + Send + 'static,
    ) -> Result<Self, CoreError> {
        let shared = Arc::new(SharedState {
            coalescer: Mutex::new(CoordinatorState {
                coalescer: EventCoalescer::new(worktree_id, mode, config),
                stopped: false,
            }),
            condvar: Condvar::new(),
            stopped: AtomicBool::new(false),
            probe_in_flight: AtomicBool::new(false),
            probe_handle: Mutex::new(None),
            ignore_cache: IgnoredDirCache::default(),
            refs_watch: OnceLock::new(),
        });

        let wake_shared = Arc::clone(&shared);
        let write_wake_hook: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            let _guard = wake_shared
                .coalescer
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            wake_shared.condvar.notify_one();
        });
        write_state.register_wake_hook(Arc::downgrade(&write_wake_hook));

        let cb_shared = Arc::clone(&shared);
        let cb_paths = paths.clone();
        let cb_write_state = Arc::clone(&write_state);
        let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
            handle_notify_result(&cb_shared, &cb_paths, &cb_write_state, result);
        })
        .map_err(|error| {
            CoreError::new(
                ErrorKind::RepositoryUnavailable,
                "启动文件系统监听",
                paths.root.display().to_string(),
                format!("无法创建系统文件监听器：{error}"),
                "将继续使用窗口获焦自动刷新与手动刷新",
            )
        })?;

        let refs_watched = register_watch_targets(&mut watcher, &paths)?;
        if refs_watched {
            let registration = Arc::new(history_cache.register_healthy_watcher(&paths.git_common_dir));
            let _ = shared.refs_watch.set(registration);
        }

        let coord_shared = Arc::clone(&shared);
        let coord_paths = paths.clone();
        let coord_write_state = Arc::clone(&write_state);
        let coordinator = thread::Builder::new()
            .name("yug-git-watch-coord".to_owned())
            .spawn(move || {
                run_coordinator(
                    git,
                    coord_shared,
                    coord_paths,
                    coord_write_state,
                    Box::new(on_event),
                );
            })
            .map_err(|error| {
                CoreError::new(
                    ErrorKind::RepositoryUnavailable,
                    "启动文件系统监听",
                    paths.root.display().to_string(),
                    format!("无法启动监听协调线程：{error}"),
                    "将继续使用窗口获焦自动刷新与手动刷新",
                )
            })?;

        Ok(Self {
            watcher: Some(watcher),
            shared,
            coordinator: Some(coordinator),
            _write_wake_hook: write_wake_hook,
        })
    }

    /// 动态切换防抖与冷却档位，不重建底层 OS 监听器。
    pub fn set_mode(&self, mode: WatchMode) {
        if self.shared.stopped.load(Ordering::Acquire) {
            return;
        }
        let mut guard = self
            .shared
            .coalescer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.coalescer.set_mode(mode);
        drop(guard);
        self.shared.condvar.notify_one();
    }

    /// 非阻塞触发停止信号，立即中断事件发射并唤醒协调线程准备退出。
    pub fn signal_stop(&self) {
        self.shared.stopped.store(true, Ordering::Release);
        if let Some(reg) = self.shared.refs_watch.get() {
            reg.mark_degraded();
        }
        let mut guard = self
            .shared
            .coalescer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.stopped = true;
        drop(guard);
        self.shared.condvar.notify_all();
    }

    /// 显式停止并等待 OS 句柄释放与协调线程退出。
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.signal_stop();
        // 先释放 OS 监听器，确保 Windows ReadDirectoryChangesW 目录句柄立刻关闭。
        drop(self.watcher.take());
        if let Some(handle) = self.coordinator.take() {
            let _ = handle.join();
        }
        // 等待可能仍在执行的忽略目录探测线程退出，确保子进程 cwd 不再占用目录句柄。
        let probe = self
            .shared
            .probe_handle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(handle) = probe {
            let _ = handle.join();
        }
    }
}

impl Drop for WorktreeWatcher {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn register_watch_targets(
    watcher: &mut RecommendedWatcher,
    paths: &WatchPaths,
) -> Result<bool, CoreError> {
    watch_dir(watcher, &paths.root, RecursiveMode::Recursive, "工作树目录")?;

    if !path_is_within(&paths.root, &paths.git_dir) {
        watch_dir(
            watcher,
            &paths.git_dir,
            RecursiveMode::Recursive,
            "仓库元数据目录",
        )?;
    }

    let common_already_watched = same_path(&paths.git_common_dir, &paths.git_dir)
        || path_is_within(&paths.root, &paths.git_common_dir)
        || path_is_within(&paths.git_dir, &paths.git_common_dir);

    let mut refs_watched = common_already_watched;
    if !common_already_watched {
        // linked worktree 的公共元数据目录只监听根目录（packed-refs/config）与
        // refs/、reftable/、info/，避免递归进入庞大的 objects/ 与 logs/。
        watch_dir(
            watcher,
            &paths.git_common_dir,
            RecursiveMode::NonRecursive,
            "仓库公共元数据目录",
        )?;
        let refs_dir = paths.git_common_dir.join("refs");
        if refs_dir.is_dir() {
            watch_dir(watcher, &refs_dir, RecursiveMode::Recursive, "仓库引用目录")?;
            refs_watched = true;
        }
        let reftable_dir = paths.git_common_dir.join("reftable");
        if reftable_dir.is_dir() {
            watch_dir(
                watcher,
                &reftable_dir,
                RecursiveMode::Recursive,
                "仓库引用表目录",
            )?;
            refs_watched = true;
        }
        let info_dir = paths.git_common_dir.join("info");
        if info_dir.is_dir() {
            watch_dir(
                watcher,
                &info_dir,
                RecursiveMode::NonRecursive,
                "仓库排除规则目录",
            )?;
        }
    }

    Ok(refs_watched)
}

fn watch_dir(
    watcher: &mut RecommendedWatcher,
    dir: &Path,
    mode: RecursiveMode,
    label: &str,
) -> Result<(), CoreError> {
    watcher.watch(dir, mode).map_err(|error| {
        CoreError::new(
            ErrorKind::RepositoryUnavailable,
            "启动文件系统监听",
            dir.display().to_string(),
            format!("无法监听{label}：{error}"),
            "确认目录存在且具有访问权限；将继续使用获焦自动刷新与手动刷新",
        )
    })
}

fn handle_notify_result(
    shared: &SharedState,
    paths: &WatchPaths,
    write_state: &WorktreeWriteState,
    result: notify::Result<Event>,
) {
    if shared.stopped.load(Ordering::Acquire) {
        return;
    }
    let now = Instant::now();
    match result {
        Err(error) => {
            let seq = write_state.next_event_seq();
            let mut guard = shared
                .coalescer
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.stopped {
                return;
            }
            if matches!(
                error.kind,
                notify::ErrorKind::MaxFilesWatch | notify::ErrorKind::PathNotFound
            ) {
                if let Some(reg) = shared.refs_watch.get() {
                    reg.mark_degraded();
                }
                guard
                    .coalescer
                    .record_degraded(now, seq, format!("文件系统监听已降级：{error}"));
            } else {
                if let Some(reg) = shared.refs_watch.get() {
                    reg.notify_refs_changed();
                }
                shared.ignore_cache.invalidate();
                guard.coalescer.clear_dir_hits();
                guard.coalescer.record_rescan(now, seq);
            }
            drop(guard);
            shared.condvar.notify_one();
        }
        Ok(event) => {
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            if event.need_rescan() || event.paths.is_empty() {
                if let Some(reg) = shared.refs_watch.get() {
                    reg.notify_refs_changed();
                }
                let seq = write_state.next_event_seq();
                shared.ignore_cache.invalidate();
                let mut guard = shared
                    .coalescer
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if guard.stopped {
                    return;
                }
                guard.coalescer.clear_dir_hits();
                guard.coalescer.record_rescan(now, seq);
                drop(guard);
                shared.condvar.notify_one();
                return;
            }

            let is_dir_event = matches!(
                event.kind,
                EventKind::Create(CreateKind::Folder)
                    | EventKind::Remove(RemoveKind::Folder)
                    | EventKind::Modify(ModifyKind::Name(_))
            );
            // 目录状态探测属于阻塞文件系统 I/O，必须在持锁前完成，避免拖慢事件回调与引擎线程。
            let path_is_dir: Vec<bool> = if is_dir_event {
                event.paths.iter().map(|path| path.is_dir()).collect()
            } else {
                Vec::new()
            };
            let mut any_recorded = false;
            let mut guard = shared
                .coalescer
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.stopped {
                return;
            }

            for (index, path) in event.paths.iter().enumerate() {
                match classify_path(path, paths) {
                    PathZone::Outside => {}
                    PathZone::GitDir(rel) | PathZone::GitCommonDir(rel) => {
                        let signal = classify_git_rel(&rel);
                        if signal == GitSignal::Ignore {
                            continue;
                        }
                        if signal == GitSignal::Refs {
                            if let Some(reg) = shared.refs_watch.get() {
                                reg.notify_refs_changed();
                            }
                        }
                        if matches!(signal, GitSignal::Index | GitSignal::IgnoreRules) {
                            shared.ignore_cache.invalidate();
                            guard.coalescer.clear_dir_hits();
                        }
                        let seq = write_state.next_event_seq();
                        guard.coalescer.record_git_signal(now, seq, signal);
                        any_recorded = true;
                    }
                    PathZone::Worktree(rel) => {
                        if is_gitignore_file(&rel) {
                            shared.ignore_cache.invalidate();
                            guard.coalescer.clear_dir_hits();
                        } else {
                            match shared.ignore_cache.lookup(&rel) {
                                CacheLookup::InsideIgnoredDir => continue,
                                CacheLookup::ExactIgnoredDir => {
                                    // 缓存目录自身被删除或重命名时必须失效缓存并放行。
                                    shared.ignore_cache.invalidate();
                                    guard.coalescer.clear_dir_hits();
                                }
                                CacheLookup::Miss => {}
                            }
                        }
                        let is_dir = is_dir_event
                            && !rel.is_empty()
                            && path_is_dir.get(index).copied().unwrap_or(false)
                            || matches!(
                                event.kind,
                                EventKind::Create(CreateKind::Folder)
                                    | EventKind::Remove(RemoveKind::Folder)
                            );
                        let seq = write_state.next_event_seq();
                        guard.coalescer.record_worktree_path(now, seq, rel, is_dir);
                        any_recorded = true;
                    }
                }
            }

            drop(guard);
            if any_recorded {
                shared.condvar.notify_one();
            }
        }
    }
}

fn run_coordinator(
    git: GitCli,
    shared: Arc<SharedState>,
    paths: WatchPaths,
    write_state: Arc<WorktreeWriteState>,
    on_event: Box<dyn Fn(WatchEvent) + Send>,
) {
    let mut guard = shared
        .coalescer
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    loop {
        if guard.stopped {
            break;
        }

        if let Some(candidates) = guard.coalescer.take_probe_candidates() {
            // 线程创建与旧探测线程回收均在临界区之外执行，避免阻塞事件回调与引擎线程。
            drop(guard);
            spawn_ignore_probe(&git, &shared, &paths, candidates);
            guard = shared
                .coalescer
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            continue;
        }

        // 磁盘锁文件探测只在事件已就绪且仍允许退避时执行，并放在临界区之外。
        let mut action = guard.coalescer.poll(Instant::now(), &write_state, None);
        if matches!(action, PollAction::CheckLock) {
            drop(guard);
            let lock_exists = worktree::has_git_lock_files(&paths.git_dir, &paths.git_common_dir);
            guard = shared
                .coalescer
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.stopped {
                break;
            }
            action = guard
                .coalescer
                .poll(Instant::now(), &write_state, Some(lock_exists));
        }
        match action {
            PollAction::Idle => {
                guard = shared
                    .condvar
                    .wait(guard)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            PollAction::Wait(duration) => {
                let (next_guard, _) = shared
                    .condvar
                    .wait_timeout(guard, duration)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard = next_guard;
            }
            PollAction::Emit(event) => {
                drop(guard);
                if !shared.stopped.load(Ordering::Acquire) && !event.is_empty() {
                    on_event(event);
                }
                guard = shared
                    .coalescer
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            PollAction::CheckLock => unreachable!("CheckLock 已在临界区外探测后处理"),
        }
    }
}

fn spawn_ignore_probe(
    git: &GitCli,
    shared: &Arc<SharedState>,
    paths: &WatchPaths,
    candidates: Vec<String>,
) {
    let unprobed = shared.ignore_cache.filter_unprobed(candidates);
    if unprobed.is_empty() {
        return;
    }
    if shared
        .probe_in_flight
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let git = git.clone();
    let probe_shared = Arc::clone(shared);
    let paths = paths.clone();
    let expected_gen = shared.ignore_cache.generation();

    let spawn_result = thread::Builder::new()
        .name("yug-git-ignore-probe".to_owned())
        .spawn(move || {
            struct ClearInFlight(Arc<SharedState>);
            impl Drop for ClearInFlight {
                fn drop(&mut self) {
                    self.0.probe_in_flight.store(false, Ordering::Release);
                }
            }
            let _guard = ClearInFlight(Arc::clone(&probe_shared));
            if probe_shared.stopped.load(Ordering::Acquire) {
                return;
            }
            if let Some(outcome) = probe_ignored_ancestor(&git, &paths, &unprobed) {
                if !probe_shared.stopped.load(Ordering::Acquire) {
                    probe_shared.ignore_cache.apply_probe_result(
                        expected_gen,
                        outcome.ignored_dir,
                        &outcome.not_ignored_dirs,
                    );
                }
            }
        });

    match spawn_result {
        Ok(handle) => {
            let previous = shared
                .probe_handle
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .replace(handle);
            if let Some(old) = previous {
                let _ = old.join();
            }
        }
        Err(_) => {
            shared.probe_in_flight.store(false, Ordering::Release);
        }
    }
}
