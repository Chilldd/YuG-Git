//! 单槽位工作树监听生命周期管理与零依赖事件折叠通道。
//!
//! 跨线程边界仅传递纯 Rust `WatchEvent`，NSH `Callback` 始终留在引擎线程中调用 `post`。
//! 同步停止路径绝不在引擎线程 `join()` 监听线程，而是将句柄移交后台释放；
//! 移除或重定位仓库前可调用异步屏障确保 Windows 目录句柄完全释放。

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::thread;

use nsh_core::prelude::{Callback, Spawned, spawn};
use yug_git_core::{WatchEvent, WatchMode, WorktreeWatcher};

use crate::model::WatchEventDto;

#[derive(Default)]
struct ChannelState {
    pending: Option<WatchEvent>,
    closed: bool,
    waker: Option<Waker>,
}

/// 跨线程单槽位事件折叠通道：恒定 O(1) 内存，新事件自动无损合并进 `pending`。
#[derive(Default)]
pub(crate) struct CoalescedEventChannel {
    state: Mutex<ChannelState>,
}

impl CoalescedEventChannel {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub(crate) fn send(&self, event: WatchEvent) {
        let waker = {
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.closed {
                return;
            }
            match &mut guard.pending {
                Some(existing) => existing.merge(event),
                None => guard.pending = Some(event),
            }
            guard.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    pub(crate) fn close(&self) {
        let waker = {
            let mut guard = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.closed = true;
            guard.pending = None;
            guard.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    pub(crate) fn next(self: &Arc<Self>) -> NextEventFuture {
        NextEventFuture {
            channel: Arc::clone(self),
        }
    }
}

pub(crate) struct NextEventFuture {
    channel: Arc<CoalescedEventChannel>,
}

impl Future for NextEventFuture {
    type Output = Option<WatchEvent>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut guard = self
            .channel
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.closed {
            return Poll::Ready(None);
        }
        if let Some(event) = guard.pending.take() {
            return Poll::Ready(Some(event));
        }
        guard.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

struct ActiveWatch {
    worktree_id: String,
    watcher: Option<WorktreeWatcher>,
    channel: Arc<CoalescedEventChannel>,
    task: Option<Spawned<()>>,
}

impl ActiveWatch {
    fn teardown(&mut self) -> Option<WorktreeWatcher> {
        self.channel.close();
        if let Some(task) = self.task.take() {
            task.cancel();
        }
        let watcher = self.watcher.take();
        if let Some(ref w) = watcher {
            w.signal_stop();
        }
        watcher
    }
}

/// 同一客户端实例最多只允许一个活跃工作树监听器。
#[derive(Default)]
pub(crate) struct WatchSlot {
    generation: u64,
    pending_worktree_id: Option<String>,
    pending_mode: Option<WatchMode>,
    active: Option<ActiveWatch>,
}

impl WatchSlot {
    /// 开始新一轮启动前先递增代际、记录待安装工作树 ID 并拆出旧监听器（由调用方移交后台释放）。
    pub(crate) fn begin_start(&mut self, worktree_id: String) -> (u64, Option<WorktreeWatcher>) {
        self.generation = self.generation.wrapping_add(1);
        self.pending_worktree_id = Some(worktree_id);
        self.pending_mode = None;
        let old = self.active.take().and_then(|mut active| active.teardown());
        (self.generation, old)
    }

    /// 后台启动失败时清理仍归属本代际的待安装标记，避免后续误匹配。
    pub(crate) fn finish_start_failed(&mut self, expected_generation: u64) {
        if self.generation == expected_generation {
            self.pending_worktree_id = None;
            self.pending_mode = None;
        }
    }

    /// 检查给定代际是否已过时；若过时则立即关闭通道并标记监听器停止，返回待后台释放的监听器。
    pub(crate) fn reject_if_stale(
        &self,
        expected_generation: u64,
        watcher: WorktreeWatcher,
        channel: &CoalescedEventChannel,
    ) -> Result<WorktreeWatcher, WorktreeWatcher> {
        if self.generation != expected_generation {
            channel.close();
            watcher.signal_stop();
            Err(watcher)
        } else {
            Ok(watcher)
        }
    }

    /// 核对代际仍有效后安装新监听器并在引擎线程启动转发循环；若已过时则返回新建监听器交由后台释放。
    pub(crate) fn install(
        &mut self,
        expected_generation: u64,
        worktree_id: String,
        watcher: WorktreeWatcher,
        channel: Arc<CoalescedEventChannel>,
        listener: Callback<WatchEventDto>,
    ) -> Option<WorktreeWatcher> {
        let watcher = match self.reject_if_stale(expected_generation, watcher, &channel) {
            Ok(watcher) => watcher,
            Err(stale) => return Some(stale),
        };
        self.pending_worktree_id = None;
        if let Some(pending_mode) = self.pending_mode.take() {
            watcher.set_mode(pending_mode);
        }

        let recv_channel = Arc::clone(&channel);
        let task = spawn(async move {
            while let Some(event) = recv_channel.next().await {
                listener.post(WatchEventDto::from(event));
            }
        });

        let old = self.active.replace(ActiveWatch {
            worktree_id,
            watcher: Some(watcher),
            channel,
            task: Some(task),
        });
        if let Some(mut stale) = old {
            if let Some(stale_watcher) = stale.teardown() {
                drop_watcher_async(stale_watcher);
            }
        }
        None
    }

    /// 当前活跃监听器属于指定工作树时立即切档；若仍在异步启动期间，暂存待生效档位并在安装时补发。
    pub(crate) fn set_mode(&mut self, worktree_id: &str, mode: WatchMode) {
        if let Some(active) = self.active.as_ref() {
            if active.worktree_id == worktree_id {
                if let Some(watcher) = active.watcher.as_ref() {
                    watcher.set_mode(mode);
                }
            }
            return;
        }
        if self.pending_worktree_id.as_deref() == Some(worktree_id) {
            self.pending_mode = Some(mode);
        }
    }

    /// 立即递增代际、关闭通道并取消引擎转发任务，返回待释放的 OS 监听器。
    pub(crate) fn stop_detach(&mut self) -> Option<WorktreeWatcher> {
        self.generation = self.generation.wrapping_add(1);
        self.pending_worktree_id = None;
        self.pending_mode = None;
        self.active.take().and_then(|mut active| active.teardown())
    }

    /// 当前活跃或正在后台启动的监听器属于指定工作树时递增代际并取出句柄（用于移除或重定位前释放 Windows 句柄）。
    pub(crate) fn stop_if_matching(&mut self, worktree_id: &str) -> Option<WorktreeWatcher> {
        let matches_active = self
            .active
            .as_ref()
            .is_some_and(|active| active.worktree_id == worktree_id);
        let matches_pending = self.pending_worktree_id.as_deref() == Some(worktree_id);
        if matches_active || matches_pending {
            self.stop_detach()
        } else {
            None
        }
    }
}

impl Drop for WatchSlot {
    fn drop(&mut self) {
        if let Some(watcher) = self.stop_detach() {
            drop_watcher_async(watcher);
        }
    }
}

/// 在后台线程释放 OS 监听器与协调线程，避免在 NSH 引擎线程阻塞。
pub(crate) fn drop_watcher_async(watcher: WorktreeWatcher) {
    watcher.signal_stop();
    if thread::Builder::new()
        .name("yug-git-watch-drop".to_owned())
        .spawn(move || drop(watcher))
        .is_err()
    {
        // 极端情况下无法创建线程，回退原地释放保证句柄不泄漏。
        // 此时 watcher 已被移入，仅在 spawn 失败的错误分支触发。
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::task::{RawWaker, RawWakerVTable};
    use yug_git_core::{MAX_TOUCHED_PATHS, RepositoryId};

    fn test_repo_id(raw: &str) -> RepositoryId {
        serde_json::from_value(serde_json::Value::String(raw.to_owned())).unwrap()
    }

    fn counting_waker(counter: Arc<AtomicUsize>) -> Waker {
        fn clone(ptr: *const ()) -> RawWaker {
            let arc = unsafe { Arc::from_raw(ptr as *const AtomicUsize) };
            let cloned = Arc::clone(&arc);
            std::mem::forget(arc);
            RawWaker::new(Arc::into_raw(cloned) as *const (), &VTABLE)
        }
        fn wake(ptr: *const ()) {
            let arc = unsafe { Arc::from_raw(ptr as *const AtomicUsize) };
            arc.fetch_add(1, Ordering::SeqCst);
        }
        fn wake_by_ref(ptr: *const ()) {
            let arc = unsafe { Arc::from_raw(ptr as *const AtomicUsize) };
            arc.fetch_add(1, Ordering::SeqCst);
            std::mem::forget(arc);
        }
        fn drop_waker(ptr: *const ()) {
            let _ = unsafe { Arc::from_raw(ptr as *const AtomicUsize) };
        }
        static VTABLE: RawWakerVTable = RawWakerVTable::new(clone, wake, wake_by_ref, drop_waker);
        // SAFETY: VTABLE 与 Arc::into_raw / Arc::from_raw 引用计数严格配对。
        unsafe { Waker::from_raw(RawWaker::new(Arc::into_raw(counter) as *const (), &VTABLE)) }
    }

    #[test]
    fn coalesces_multiple_events_and_preserves_degraded_reason() {
        let ch = CoalescedEventChannel::new();
        let id = test_repo_id("repo-1");

        let mut e1 = WatchEvent::empty(id.clone());
        e1.worktree_changed = true;
        e1.record_touched_path("src/a.ts".to_owned());
        e1.degraded_reason = Some("句柄达到上限".to_owned());
        ch.send(e1);

        let mut e2 = WatchEvent::empty(id.clone());
        e2.git_refs_changed = true;
        e2.git_state_changed = true;
        for i in 0..=MAX_TOUCHED_PATHS {
            e2.record_touched_path(format!("src/f{i}.ts"));
        }
        ch.send(e2);

        let wakes = Arc::new(AtomicUsize::new(0));
        let waker = counting_waker(Arc::clone(&wakes));
        let mut cx = Context::from_waker(&waker);
        let mut fut = ch.next();
        match Pin::new(&mut fut).poll(&mut cx) {
            Poll::Ready(Some(merged)) => {
                assert!(merged.worktree_changed);
                assert!(merged.git_state_changed);
                assert!(merged.git_refs_changed);
                assert!(merged.paths_overflow);
                assert!(merged.touched_paths.is_empty());
                assert_eq!(merged.degraded_reason.as_deref(), Some("句柄达到上限"));
            }
            other => panic!("expected Ready(Some), got {other:?}"),
        }
    }

    #[test]
    fn wakes_pending_future_on_send_and_close() {
        let ch = CoalescedEventChannel::new();
        let id = test_repo_id("repo-1");
        let wakes = Arc::new(AtomicUsize::new(0));
        let waker = counting_waker(Arc::clone(&wakes));
        let mut cx = Context::from_waker(&waker);

        let mut fut = ch.next();
        assert!(matches!(Pin::new(&mut fut).poll(&mut cx), Poll::Pending));
        assert_eq!(wakes.load(Ordering::SeqCst), 0);

        let mut ev = WatchEvent::empty(id);
        ev.worktree_changed = true;
        ch.send(ev);
        assert_eq!(wakes.load(Ordering::SeqCst), 1);
        assert!(matches!(
            Pin::new(&mut fut).poll(&mut cx),
            Poll::Ready(Some(_))
        ));

        let mut fut2 = ch.next();
        assert!(matches!(Pin::new(&mut fut2).poll(&mut cx), Poll::Pending));
        ch.close();
        assert_eq!(wakes.load(Ordering::SeqCst), 2);
        assert!(matches!(
            Pin::new(&mut fut2).poll(&mut cx),
            Poll::Ready(None)
        ));
    }

    #[test]
    fn stop_if_matching_cancels_in_flight_watch_start_and_releases_handle() {
        use std::fs;
        use std::process::Command;
        use std::time::{SystemTime, UNIX_EPOCH};
        use yug_git_core::{GitCli, WorkspaceService};

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "yug-git-watch-slot-{}-{nonce}",
            std::process::id()
        ));
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        assert!(Command::new("git")
            .current_dir(&repo)
            .args(["init", "-q"])
            .status()
            .unwrap()
            .success());

        let service = WorkspaceService::with_git(root.join("settings.json"), GitCli::new())
            .expect("service");
        let wt = service.open_folder(&repo).expect("open");
        let id = wt.id().as_str().to_owned();

        let mut slot = WatchSlot::default();
        let (gen1, old) = slot.begin_start(id.clone());
        assert!(old.is_none());

        // 不匹配的仓库 ID 不得干扰正在启动的监听
        assert!(slot.stop_if_matching("other-repo").is_none());
        assert_eq!(slot.generation, gen1);
        assert_eq!(slot.pending_worktree_id.as_deref(), Some(id.as_str()));

        // 在后台启动尚未完成时移除或重定位同一仓库：必须递增代际并清空 pending
        assert!(slot.stop_if_matching(&id).is_none());
        assert_ne!(slot.generation, gen1);
        assert!(slot.pending_worktree_id.is_none());

        // 后台启动随后返回新建监听器：安装前校验必须判定已过时并立即停止，释放目录句柄
        let channel = CoalescedEventChannel::new();
        let send_channel = Arc::clone(&channel);
        let watcher = service
            .watch_worktree(&wt, WatchMode::Active, move |ev| send_channel.send(ev))
            .expect("start watcher");
        let stale = match slot.reject_if_stale(gen1, watcher, &channel) {
            Err(stale) => stale,
            Ok(_) => panic!("stale watcher from cancelled start must be rejected"),
        };
        stale.stop();

        // 通道已关闭且目录句柄已释放，Windows 上可立即删除仓库目录
        let wakes = Arc::new(AtomicUsize::new(0));
        let waker = counting_waker(wakes);
        let mut cx = Context::from_waker(&waker);
        let mut fut = channel.next();
        assert!(matches!(Pin::new(&mut fut).poll(&mut cx), Poll::Ready(None)));
        fs::remove_dir_all(&root).expect("stale watcher drop must release directory handle");
    }

    #[test]
    fn finish_start_failed_only_clears_matching_generation() {
        let mut slot = WatchSlot::default();
        let (gen1, _) = slot.begin_start("repo-1".to_owned());
        slot.set_mode("repo-1", WatchMode::Inactive);
        assert_eq!(slot.pending_mode, Some(WatchMode::Inactive));
        let (gen2, _) = slot.begin_start("repo-2".to_owned());
        assert_eq!(slot.pending_mode, None);
        slot.set_mode("repo-1", WatchMode::Inactive);
        assert_eq!(slot.pending_mode, None, "non-matching repo must not overwrite pending_mode");
        slot.set_mode("repo-2", WatchMode::Inactive);
        assert_eq!(slot.pending_mode, Some(WatchMode::Inactive));
        slot.finish_start_failed(gen1);
        assert_eq!(slot.pending_worktree_id.as_deref(), Some("repo-2"));
        assert_eq!(slot.pending_mode, Some(WatchMode::Inactive));
        slot.finish_start_failed(gen2);
        assert!(slot.pending_worktree_id.is_none());
        assert!(slot.pending_mode.is_none());
    }
}
