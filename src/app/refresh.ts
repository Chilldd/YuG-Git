import {
  mergeWatchEvents,
  type FileStatus,
  type GitService,
  type WatchEvent,
  type WatchMode,
} from "../contracts/git";

export type WindowVisibilityMode = "active" | "inactive" | "background";

export type RefreshTriggerSource = "focus" | "watch";

export interface PendingRefresh {
  source: RefreshTriggerSource;
  watchEvent?: WatchEvent;
  lockRetryUsed?: boolean;
}

const BACKGROUND_STOP_DELAY_MS = 2500;

function normalizeGitPathForCompare(path: string): string {
  return path.replaceAll("\\", "/");
}

function sameGitPath(a: string, b: string): boolean {
  const left = normalizeGitPathForCompare(a);
  const right = normalizeGitPathForCompare(b);
  return left === right || left.toLowerCase() === right.toLowerCase();
}

/**
 * 保守判断是否需要重读当前选中文件的 Diff。
 *
 * 仅当事件明确为非溢出、非 rescan、非目录、非 .git 元数据变更的单文件工作区事件，
 * 且受影响路径既不命中当前文件 `path` 也不命中 `originalPath` 时才跳过刷新。
 */
export function shouldRefreshDiffForWatch(
  event: WatchEvent | undefined,
  activeFile: FileStatus | undefined,
): boolean {
  if (!activeFile) return false;
  if (!event) return true;
  if (
    event.rescan ||
    event.pathsOverflow ||
    event.hasDirEvent ||
    event.gitStateChanged ||
    event.gitRefsChanged
  ) {
    return true;
  }
  if (!event.worktreeChanged || event.touchedPaths.length === 0) {
    return false;
  }
  for (const touched of event.touchedPaths) {
    if (sameGitPath(touched, activeFile.path)) return true;
    if (activeFile.originalPath && sameGitPath(touched, activeFile.originalPath)) return true;
  }
  return false;
}

export function mergePendingRefresh(
  current: PendingRefresh | undefined,
  source: RefreshTriggerSource,
  watchEvent?: WatchEvent,
): PendingRefresh {
  if (!current) {
    return { source, watchEvent };
  }
  // 焦点刷新具备保守兜底语义，与 watch 合并时保留 focus 来源以确保 Diff 兜底。
  const nextSource: RefreshTriggerSource =
    current.source === "focus" || source === "focus" ? "focus" : "watch";
  let mergedEvent = current.watchEvent;
  if (watchEvent) {
    mergedEvent = mergedEvent ? mergeWatchEvents(mergedEvent, watchEvent) : watchEvent;
  }
  return { source: nextSource, watchEvent: mergedEvent };
}

export interface WatchControllerOptions {
  service: GitService;
  getRepo: () => string;
  getEpoch: (id: string) => number;
  getWindowMode: () => WindowVisibilityMode;
  isDisposed: () => boolean;
  onEvent: (event: WatchEvent) => void;
  onDegraded: (reason: string) => void;
}

/**
 * 管理当前活跃工作树的文件系统监听会话、窗口三态切档、后台延迟休眠与前端闭包级 epoch 防串台。
 */
export function createWatchController(options: WatchControllerOptions) {
  let watchToken = 0;
  let activeId = "";
  let activeEpoch = -1;
  let activeMode: WatchMode | undefined;
  let backgroundTimer: ReturnType<typeof setTimeout> | undefined;

  function clearBackgroundTimer() {
    if (backgroundTimer !== undefined) {
      clearTimeout(backgroundTimer);
      backgroundTimer = undefined;
    }
  }

  function stopImmediate() {
    clearBackgroundTimer();
    watchToken++;
    activeId = "";
    activeEpoch = -1;
    activeMode = undefined;
    if (options.service.capabilities.fileWatch) {
      options.service.stopWatch();
    }
  }

  async function stopAndWait() {
    clearBackgroundTimer();
    watchToken++;
    activeId = "";
    activeEpoch = -1;
    activeMode = undefined;
    if (options.service.capabilities.fileWatch) {
      await options.service.stopWatchAndWait();
    }
  }

  function ensureWatching(id: string, forceRestart = false) {
    if (options.isDisposed() || !options.service.capabilities.fileWatch || !id) return;
    const windowMode = options.getWindowMode();
    if (windowMode === "background") {
      scheduleBackgroundStop();
      return;
    }
    clearBackgroundTimer();
    const epoch = options.getEpoch(id);
    if (!forceRestart && activeId === id && activeEpoch === epoch) {
      if (activeMode !== windowMode) {
        activeMode = windowMode;
        options.service.setWatchMode(id, windowMode);
      }
      return;
    }

    const token = ++watchToken;
    activeId = id;
    activeEpoch = epoch;
    activeMode = windowMode;

    void options.service
      .startWatch(id, windowMode, (event) => {
        if (
          options.isDisposed() ||
          token !== watchToken ||
          event.worktreeId !== id ||
          options.getRepo() !== id ||
          options.getEpoch(id) !== epoch
        ) {
          return;
        }
        if (event.degradedReason) {
          activeId = "";
          activeEpoch = -1;
          activeMode = undefined;
          options.onDegraded(event.degradedReason);
        }
        options.onEvent(event);
      })
      .then((result) => {
        if (options.isDisposed() || token !== watchToken) return;
        if (!result.ok) {
          activeId = "";
          activeEpoch = -1;
          activeMode = undefined;
          options.onDegraded(result.error.reason);
          return;
        }
        // 启动期间若窗口在 active / inactive 间切换，同步校准一次档位。
        const latestMode = options.getWindowMode();
        if (latestMode === "background") {
          scheduleBackgroundStop();
        } else if (latestMode !== activeMode) {
          activeMode = latestMode;
          options.service.setWatchMode(id, latestMode);
        }
      });
  }

  function scheduleBackgroundStop() {
    if (!activeId || backgroundTimer !== undefined) return;
    backgroundTimer = setTimeout(() => {
      backgroundTimer = undefined;
      if (options.isDisposed()) return;
      if (options.getWindowMode() === "background") {
        stopImmediate();
      }
    }, BACKGROUND_STOP_DELAY_MS);
  }

  function handleWindowModeChange(nextMode: WindowVisibilityMode, id: string, canWatch: boolean) {
    if (options.isDisposed() || !options.service.capabilities.fileWatch) return;
    if (nextMode === "background") {
      scheduleBackgroundStop();
      return;
    }
    clearBackgroundTimer();
    if (!canWatch || !id) return;
    ensureWatching(id, false);
  }

  function isActiveFor(id: string): boolean {
    return !!id && activeId === id && activeEpoch === options.getEpoch(id);
  }

  return {
    ensureWatching,
    handleWindowModeChange,
    stopImmediate,
    stopAndWait,
    isActiveFor,
    dispose: stopImmediate,
  };
}
