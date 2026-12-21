use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use crate::paths::path_key;

/// 单个工作树在进程内的写操作状态与监听事件水位。
///
/// 写锁持有期间暂停发射 watcher 事件但不清脏；写操作成功读取权威概览后，
/// 仅消费读取开始之前已产生的事件序号，避免丢失并发的外部修改。
#[derive(Debug, Default)]
pub(crate) struct WorktreeWriteState {
    active_writes: AtomicUsize,
    event_seq: AtomicU64,
    consumed_seq: AtomicU64,
    wake_hooks: Mutex<Vec<Weak<dyn Fn() + Send + Sync>>>,
}

impl WorktreeWriteState {
    pub(crate) fn begin_write(&self) -> bool {
        self.active_writes
            .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub(crate) fn finish_write(&self) {
        let prev = self.active_writes.fetch_sub(1, Ordering::AcqRel);
        debug_assert!(prev > 0);
        if prev == 1 {
            self.notify_watchers();
        }
    }

    pub(crate) fn is_write_active(&self) -> bool {
        self.active_writes.load(Ordering::Acquire) > 0
    }

    pub(crate) fn next_event_seq(&self) -> u64 {
        self.event_seq.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub(crate) fn current_seq(&self) -> u64 {
        self.event_seq.load(Ordering::Acquire)
    }

    pub(crate) fn consumed_seq(&self) -> u64 {
        self.consumed_seq.load(Ordering::Acquire)
    }

    pub(crate) fn mark_consumed(&self, seq: u64) {
        self.consumed_seq.fetch_max(seq, Ordering::AcqRel);
    }

    pub(crate) fn register_wake_hook(&self, hook: Weak<dyn Fn() + Send + Sync>) {
        let mut hooks = self
            .wake_hooks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        hooks.retain(|item| item.strong_count() > 0);
        hooks.push(hook);
    }

    fn notify_watchers(&self) {
        let active: Vec<Arc<dyn Fn() + Send + Sync>> = {
            let mut hooks = self
                .wake_hooks
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let mut live = Vec::new();
            hooks.retain(|weak| match weak.upgrade() {
                Some(arc) => {
                    live.push(arc);
                    true
                }
                None => false,
            });
            live
        };
        for hook in active {
            hook();
        }
    }
}

pub(crate) fn write_state_for(root: &Path) -> Arc<WorktreeWriteState> {
    static STATES: OnceLock<Mutex<HashMap<String, Weak<WorktreeWriteState>>>> = OnceLock::new();
    state_from_map(&STATES, root)
}

/// 同一仓库共享元数据目录（`git_common_dir`）维度的写保护状态，用于串行化
/// `refs/stash`、工作树注册表与分支删除等跨工作树共享写操作。
pub(crate) fn common_write_state_for(git_common_dir: &Path) -> Arc<WorktreeWriteState> {
    static COMMON_STATES: OnceLock<Mutex<HashMap<String, Weak<WorktreeWriteState>>>> =
        OnceLock::new();
    state_from_map(&COMMON_STATES, git_common_dir)
}

fn state_from_map(
    store: &OnceLock<Mutex<HashMap<String, Weak<WorktreeWriteState>>>>,
    path: &Path,
) -> Arc<WorktreeWriteState> {
    let key = path_key(path);
    let mut map = store
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(existing) = map.get(&key).and_then(Weak::upgrade) {
        return existing;
    }
    let state = Arc::new(WorktreeWriteState::default());
    map.retain(|_, weak| weak.strong_count() > 0);
    map.insert(key, Arc::downgrade(&state));
    state
}
