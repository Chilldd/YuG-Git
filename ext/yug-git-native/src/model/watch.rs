//! 文件系统实时监听的桥接数据类型。

use nsh_core::prelude::{JsObject, PropEnum};
use yug_git_core::{WatchEvent, WatchMode};

use super::{BridgeResult, GitError};

/// 监听器的调度档位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum WatchModeDto {
    /// 窗口前台聚焦：低延迟防抖。
    Active,
    /// 窗口可见但失焦：适度放宽节流降低资源占用。
    Inactive,
}

impl From<WatchModeDto> for WatchMode {
    fn from(mode: WatchModeDto) -> Self {
        match mode {
            WatchModeDto::Active => WatchMode::Active,
            WatchModeDto::Inactive => WatchMode::Inactive,
        }
    }
}

/// 合并防抖后推送给前端的工作树监听事件。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WatchEventDto {
    /// 关联工作树标识。
    pub worktree_id: String,
    /// 工作区文件是否发生变化。
    pub worktree_changed: bool,
    /// Git 元数据状态（索引、进行中操作等）是否发生变化。
    pub git_state_changed: bool,
    /// HEAD 或分支/远端引用是否发生变化。
    pub git_refs_changed: bool,
    /// 是否发生缓冲区溢出或需全量重扫。
    pub rescan: bool,
    /// 变更路径数量是否超过上限并转为粗粒度标记。
    pub paths_overflow: bool,
    /// 是否包含目录级变更事件。
    pub has_dir_event: bool,
    /// 有界去重后的 Git 风格相对路径列表。
    pub touched_paths: Vec<String>,
    /// 监听器发生不可恢复降级时的原因说明。
    pub degraded_reason: Option<String>,
}

impl From<WatchEvent> for WatchEventDto {
    fn from(event: WatchEvent) -> Self {
        Self {
            worktree_id: event.worktree_id.as_str().to_owned(),
            worktree_changed: event.worktree_changed,
            git_state_changed: event.git_state_changed,
            git_refs_changed: event.git_refs_changed,
            rescan: event.rescan,
            paths_overflow: event.paths_overflow,
            has_dir_event: event.has_dir_event,
            touched_paths: event.touched_paths,
            degraded_reason: event.degraded_reason,
        }
    }
}

/// 启动工作树文件系统监听的结果。
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WatchStartResult {
    /// 是否启动成功。
    pub ok: bool,
    /// 启动失败时的结构化错误。
    pub error: Option<GitError>,
}

impl WatchStartResult {
    pub(crate) fn from_result(result: BridgeResult<()>) -> Self {
        match result {
            Ok(()) => Self {
                ok: true,
                error: None,
            },
            Err(error) => Self {
                ok: false,
                error: Some(*error),
            },
        }
    }
}
