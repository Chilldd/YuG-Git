//! 工作树文件系统实时监听：路径归一化、事件过滤、动态忽略目录缓存与 O(1) 防抖合并。

mod coalescer;
mod ignore_cache;
mod model;
mod paths;
mod watcher;

#[cfg(test)]
pub(crate) use coalescer::{EventCoalescer, PollAction};
pub(crate) use model::WatchPaths;
pub use model::{WatchConfig, WatchEvent, WatchMode, MAX_TOUCHED_PATHS};
pub use watcher::WorktreeWatcher;

pub(crate) use watcher::RefsObserver;
