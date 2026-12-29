import { batch, effect, signal, type Signal } from "nsh";
import type { Draft } from "../contracts/commit";
import type { FileStatus, GitError, GitService, ServiceResult, WatchEvent, WorkspaceOverview } from "../contracts/git";
import { canAmendWorkspace } from "./commit";
import {
  branchesEqual,
  createWatchController,
  mergePendingRefresh,
  overviewEquals,
  shouldRefreshDiffForWatch,
  type PendingRefresh,
  type RefreshTriggerSource,
  type WindowVisibilityMode,
} from "./refresh";

const FOCUS_REFRESH_COOLDOWN_MS = 1500;

export interface SilentRefreshDeps {
  service: GitService;
  invalidateReviews?: (event?: WatchEvent) => void;
  isDisposed: () => boolean;
  busy: () => string;
  repo: () => string;
  version: () => number;
  navigation: () => number;
  epochOf: (id: string) => number;
  loading: () => boolean;
  refreshing: () => boolean;
  overview: () => WorkspaceOverview | undefined;
  workspaceError: () => GitError | undefined;
  activeOverviewFile: () => FileStatus | undefined;
  windowMode: Signal<WindowVisibilityMode>;
  confirmOpen: () => boolean;
  popupOpen: () => boolean;
  stashOpen: () => boolean;
  discardOpen: () => boolean;
  previewing: () => boolean;
  preparing: () => boolean;
  selections: Map<string, string[]>;
  restoreDraft: (id: string) => Promise<ServiceResult<Draft | null>>;
  refreshed: (id: string) => boolean;
  chosen: () => string[];
  chosenSet: () => ReadonlySet<string>;
  setChosen: (paths: string[]) => void;
  draft: () => string;
  setDraft: (text: string) => void;
  commitMode: () => string;
  setCommitModeCommit: () => void;
  clearPrefetchedDiff: () => void;
  setOverview: (overview: WorkspaceOverview) => void;
  clearWorkspaceError: () => void;
  setStatus: (text: string) => void;
  setSettledRepo: (id: string) => void;
  selected: () => string;
  setSelected: (path: string) => void;
  diffRefreshSeq: Signal<number>;
  refsRefreshSeq: Signal<number>;
  syncSelectionAfterRefresh: (
    id: string,
    cleared: boolean,
    options: { nextChosen: string[]; persist: boolean },
  ) => void;
}

// 静默刷新与文件监听协调：串行合并焦点、监听与唤醒事件，并统一守卫仓库绑定代际。
export function createSilentRefresh(deps: SilentRefreshDeps) {
  const { service, epochOf } = deps;
  const disposed = deps.isDisposed;
  const windowMode = deps.windowMode;
  const diffRefreshSeq = deps.diffRefreshSeq;
  const refsRefreshSeq = deps.refsRefreshSeq;
  const silentInFlight = signal(false);
  const watchDegraded = signal<string | undefined>(undefined);
  let pendingRefresh: PendingRefresh | undefined;
  let dirtySeq = 0;
  let cooldownTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSyncedAt = 0;

  function markSynced() {
    lastSyncedAt = Date.now();
  }

  function clearCooldownTimer() {
    if (cooldownTimer !== undefined) {
      clearTimeout(cooldownTimer);
      cooldownTimer = undefined;
    }
  }

  function clearPendingRefresh() {
    pendingRefresh = undefined;
    clearCooldownTimer();
  }

  function isSilentRefreshBlocked(options?: { ignoreInFlight?: boolean }): boolean {
    return (
      disposed() ||
      windowMode() === "background" ||
      !deps.repo() ||
      !!deps.busy() ||
      deps.loading() ||
      deps.refreshing() ||
      (!options?.ignoreInFlight && silentInFlight()) ||
      deps.confirmOpen() ||
      deps.previewing() ||
      deps.preparing() ||
      deps.discardOpen() ||
      deps.popupOpen() ||
      deps.stashOpen()
    );
  }

  function canSilentRefresh(): boolean {
    return !isSilentRefreshBlocked();
  }

  function enqueueSilentRefresh(
    source: RefreshTriggerSource,
    watchEvent?: WatchEvent,
    forceDiffRefresh = false,
  ) {
    if (disposed() || !deps.repo()) return;
    if (source === "focus" && !watchEvent && !forceDiffRefresh && !canSilentRefresh()) return;
    pendingRefresh = mergePendingRefresh(pendingRefresh, source, watchEvent, forceDiffRefresh);
    dirtySeq++;
    scheduleDrain();
  }

  function scheduleDrain() {
    if (!pendingRefresh || !canSilentRefresh()) return;
    if (cooldownTimer !== undefined) return;
    const now = Date.now();
    if (
      pendingRefresh.source === "focus" &&
      !pendingRefresh.watchEvent &&
      !pendingRefresh.forceDiffRefresh
    ) {
      const elapsed = now - lastSyncedAt;
      if (elapsed < FOCUS_REFRESH_COOLDOWN_MS) {
        // 纯焦点刷新在冷却期内跳过，避免高频切窗重复触发；若有 watch 事件或强制补刷标记则不丢弃。
        pendingRefresh = undefined;
        return;
      }
    }
    clearCooldownTimer();
    const request = pendingRefresh;
    pendingRefresh = undefined;
    const startedSeq = dirtySeq;
    void runSilentRefresh(request, startedSeq);
  }

  function scheduleLockRetry(request: PendingRefresh) {
    if (disposed() || request.lockRetryUsed || !request.watchEvent) return;
    pendingRefresh = mergePendingRefresh(
      pendingRefresh,
      request.source,
      request.watchEvent,
      !!request.forceDiffRefresh,
    );
    pendingRefresh.lockRetryUsed = true;
    dirtySeq++;
    clearCooldownTimer();
    cooldownTimer = setTimeout(() => {
      cooldownTimer = undefined;
      if (!disposed()) scheduleDrain();
    }, 650);
  }

  const watchController = createWatchController({
    service,
    getRepo: () => deps.repo(),
    getEpoch: epochOf,
    getWindowMode: () => windowMode(),
    isDisposed: disposed,
    onEvent: (event) => {
      deps.invalidateReviews?.(event);
      if (!event.degradedReason) watchDegraded.set(undefined);
      enqueueSilentRefresh("watch", event);
    },
    onDegraded: (reason) => {
      deps.invalidateReviews?.();
      watchDegraded.set(reason);
    },
  });

  effect(() => {
    // 任意阻塞交互解除或窗口从后台恢复可见后，通过微任务排空挂起的静默刷新。
    const blockedNow = isSilentRefreshBlocked();
    if (!blockedNow && pendingRefresh) {
      queueMicrotask(() => scheduleDrain());
    }
  });

  async function runSilentRefresh(request: PendingRefresh, startedSeq: number) {
    if (!canSilentRefresh()) {
      pendingRefresh = mergePendingRefresh(
        pendingRefresh,
        request.source,
        request.watchEvent,
        !!request.forceDiffRefresh,
      );
      return;
    }
    const id = deps.repo();
    const ver = deps.version();
    const nav = deps.navigation();
    const epoch = epochOf(id);
    const hadWorkspaceError = !!deps.workspaceError();
    const hadOverview = !!deps.overview();
    const prevOverview = deps.overview();
    const prevHeadKey = prevOverview
      ? `${prevOverview.head.kind}:${prevOverview.head.branch ?? ""}:${prevOverview.head.commit ?? ""}`
      : "";
    silentInFlight.set(true);
    try {
      if (!hadOverview) {
        const activated = await service.activateRepository(id);
        if (
          disposed() ||
          !activated.ok ||
          deps.repo() !== id ||
          deps.version() !== ver ||
          deps.navigation() !== nav ||
          epoch !== epochOf(id)
        ) {
          return;
        }
        watchController.ensureWatching(id, false);
      }
      const restoring = !deps.selections.has(id);
      const [ovResult, saved] = await Promise.all([
        service.overview(id),
        restoring ? deps.restoreDraft(id) : undefined,
      ]);
      if (
        disposed() ||
        deps.repo() !== id ||
        deps.version() !== ver ||
        deps.navigation() !== nav ||
        epoch !== epochOf(id)
      ) {
        return;
      }
      if (isSilentRefreshBlocked({ ignoreInFlight: true })) {
        // 刷新返回瞬间用户刚好打开弹层或启动写操作：回填挂起事件，待交互结束后再同步。
        pendingRefresh = mergePendingRefresh(
          pendingRefresh,
          request.source,
          request.watchEvent,
          !!request.forceDiffRefresh,
        );
        dirtySeq++;
        return;
      }
      if (!ovResult.ok || (saved && !saved.ok)) {
        deps.invalidateReviews?.();
        // 遇到临时 Git 锁占用时保留一次短退避重试，避免锁释放事件被过滤后界面长期停留在旧态。
        if (!ovResult.ok && ovResult.error.kind === "gitLocked") {
          scheduleLockRetry(request);
        }
        return;
      }
      markSynced();
      const nextOverview = ovResult.value;
      const unchanged = !hadWorkspaceError && overviewEquals(prevOverview, nextOverview);
      if (request.source === "focus" && !unchanged) deps.invalidateReviews?.();
      const nextHeadKey = `${nextOverview.head.kind}:${nextOverview.head.branch ?? ""}:${nextOverview.head.commit ?? ""}`;
      const branchesChanged =
        !prevOverview || !branchesEqual(prevOverview.branches, nextOverview.branches);
      const shouldRefreshRefs =
        nextHeadKey === prevHeadKey &&
        (branchesChanged || !!request.watchEvent?.gitRefsChanged || !!request.watchEvent?.rescan);
      const watchOnline = watchController.isOnlineFor(id) && !watchDegraded();
      const shouldRefreshDiff =
        request.source === "focus"
          ? !!request.forceDiffRefresh ||
            !watchOnline ||
            !unchanged ||
            (request.watchEvent !== undefined &&
              shouldRefreshDiffForWatch(request.watchEvent, deps.activeOverviewFile()))
          : shouldRefreshDiffForWatch(request.watchEvent, deps.activeOverviewFile());

      if (unchanged) {
        batch(() => {
          if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
          if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
        });
        return;
      }
      const previous = restoring ? saved?.value?.selectedPaths : deps.chosen();
      const previousSet = previous
        ? restoring ? new Set(previous) : deps.chosenSet()
        : undefined;
      const nextChosen = nextOverview.files
        .filter(
          ({ path, state, eligibility }) =>
            eligibility.allowed &&
            (previousSet
              ? previousSet.has(path)
              : state.kind === "changed" &&
                state.index !== "unchanged" &&
                state.worktree === "unchanged"),
        )
        .map((file) => file.path);
      const chosenChanged =
        !restoring &&
        (nextChosen.length !== deps.chosen().length ||
          nextChosen.some((p, i) => p !== deps.chosen()[i]));
      const mustResetCommitMode = !canAmendWorkspace(nextOverview);
      let cleared = false;
      batch(() => {
        deps.clearPrefetchedDiff();
        deps.setOverview(nextOverview);
        if (hadWorkspaceError) {
          deps.clearWorkspaceError();
          deps.setStatus("就绪");
        }
        if (restoring && saved?.value && !deps.draft().trim()) {
          deps.setDraft(saved.value.message);
        }
        if (restoring) {
          deps.setChosen(nextChosen);
        }
        if (mustResetCommitMode && deps.commitMode() !== "commit") {
          deps.setCommitModeCommit();
        }
        if (deps.selected() && !nextOverview.files.some((f) => f.path === deps.selected())) {
          deps.setSelected("");
        }
        cleared = deps.refreshed(id);
        deps.setSettledRepo(id);
        if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
        if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
      });
      deps.syncSelectionAfterRefresh(id, cleared, { nextChosen, persist: chosenChanged });
    } catch {
      deps.invalidateReviews?.();
      // 静默刷新遇到临时异常时保留当前工作区界面，不标记已同步，等待下次刷新重试。
    } finally {
      silentInFlight.set(false);
      if (!disposed() && pendingRefresh && dirtySeq > startedSeq) {
        scheduleDrain();
      }
    }
  }

  function refreshOnFocus() {
    if (!watchController.isOnlineFor(deps.repo()) || watchDegraded()) deps.invalidateReviews?.();
    enqueueSilentRefresh("focus");
  }

  function setWindowMode(nextMode: WindowVisibilityMode) {
    if (disposed()) return;
    const prevMode = windowMode();
    if (prevMode === nextMode) return;
    if (nextMode === "background" || prevMode === "background") deps.invalidateReviews?.();
    windowMode.set(nextMode);
    const id = deps.repo();
    const canWatch = !!id && !deps.loading() && !deps.workspaceError() && !!deps.overview();
    watchController.handleWindowModeChange(nextMode, id, canWatch);
    if (prevMode === "background" && nextMode !== "background") {
      // 从后台休眠恢复可见：绕过焦点冷却并强制补刷 Diff，确保覆盖休眠期间停监听导致的改动。
      lastSyncedAt = 0;
      enqueueSilentRefresh("focus", undefined, true);
    } else if (nextMode === "active") {
      enqueueSilentRefresh("focus");
    }
  }

  function onSystemWake() {
    if (disposed()) return;
    deps.invalidateReviews?.();
    const id = deps.repo();
    if (!id) return;
    if (windowMode() !== "background" && !deps.loading() && !deps.workspaceError() && !!deps.overview()) {
      watchController.ensureWatching(id, true);
    }
    lastSyncedAt = 0;
    enqueueSilentRefresh("focus", undefined, true);
  }

  return {
    watchController,
    watchDegraded,
    markSynced,
    clearPendingRefresh,
    enqueueSilentRefresh,
    refreshOnFocus,
    setWindowMode,
    onSystemWake,
  };
}
