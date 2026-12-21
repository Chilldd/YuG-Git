use std::path::PathBuf;
use std::time::Duration;

use crate::settings::RepositoryId;

/// 单次事件携带的具体工作区相对路径上限；超过上限时清空并转为粗粒度脏标记。
pub const MAX_TOUCHED_PATHS: usize = 16;

/// 监听调度档位，随桌面窗口前台聚焦 / 后台可见状态动态切换，无需重建 OS 监听器。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchMode {
    /// 窗口前台聚焦：短防抖、低延迟反馈。
    Active,
    /// 窗口可见但失焦（例如副屏查看外部编辑器或 Agent 改动）：适度放宽节流降低 CPU 占用。
    Inactive,
}

/// 监听器的防抖、冷却、锁退避与忽略目录探测参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchConfig {
    pub active_debounce: Duration,
    pub active_max_wait: Duration,
    pub active_cooldown: Duration,
    pub inactive_debounce: Duration,
    pub inactive_max_wait: Duration,
    pub inactive_cooldown: Duration,
    pub lock_backoff_initial: Duration,
    pub lock_backoff_max: Duration,
    pub lock_max_retries: u8,
    pub ignore_probe_threshold: u32,
    pub enable_ignore_dir_cache: bool,
}

impl Default for WatchConfig {
    fn default() -> Self {
        Self {
            active_debounce: Duration::from_millis(300),
            active_max_wait: Duration::from_millis(1500),
            active_cooldown: Duration::from_millis(500),
            inactive_debounce: Duration::from_millis(650),
            inactive_max_wait: Duration::from_millis(3000),
            inactive_cooldown: Duration::from_millis(1200),
            lock_backoff_initial: Duration::from_millis(250),
            lock_backoff_max: Duration::from_millis(500),
            lock_max_retries: 2,
            ignore_probe_threshold: 5,
            enable_ignore_dir_cache: true,
        }
    }
}

impl WatchConfig {
    pub(crate) fn debounce_for(&self, mode: WatchMode) -> Duration {
        match mode {
            WatchMode::Active => self.active_debounce,
            WatchMode::Inactive => self.inactive_debounce,
        }
    }

    pub(crate) fn max_wait_for(&self, mode: WatchMode) -> Duration {
        match mode {
            WatchMode::Active => self.active_max_wait,
            WatchMode::Inactive => self.inactive_max_wait,
        }
    }

    pub(crate) fn cooldown_for(&self, mode: WatchMode) -> Duration {
        match mode {
            WatchMode::Active => self.active_cooldown,
            WatchMode::Inactive => self.inactive_cooldown,
        }
    }
}

/// 单个工作树监听涉及的规范化目录集合。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WatchPaths {
    pub root: PathBuf,
    pub git_dir: PathBuf,
    pub git_common_dir: PathBuf,
}

/// 合并并防抖后向调用方发射的监听事件摘要（恒定有界内存）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchEvent {
    pub worktree_id: RepositoryId,
    pub worktree_changed: bool,
    pub git_state_changed: bool,
    pub git_refs_changed: bool,
    pub rescan: bool,
    pub paths_overflow: bool,
    pub has_dir_event: bool,
    pub touched_paths: Vec<String>,
    pub degraded_reason: Option<String>,
}

impl WatchEvent {
    pub fn empty(worktree_id: RepositoryId) -> Self {
        Self {
            worktree_id,
            worktree_changed: false,
            git_state_changed: false,
            git_refs_changed: false,
            rescan: false,
            paths_overflow: false,
            has_dir_event: false,
            touched_paths: Vec::new(),
            degraded_reason: None,
        }
    }

    pub fn degraded(worktree_id: RepositoryId, reason: impl Into<String>) -> Self {
        let mut event = Self::empty(worktree_id);
        event.degraded_reason = Some(reason.into());
        event
    }

    pub fn is_empty(&self) -> bool {
        !self.worktree_changed
            && !self.git_state_changed
            && !self.git_refs_changed
            && !self.rescan
            && self.degraded_reason.is_none()
    }

    pub fn record_touched_path(&mut self, path: String) {
        if self.paths_overflow || path.is_empty() {
            return;
        }
        if self.touched_paths.iter().any(|existing| existing == &path) {
            return;
        }
        if self.touched_paths.len() >= MAX_TOUCHED_PATHS {
            self.paths_overflow = true;
            self.touched_paths.clear();
            return;
        }
        self.touched_paths.push(path);
    }

    /// 将另一条事件无损折叠进当前事件；布尔标志按位或，降级原因不可被普通事件覆盖。
    pub fn merge(&mut self, other: WatchEvent) {
        self.worktree_changed |= other.worktree_changed;
        self.git_state_changed |= other.git_state_changed;
        self.git_refs_changed |= other.git_refs_changed;
        self.rescan |= other.rescan;
        self.has_dir_event |= other.has_dir_event;
        if self.degraded_reason.is_none() {
            self.degraded_reason = other.degraded_reason;
        }
        if self.paths_overflow || other.paths_overflow {
            self.paths_overflow = true;
            self.touched_paths.clear();
        } else {
            for path in other.touched_paths {
                self.record_touched_path(path);
            }
        }
    }
}
