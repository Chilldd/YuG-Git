import { createDiffPrefetch } from "./diffPrefetch";
import { canAmendWorkspace, canPrepareCommit, createCommit } from "./commit";
import { createBranchOps } from "./branchOps";
import { createHistory } from "./history";
import { createPatchReader } from "./changes";
import { createReviewState, nextReviewPath } from "./review";
import { createFadeMotion, motionDuration, motionOpacity } from "../ui/motion";
import { createPreferences, type UiPreferences } from "./preferences";
import { createRemoteOps } from "./remoteOps";
import { createRepositoryOps, type RepositoryLoadOptions } from "./repositoryOps";
import { createSilentRefresh } from "./silentRefresh";
import { createSessionGuard } from "./session";
import { createStash } from "./stash";
import { createVisualFeedback, type VisualTarget } from "./visualFeedback";
import { createWorktrees } from "./worktrees";
import {
  createOperationCoordinator,
  isBranchOperation,
  type NoticeRetry,
  type OperationKind,
  type WriteCoordinator,
} from "./operations";
import {
  branchesEqual,
  filesEqual,
  overviewEquals,
  type WindowVisibilityMode,
} from "./refresh";
import { batch, signal, computed, cleanup, effect, linkedSignal, untracked, Clipboard } from "nsh";
import type { DiffContent } from "../contracts/diff";
import {
  repoName,
  type FileStatus,
  type GitService,
  type WorkspaceOverview,
  type Mode,
  type RepositoryEntry,
  type GitError,
} from "../contracts/git";
import { errorMessage } from "../contracts/result";

export type WorkspaceTab = "overview" | "changes" | "history" | "worktrees" | "stash";
export type { UiPreferences } from "./preferences";

export type ConfirmDialog =
  | { kind: "removeRepo"; id: string; title: string; message: string; detail?: string; confirmLabel?: string }
  | { kind: "revert"; id: string; branch: string; head: string; commit: string; title: string; message: string; detail?: string; confirmLabel?: string }
  | { kind: "discardHunk"; id: string; path: string; branch: string; head: string; expected: string; index: number; large: boolean; title: string; message: string; detail?: string; confirmLabel?: string }
  | {
      kind: "deleteBranch";
      branch: string;
      force: boolean;
      title: string;
      message: string;
      detail?: string;
      confirmLabel?: string;
    }
  | {
      kind: "mergeBranch";
      branch: string;
      updateFirst: boolean;
      title: string;
      message: string;
      detail?: string;
      confirmLabel: string;
    }
  | {
      kind: "push";
      title: string;
      message: string;
      detail?: string;
      confirmLabel: string;
    }
  | {
      kind: "abortMerge";
      title: string;
      message: string;
      detail?: string;
      confirmLabel: string;
    };

function parentTail(path: string): string {
  const parts = path.replaceAll("\\", "/").replace(/\/+$/, "").split("/").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : parts[0] || path;
}


export function createState(service: GitService) {
  const capabilities = service.capabilities;
  const repos = signal<RepositoryEntry[]>([]);
  const pinOrder = signal<string[]>([]);
  const repo = signal("");
  const settledRepo = signal("");
  const overview = signal<WorkspaceOverview | undefined>(undefined);
  const diffPrefetch = createDiffPrefetch(service, (id, ticket, epoch) =>
    !disposed && ticket === version && epoch === epochOf(id));
  const tab = signal<WorkspaceTab>("overview");
  // 两栏共用同一条过渡，切换页签重建标题时仍从当前帧继续。
  const headerMotion = createFadeMotion({
    value: settledRepo,
    tab,
    duration: motionDuration.repository,
    startOpacity: motionOpacity.headingStart,
  });
  const overviewTab = computed(() => tab() === "overview");
  const history = computed(() => tab() === "history");
  const historyListVisible = computed(() => tab() === "history" || tab() === "overview");
  const worktreesTab = computed(() => tab() === "worktrees");
  const stashTab = computed(() => tab() === "stash");
  const gitVersion = signal("");
  const gitError = signal<GitError | undefined>(undefined);
  const initError = signal<GitError | undefined>(undefined);
  const workspaceError = signal<GitError | undefined>(undefined);
  const noticeError = signal<GitError | undefined>(undefined);
  const noticeRetry = signal<NoticeRetry | undefined>(undefined);
  const status = signal("就绪");
  const loading = signal(true);
  const skeleton = signal(true);
  const refreshing = signal(false);
  const diffRefreshSeq = signal(0);
  const refsRefreshSeq = signal(0);
  const windowMode = signal<WindowVisibilityMode>("active");
  let skeletonTimer: ReturnType<typeof setTimeout> | undefined;

  function clearSkeletonTimer() {
    if (skeletonTimer !== undefined) {
      clearTimeout(skeletonTimer);
      skeletonTimer = undefined;
    }
  }
  const popup = signal("");
  const stashOpen = signal(false);
  const confirm = signal<ConfirmDialog | undefined>(undefined);
  const commitMode = signal<Mode>("commit");
  let autoFilledAmendMessage: string | undefined;
  let amendAutofillSeq = 0;

  function clearAmendAutofill() {
    amendAutofillSeq++;
    autoFilledAmendMessage = undefined;
  }

  const selections = new Map<string, string[]>();
  function setNotice(error: GitError | undefined, retry?: NoticeRetry) {
    batch(() => {
      noticeError.set(error);
      noticeRetry.set(error ? retry : undefined);
    });
  }
  function dismissNotice() {
    setNotice(undefined);
  }
  const canEditDraft = () =>
    !loading() && !!settledRepo() && repo() === settledRepo() && !!overview() && !workspaceError();
  const submission = createCommit(
    service,
    settledRepo,
    (error) => setNotice(error),
    canEditDraft,
  );
  const {
    activeOperation, busy, operationReport, setOperationReport, dismissOperationReport,
    beginOperation, endOperation, runWrite, runRepoOperation,
  } = createOperationCoordinator({
    repo,
    canWrite: () => canEditDraft() && !refreshing(),
    hasOverview: () => !!overview(),
    cancelPreview: () => submission.cancel(),
    setStatus: (label) => status.set(label),
    disposed: () => disposed,
    onBegin: (op) => { if (op.kind !== "pin") review.invalidate(); },
    beginRequest(id) {
      const ticket = ++navigation;
      const epoch = epochOf(id);
      return () => isCurrentRequest(id, epoch, ticket);
    },
  });
  const chosen = submission.chosen;
  const chosenSet = submission.chosenSet;
  const selected = signal("");
  const discardTarget = linkedSignal(() => {
    void selected();
    return "";
  });
  const draft = submission.message;
  const drafts = new Map<string, string>();

  const overviewFiles = computed(() => overview()?.files ?? []);
  const review = createReviewState({
    service,
    scope: () => {
      const head = overview()?.head;
      return JSON.stringify([settledRepo(), head?.kind, head?.branch, head?.commit]);
    },
    enabled: () => canEditDraft() && !busy() && !refreshing() && tab() === "changes",
    setStatus: (message) => status.set(message),
  });
  const reviewedCount = computed(() => overviewFiles().filter((f) => review.status(f.path) === "reviewed").length);
  const committableCount = computed(() =>
    overviewFiles().filter((f) => f.eligibility.allowed).length,
  );
  const conflictFiles = computed(() => overviewFiles().filter((f) => f.state.kind === "unmerged"));
  const activeOverviewFile = computed(
    () => overviewFiles().find((f) => f.path === selected()) ?? overviewFiles()[0],
  );
  const activeConflictIndex = computed(() => {
    const conflicts = conflictFiles();
    const active = activeOverviewFile();
    if (!conflicts.length || !active) return -1;
    return conflicts.findIndex((f) => f.path === active.path);
  });
  const searchRequestSeq = signal(0);
  const diffSearchRequestSeq = signal(0);
  const stashFocusRequestSeq = signal(0);
  const activeSearchTarget = signal<"list" | "diff">("list");
  const shortcutsOpen = signal(false);
  const currentRepo = computed(() => repos().find((entry) => entry.id === repo()));
  const settledRepoEntry = computed(() => repos().find((entry) => entry.id === settledRepo()) ?? currentRepo());
  const pinnedRepos = computed(() => {
    const map = new Map(repos().filter((entry) => entry.pinned).map((entry) => [entry.id, entry]));
    return pinOrder()
      .map((id) => map.get(id))
      .filter((entry): entry is RepositoryEntry => !!entry);
  });

  const repoDisplayNames = computed(() => {
    const counts = new Map<string, number>();
    for (const entry of repos()) {
      const base = repoName(entry.path);
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    const names = new Map<string, string>();
    for (const entry of repos()) {
      const base = repoName(entry.path);
      names.set(entry.id, (counts.get(base) ?? 0) > 1 ? parentTail(entry.path) : base);
    }
    function selectConflict(step: 1 | -1) {
    const conflicts = conflictFiles();
    if (!conflicts.length) return;
    const currentIdx = activeConflictIndex();
    const nextIdx =
      currentIdx < 0
        ? step === 1
          ? 0
          : conflicts.length - 1
        : (currentIdx + step + conflicts.length) % conflicts.length;
    setTab("changes");
    selected.set(conflicts[nextIdx]!.path);
  }

  return { counts, names };
  });

  function displayName(entry: RepositoryEntry): string {
    const base = repoName(entry.path);
    const { counts, names } = repoDisplayNames();
    const cached = names.get(entry.id);
    if (cached !== undefined) return cached;
    return (counts.get(base) ?? 0) > 1 ? parentTail(entry.path) : base;
  }

  let version = 0;
  let navigation = 0;
  let listRequest = 0;
  let disposed = false;
  const sessionGuard = createSessionGuard();
  const { epochOf, bumpEpoch } = sessionGuard;
  const visualFeedback = createVisualFeedback({
    repo: settledRepo,
    epochOf,
  });

  function recordVisualChange(
    repoId: string,
    kind: OperationKind,
    targets: readonly VisualTarget[],
    operationId?: number,
  ) {
    visualFeedback.record({
      operationId,
      repoId,
      epoch: epochOf(repoId),
      kind,
      targets,
    });
  }

  function isCurrentRequest(id: string, epoch: number, ticket: number): boolean {
    return sessionGuard.isCurrent(id, epoch, ticket, {
      disposed,
      currentRepo: repo(),
      navigation,
    });
  }

  const preferences = createPreferences({
    isDisposed: () => disposed,
    onStatus: (text) => status.set(text),
  });
  const {
    pref,
    dragged,
    measured,
    minLeft,
    maxLeft,
    left,
    maxLog,
    log,
    codeFontSize,
    codeLineHeight,
    setCodeFontSize,
    adjustCodeFontSize,
    resetCodeFontSize,
    save,
    flushSave,
  } = preferences;

  cleanup(() => {
    disposed = true;
    amendAutofillSeq++;
    clearSkeletonTimer();
    clearPendingRefresh();
    watchController.dispose();
    void flushSave();
    version++;
  });

  preferences.load();

  function reset() {
    confirm.set(undefined);
    discardTarget.set("");
    popup.set("");
  }

  function setTab(next: WorkspaceTab) {
    if (next === "history" && !capabilities.history) return;
    if (next === "worktrees" && !capabilities.worktreeManage) return;
    if (next === "stash" && !capabilities.stash) return;
    submission.cancel();
    discardTarget.set("");
    tab.set(next);
    if (next === "stash") {
      if (!stashOpen()) stashState.openDialog();
    } else if (stashOpen()) {
      stashState.closeDialog();
    }
  }

  function openStashView() {
    if (!capabilities.stash || !repo()) return;
    setTab("stash");
  }

  const sidebarCollapsed = computed(() => pref().sidebarCollapsed);
  function toggleSidebar() {
    save({ sidebarCollapsed: !pref().sidebarCollapsed });
  }

  const needsCount = computed(() => {
    const ov = overview();
    if (!ov) return 0;
    let count = 0;
    const hasConflicts = conflictFiles().length > 0;
    if (hasConflicts) count++;
    else if (ov.operation) count++;
    if (ov.head.kind === "detached") count++;
    if (overviewFiles().length > 0 && !hasConflicts) count++;
    const ab = ov.head.upstream?.aheadBehind;
    if (ab && ab.behind > 0) count++;
    if ((ab && ab.ahead > 0) || (ov.head.kind === "branch" && !ov.head.upstream)) count++;
    return count;
  });

  function setHistory(next: boolean) {
    setTab(next ? "history" : "changes");
  }

  function exitAmendMode(nextMode: Mode = "commit") {
    const shouldClearDraft =
      commitMode() === "amend" &&
      autoFilledAmendMessage !== undefined &&
      draft() === autoFilledAmendMessage;
    clearAmendAutofill();
    if (commitMode() !== nextMode) {
      commitMode.set(nextMode);
    }
    if (shouldClearDraft) {
      submission.setMessage("");
    }
  }

  function setCommitMode(mode: Mode) {
    if (!capabilities.commit) return;
    if (mode === "push" && !capabilities.remoteSync) return;
    if (mode === "amend" && !canAmendWorkspace(overview())) return;
    if (mode !== "amend") {
      exitAmendMode(mode);
      return;
    }
    commitMode.set(mode);
    if (!draft().trim()) {
      const id = settledRepo();
      const headCommit = overview()?.head.kind === "branch" ? overview()?.head.commit : null;
      if (id && canEditDraft() && headCommit) {
        const epoch = epochOf(id);
        const seq = ++amendAutofillSeq;
        void service.commitDetail(id, headCommit).then((detail) => {
          const currentOverview = overview();
          const currentHead =
            currentOverview?.head.kind === "branch" ? currentOverview.head.commit : null;
          if (
            disposed ||
            seq !== amendAutofillSeq ||
            !detail.ok ||
            !canEditDraft() ||
            settledRepo() !== id ||
            epoch !== epochOf(id) ||
            commitMode() !== "amend" ||
            currentHead !== headCommit ||
            draft().trim()
          ) {
            return;
          }
          const fullMessage = detail.value.commit.message;
          if (fullMessage.trim()) {
            autoFilledAmendMessage = fullMessage;
            submission.setMessage(fullMessage);
          }
        });
      }
    }
  }

  function setRepos(list: RepositoryEntry[]) {
    const pinnedIds = new Set(list.filter((entry) => entry.pinned).map((entry) => entry.id));
    const prevOrder = untracked(pinOrder);
    const kept = prevOrder.filter((id) => pinnedIds.has(id));
    for (const entry of list) {
      if (entry.pinned && !kept.includes(entry.id)) kept.push(entry.id);
    }
    const orderChanged =
      kept.length !== prevOrder.length || kept.some((id, i) => prevOrder[i] !== id);
    const prevRepos = untracked(repos);
    const reposChanged =
      list.length !== prevRepos.length ||
      list.some(
        (entry, i) =>
          entry.id !== prevRepos[i]?.id ||
          entry.path !== prevRepos[i]?.path ||
          entry.pinned !== prevRepos[i]?.pinned,
      );
    if (!orderChanged && !reposChanged) return;
    batch(() => {
      if (orderChanged) pinOrder.set(kept);
      if (reposChanged) repos.set(list);
    });
  }

  async function refreshRepositories(): Promise<RepositoryEntry[] | undefined> {
    const ticket = ++listRequest;
    const listed = await service.repositories();
    if (disposed || ticket !== listRequest) return undefined;
    if (!listed.ok) {
      setNotice(listed.error, { label: "重试", run: () => void refreshRepositories() });
      status.set(errorMessage(listed.error));
      return undefined;
    }
    setRepos(listed.value);
    return listed.value;
  }

  function syncSelectionAfterRefresh(
    id: string,
    cleared: boolean,
    options: { nextChosen: string[]; persist: boolean },
  ) {
    if (cleared) {
      selections.set(id, []);
      drafts.set(id, "");
      return;
    }
    if (options.persist) {
      submission.setSelection(options.nextChosen);
      void submission.flush();
    }
    selections.set(id, options.nextChosen);
  }

  async function fetchWorkspaceState(
    id: string, ticket: number, epoch: number, isRefresh: boolean, reveal?: Promise<void>,
  ) {
    const restoring = !selections.has(id);
    let historyPreview: Promise<void> | undefined;
    if (!isRefresh) {
      stashState.prefetchList(id, epoch);
      historyPreview = logState.prefetchHead(id, epoch, id !== settledRepo());
    }
    const [ovResult, saved] = await Promise.all([
      service.overview(id), restoring ? submission.restore(id) : undefined,
    ]);
    if (disposed || ticket !== version || epoch !== epochOf(id)) return;
    if (!ovResult.ok) {
      stashState.clearListPrefetch();
      logState.clearHeadPrefetch();
      clearSkeletonTimer();
      watchController.stopImmediate();
      batch(() => {
        diffPrefetch.clear();
        overview.set(undefined);
        selected.set("");
        if (!isRefresh) {
          draft.set(drafts.get(id) ?? "");
          chosen.set(selections.get(id) ?? []);
        }
        workspaceError.set(ovResult.error);
        status.set(errorMessage(ovResult.error));
        settledRepo.set(id);
        loading.set(false);
        skeleton.set(false);
        refreshing.set(false);
      });
      return;
    }
    if (saved && !saved.ok) {
      stashState.clearListPrefetch();
      logState.clearHeadPrefetch();
      clearSkeletonTimer();
      watchController.stopImmediate();
      batch(() => {
        diffPrefetch.clear();
        overview.set(undefined);
        selected.set("");
        if (!isRefresh) {
          draft.set(drafts.get(id) ?? "");
          chosen.set(selections.get(id) ?? []);
        }
        workspaceError.set(saved.error);
        status.set(errorMessage(saved.error));
        settledRepo.set(id);
        loading.set(false);
        skeleton.set(false);
        refreshing.set(false);
      });
      return;
    }
    const firstFile = !isRefresh && tab() === "changes" ? ovResult.value.files[0] : undefined;
    diffPrefetch.clear();
    const preview = firstFile
      ? diffPrefetch.startPrefetchFirstDiff(id, firstFile.path, ticket, epoch)
      : history() ? historyPreview : undefined;
    if (reveal && preview) {
      await Promise.race([preview, reveal]);
      // 预读期间用户可能已改选其他仓库。
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
    }
    const previous = restoring ? saved?.value?.selectedPaths : (isRefresh ? chosen() : selections.get(id));
    const previousSet = previous
      ? (isRefresh && !restoring ? chosenSet() : new Set(previous))
      : undefined;
    const paths = ovResult.value.files.filter(({ path, state, eligibility }) =>
      eligibility.allowed && (previousSet ? previousSet.has(path) :
        state.kind === "changed" && state.index !== "unchanged" && state.worktree === "unchanged"),
    ).map((file) => file.path);
    clearSkeletonTimer();
    markSynced();
    const mustResetCommitMode = !canAmendWorkspace(ovResult.value);
    const nextHeadKey = `${ovResult.value.head.kind}:${ovResult.value.head.branch ?? ""}:${ovResult.value.head.commit ?? ""}`;
    let cleared = false;
    batch(() => {
      if (!isRefresh) {
        // A → B → A 时 B 可能尚未显示，仓库和文件状态都没变，仍需接收新预览。
        if (firstFile && settledRepo() === id) diffRefreshSeq.update((n) => n + 1);
        selected.set("");
        logState.commitPrefetched(id, epoch, nextHeadKey, ovResult.value.head.commit ?? null);
      }
      overview.set(ovResult.value);
      workspaceError.set(undefined);
      if (mustResetCommitMode && commitMode() !== "commit") {
        exitAmendMode("commit");
      }
      if (saved?.value) draft.set(saved.value.message);
      else if (!isRefresh) draft.set(drafts.get(id) ?? "");
      chosen.set(paths);
      cleared = submission.refreshed(id);
      status.set(isRefresh ? "已刷新" : "就绪");
      settledRepo.set(id);
      loading.set(false);
      skeleton.set(false);
      refreshing.set(false);
      if (isRefresh) {
        diffRefreshSeq.update((n) => n + 1);
        refsRefreshSeq.update((n) => n + 1);
      }
    });
    syncSelectionAfterRefresh(id, cleared, { nextChosen: paths, persist: false });
  }

  async function load(id: string, options?: RepositoryLoadOptions) {
    if (!id || activeOperation()?.blocksRepoSwitch) return;
    review.clear();
    exitAmendMode("commit");
    submission.cancel();
    void submission.flush();
    clearSkeletonTimer();
    clearPendingRefresh();
    stashState.clearListPrefetch();
    logState.clearHeadPrefetch();
    watchController.stopImmediate();
    navigation++;
    const ticket = ++version;
    const epoch = epochOf(id);
    const prevSettled = settledRepo();
    if (
      !loading() &&
      prevSettled &&
      prevSettled === repo() &&
      !!overview() &&
      !workspaceError() &&
      selections.has(prevSettled)
    ) {
      selections.set(prevSettled, chosen());
      drafts.set(prevSettled, draft());
    }
    const hasContent = !workspaceError() && !!overview();
    batch(() => {
      watchDegraded.set(undefined);
      repo.set(id);
      commitMode.set("commit");
      loading.set(true);
      refreshing.set(false);
      reset();
      dismissNotice();
      if (hasContent) {
        skeleton.set(false);
      } else {
        diffPrefetch.clear();
        selected.set("");
        draft.set(drafts.get(id) ?? "");
        chosen.set(selections.get(id) ?? []);
        overview.set(undefined);
        workspaceError.set(undefined);
        skeleton.set(true);
      }
    });

    if (hasContent) {
      skeletonTimer = setTimeout(() => {
        if (disposed || ticket !== version || !loading()) return;
        batch(() => {
          diffPrefetch.clear();
          selected.set("");
          draft.set(drafts.get(id) ?? "");
          chosen.set(selections.get(id) ?? []);
          overview.set(undefined);
          skeleton.set(true);
        });
      }, 480);
    }

    let shouldRefreshRepos = false;
    if (!options?.skipActivate) {
      const activated = await service.activateRepository(id);
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
      if (!activated.ok) {
        clearSkeletonTimer();
        batch(() => {
          diffPrefetch.clear();
          selected.set("");
          draft.set(drafts.get(id) ?? "");
          chosen.set(selections.get(id) ?? []);
          overview.set(undefined);
          workspaceError.set(activated.error);
          status.set(errorMessage(activated.error));
          settledRepo.set(id);
          loading.set(false);
          skeleton.set(false);
        });
        return;
      }
      const list = repos();
      const target = list.find((entry) => entry.id === id);
      const firstInGroup = target ? list.find((entry) => entry.pinned === target.pinned) : undefined;
      shouldRefreshRepos = !options?.skipRefreshRepos && (!target || firstInGroup?.id !== id);
    }
    // 激活成功后先启动文件监听再读初始概览，覆盖首次读取期间的外部修改。
    watchController.ensureWatching(id, true);
    await fetchWorkspaceState(id, ticket, epoch, false, options?.reveal);
    if (!disposed && ticket === version && epoch === epochOf(id) && shouldRefreshRepos) {
      void refreshRepositories();
    }
  }

  async function refresh() {
    const id = repo();
    if (!id || busy() || loading()) return;
    review.invalidate();
    const ticket = ++version;
    const epoch = epochOf(id);
    clearPendingRefresh();
    submission.cancel();
    refreshing.set(true);
    dismissNotice();
    if (!overview()) {
      const activated = await service.activateRepository(id);
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
      if (!activated.ok) {
        workspaceError.set(activated.error);
        status.set(errorMessage(activated.error));
        refreshing.set(false);
        return;
      }
      watchController.ensureWatching(id, true);
    } else if (!watchController.isActiveFor(id)) {
      watchController.ensureWatching(id, false);
    }
    await fetchWorkspaceState(id, ticket, epoch, true);
  }

  const silentRefresh = createSilentRefresh({
    service,
    invalidateReviews: review.invalidate,
    isDisposed: () => disposed,
    busy,
    repo,
    version: () => version,
    navigation: () => navigation,
    epochOf,
    loading,
    refreshing,
    overview,
    workspaceError,
    activeOverviewFile,
    windowMode,
    confirmOpen: () => !!confirm(),
    popupOpen: () => !!popup(),
    stashOpen,
    discardOpen: () => !!discardTarget(),
    previewing: () => !!submission.preview(),
    preparing: () => submission.preparing(),
    selections,
    restoreDraft: (id) => submission.restore(id),
    refreshed: (id) => submission.refreshed(id),
    chosen,
    chosenSet,
    setChosen: (paths) => chosen.set(paths),
    draft,
    setDraft: (text) => draft.set(text),
    commitMode,
    setCommitModeCommit: () => {
      exitAmendMode("commit");
    },
    clearPrefetchedDiff: () => {
      diffPrefetch.clear();
    },
    setOverview: (next) => overview.set(next),
    clearWorkspaceError: () => workspaceError.set(undefined),
    setStatus: (text) => status.set(text),
    setSettledRepo: (id) => settledRepo.set(id),
    selected,
    setSelected: (path) => selected.set(path),
    diffRefreshSeq,
    refsRefreshSeq,
    syncSelectionAfterRefresh,
  });
  const {
    watchController,
    watchDegraded,
    markSynced,
    clearPendingRefresh,
    refreshOnFocus,
    setWindowMode,
    onSystemWake,
  } = silentRefresh;

  const repositoryOps = createRepositoryOps({
    service,
    isDisposed: () => disposed,
    busy,
    activeOperation,
    repo,
    settledRepo,
    repos,
    overview,
    workspaceError,
    initError,
    gitError,
    gitVersion,
    loading,
    skeleton,
    refreshing,
    popup,
    confirm,
    selected,
    chosen,
    draft,
    status,
    selections,
    drafts,
    bumpEpoch,
    beginOperation,
    endOperation,
    setNotice,
    dismissNotice,
    setOperationReport,
    setRepos,
    displayName,
    refreshRepositories,
    load,
    clearSkeletonTimer,
    clearPendingRefresh,
    clearPrefetchedDiff: () => {
      diffPrefetch.clear();
    },
    watchController,
    submission,
    counters: {
      nextNavigation: () => ++navigation,
      currentNavigation: () => navigation,
      bumpNavigation: () => {
        navigation++;
      },
      bumpVersion: () => {
        version++;
      },
    },
  });
  const {
    bootstrap,
    switchRepo,
    openFolder,
    pickAndOpenFolder,
    relocateRepository,
    pickAndRelocate,
    togglePin,
    requestRemoveRepository,
    removeRepository,
  } = repositoryOps;

  queueMicrotask(() => {
    if (!disposed) void bootstrap();
  });

  function discardBlockReason(file?: FileStatus): string | null {
    if (!capabilities.discard) return "暂不支持撤销改动";
    if (!file) return null;
    if (overview()?.operation) return "仓库正在进行 Git 操作，暂不允许单文件撤销";
    if (file.kind === "submodule") return "暂不支持撤销子模块改动";
    if (file.kind === "directory") return "暂不支持撤销未跟踪目录";
    if (file.state.kind === "unmerged") return "该文件存在未解决冲突，暂不允许单文件撤销";
    return null;
  }

  function requestDiscard(path: string) {
    if (!capabilities.discard || !path || busy() || loading() || refreshing() || history()) return;
    const target = overviewFiles().find((f) => f.path === path);
    if (!target || discardBlockReason(target)) return;
    popup.set("");
    batch(() => {
      selected.set(path);
      discardTarget.set(path);
    });
  }

  function cancelDiscard() {
    discardTarget.set("");
  }

  function canDiscardHunk(file: FileStatus | undefined) {
    return !!service.discardHunk && canEditDraft() && !busy() && !refreshing() &&
      tab() === "changes" && !overview()?.operation && overview()?.head.kind === "branch" &&
      !!file && file.kind === "regular" && !file.originalPath && file.state.kind === "changed" &&
      file.state.index === "unchanged" && file.state.worktree === "modified";
  }

  function requestDiscardHunk(path: string, expected: string, index: number, large: boolean) {
    const file = activeOverviewFile();
    const head = overview()?.head;
    if (!canDiscardHunk(file) || file?.path !== path || !head?.branch || !head.commit ||
        !Number.isSafeInteger(index) || index < 0 || !expected) return;
    confirm.set({
      kind: "discardHunk", id: settledRepo(), path, branch: head.branch, head: head.commit, expected, index, large,
      title: "撤销代码块", message: "撤销这处更改？",
      detail: path + " · 只撤销第 " + (index + 1) + " 处更改，不影响其他代码块或暂存区。此操作无法直接恢复。",
      confirmLabel: "撤销此处",
    });
  }

  async function discardHunk(target: Extract<ConfirmDialog, { kind: "discardHunk" }>) {
    const head = overview()?.head;
    if (!service.discardHunk || !canDiscardHunk(activeOverviewFile()) || activeOverviewFile()?.path !== target.path ||
        repo() !== target.id || head?.branch !== target.branch || head.commit !== target.head) return;
    const result = await runWrite("discard", "正在撤销代码块…", (id) =>
      service.discardHunk!(id, target.path, target.branch, target.head, target.expected, target.index, target.large), target.path);
    if (!result) return;
    if (!result.ok) {
      setNotice(result.error);
      status.set(errorMessage(result.error));
      if (result.error.kind === "versionChanged") void refresh();
      return;
    }
    if (result.value.overview) {
      applyWorkspaceOverview(target.id, result.value.overview, { focusPath: target.path });
      setOperationReport(target.id, { tone: "success", title: "已撤销此处更改" });
      status.set("已撤销此处更改");
    } else {
      if (result.value.refreshError) setNotice(result.value.refreshError, { label: "重新读取", run: () => void refresh() });
      setOperationReport(target.id, { tone: "warn", title: "已撤销此处更改，状态刷新失败", refresh: true });
      status.set("已撤销此处更改，请刷新工作区");
    }
  }

  async function discardFile(path: string) {
    if (!capabilities.discard || !path || busy() || loading() || refreshing() || history()) return;
    const id = repo();
    if (!id || !overview()) return;
    const op = beginOperation("discard", "正在撤销改动 · " + path, { repoId: id, detail: path });
    if (!op) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    discardTarget.set("");
    popup.set("");
    submission.cancel();
    dismissNotice();
    setOperationReport(id);
    status.set("正在撤销改动 · " + path);
    let result: Awaited<ReturnType<GitService["discardFile"]>>;
    try {
      result = await service.discardFile(id, path);
    } finally {
      if (!disposed) endOperation(op);
    }
    if (!isCurrentRequest(id, epoch, ticket)) return;
    if (!result.ok) {
      setNotice(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    const { overview: nextOverview, refreshError } = result.value;
    if (nextOverview) {
      recordVisualChange(id, "discard", [{ type: "file", path }], op.id);
      applyWorkspaceOverview(id, nextOverview, { clearSelectedPath: path });
      setOperationReport(id, { tone: "success", title: "已撤销改动 · " + path });
      status.set("已撤销改动 · " + path);
      return;
    }
    if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
    setOperationReport(id, {
      tone: "warn",
      title: "已撤销改动 · " + path + "（状态刷新失败，请手动刷新）",
      refresh: true,
    });
    status.set("已撤销改动 · " + path + "（状态刷新失败，请手动刷新）");
  }

  function applyWorkspaceOverview(
    id: string,
    nextOverview: WorkspaceOverview,
    options?: { focusPath?: string; clearSelectedPath?: string; refreshDiff?: boolean; refreshRefs?: boolean },
  ) {
    const focusPath = options?.focusPath;
    const prevOverview = overview();
    const prevHeadKey = prevOverview
      ? `${prevOverview.head.kind}:${prevOverview.head.branch ?? ""}:${prevOverview.head.commit ?? ""}`
      : "";
    const nextHeadKey = `${nextOverview.head.kind}:${nextOverview.head.branch ?? ""}:${nextOverview.head.commit ?? ""}`;
    const branchesChanged =
      !prevOverview || !branchesEqual(prevOverview.branches, nextOverview.branches);
    const shouldRefreshRefs =
      prevHeadKey !== "" &&
      nextHeadKey === prevHeadKey &&
      (branchesChanged || !!options?.refreshRefs);
    const prevFiles = prevOverview?.files;
    const preservedFiles =
      options?.refreshDiff === false && prevFiles && filesEqual(prevFiles, nextOverview.files)
        ? prevFiles
        : nextOverview.files;
    const resolvedOverview =
      preservedFiles === nextOverview.files
        ? nextOverview
        : { ...nextOverview, files: preservedFiles };
    const shouldRefreshDiff = (options?.refreshDiff ?? true) && resolvedOverview.files.length > 0;
    const allowed = new Set(
      resolvedOverview.files.filter((f) => f.eligibility.allowed).map((f) => f.path),
    );
    const prevChosen = chosen();
    const nextChosen = prevChosen.filter((p) => allowed.has(p));
    const chosenChanged = nextChosen.length !== prevChosen.length;
    const mustResetCommitMode = !canAmendWorkspace(resolvedOverview);
    markSynced();
    let cleared = false;
    batch(() => {
      diffPrefetch.clear();
      overview.set(resolvedOverview);
      if (mustResetCommitMode && commitMode() !== "commit") {
        exitAmendMode("commit");
      }
      if (focusPath && resolvedOverview.files.some((f) => f.path === focusPath)) {
        selected.set(focusPath);
      } else if (options?.clearSelectedPath && selected() === options.clearSelectedPath) {
        selected.set("");
      } else if (selected() && !resolvedOverview.files.some((f) => f.path === selected())) {
        selected.set("");
      }
      cleared = submission.refreshed(id);
      if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
      if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
    });
    syncSelectionAfterRefresh(id, cleared, { nextChosen, persist: chosenChanged });
  }

  function applyRemoteOverview(
    id: string,
    nextOverview: WorkspaceOverview,
    options?: { refreshDiff?: boolean; refreshRefs?: boolean },
  ) {
    applyWorkspaceOverview(id, nextOverview, {
      refreshDiff: options?.refreshDiff ?? false,
      refreshRefs: options?.refreshRefs ?? true,
    });
  }

  const branchOps = createBranchOps({
    capabilities,
    service,
    busy,
    loading,
    refreshing,
    overview,
    clearPopup: () => popup.set(""),
    setConfirm: (value) => confirm.set(value),
    clearDiscardTarget: () => discardTarget.set(""),
    cancelSubmission: () => submission.cancel(),
    dismissNotice,
    setNotice,
    setStatus: (text) => status.set(text),
    setOperationReport,
    applyWorkspaceOverview,
    onVisualChange: (repoId, kind, targets) => recordVisualChange(repoId, kind, targets),
    refresh,
    runRepoOperation,
  });
  const {
    switchBranch,
    createBranch,
    mergeBranch,
    updateAndMergeBranch,
    requestMergeBranch,
    requestUpdateAndMergeBranch,
    requestAbortMerge,
    abortMerge,
    requestDeleteBranch,
    deleteBranch,
  } = branchOps;

  const remoteOps = createRemoteOps({
    capabilities,
    service,
    busy,
    loading,
    refreshing,
    repo,
    overview,
    clearPopup: () => popup.set(""),
    setConfirm: (value) => confirm.set(value),
    cancelSubmission: () => submission.cancel(),
    dismissNotice,
    setNotice,
    setStatus: (text) => status.set(text),
    setOperationReport,
    refresh,
    applyRemoteOverview,
    onVisualChange: (repoId, kind, targets) => recordVisualChange(repoId, kind, targets),
    runRepoOperation,
    submission,
  });
  const { requestPush, syncRemote, fetchRemote, retryPushAfterCommit } = remoteOps;

  async function confirmCommit() {
    const target = submission.preview();
    if (!target || target.id !== repo() || busy() || refreshing() || loading()) return;
    const prevOverviewFiles = overview()?.files ?? [];
    const opKind: OperationKind = target.mode === "amend" ? "amend" : "commit";
    const opLabel = target.mode === "amend" ? "正在追加提交…" : "正在提交…";
    const op = beginOperation(opKind, opLabel, { repoId: target.id });
    if (!op) return;
    const ticket = ++navigation;
    const epoch = epochOf(target.id);
    setOperationReport(target.id);
    status.set(target.mode === "amend" ? "正在追加提交" : "正在提交");
    let result: Awaited<ReturnType<typeof submission.execute>>;
    try {
      result = await submission.execute();
    } finally {
      if (!disposed) endOperation(op);
    }
    const current = isCurrentRequest(target.id, epoch, ticket);
    if (!result.ok) {
      if (!current) return;
      status.set(submission.report()!.title);
      if (result.error.kind === "versionChanged") await refresh();
      return;
    }
    const receipt = result.value;
    if (!current) {
      // 过期结果只回写目标仓库的持久化映射，不覆盖当前工作树视图与草稿。
      if (receipt.verification === "matched") {
        selections.set(target.id, []);
        drafts.set(target.id, "");
        void service.clearDraft(target.id).then((cleared) => {
          if (!disposed && !cleared.ok) setNotice(cleared.error);
        });
      } else if (receipt.overview) {
        const allowed = new Set(
          receipt.overview.files.filter((f) => f.eligibility.allowed).map((f) => f.path),
        );
        selections.set(target.id, (selections.get(target.id) ?? []).filter((path) => allowed.has(path)));
      }
      return;
    }
    status.set(submission.report()!.title);
    if (receipt.overview) {
      markSynced();
      const nextPaths = new Set(receipt.overview.files.map((f) => f.path));
      const commitTargets: VisualTarget[] = [];
      if (receipt.commitId) {
        commitTargets.push({ type: "commit", sha: receipt.commitId });
      }
      if (receipt.overview.head.branch) {
        commitTargets.push({ type: "ref", name: receipt.overview.head.branch });
      }
      commitTargets.push({ type: "ref", name: "HEAD" });
      for (const file of prevOverviewFiles) {
        if (!nextPaths.has(file.path)) {
          commitTargets.push({ type: "file", path: file.path });
        }
      }
      batch(() => {
        if (receipt.verification === "matched" && commitTargets.length > 0) {
          recordVisualChange(target.id, opKind, commitTargets, op.id);
        }
        overview.set(receipt.overview!);
        if (selected() && !receipt.overview!.files.some((f) => f.path === selected())) {
          selected.set("");
        }
        if (receipt.overview!.files.length > 0) {
          diffRefreshSeq.update((n) => n + 1);
        }
        if (receipt.verification === "matched") submission.clearSubmitted(target.id);
        else {
          const allowed = new Set(
            receipt.overview!.files.filter((f) => f.eligibility.allowed).map((f) => f.path),
          );
          chosen.set(chosen().filter((path) => allowed.has(path)));
        }
        selections.set(target.id, chosen());
        drafts.set(target.id, draft());
      });
    }
    if (target.mode === "amend" && receipt.verification === "matched") {
      commitMode.set("commit");
      clearAmendAutofill();
    }
    if (
      target.mode === "push" &&
      receipt.verification === "matched" &&
      capabilities.remoteSync &&
      repo() === target.id &&
      epoch === epochOf(target.id) &&
      ticket === navigation
    ) {
      if (!receipt.overview) {
        submission.clearSubmitted(target.id);
        selections.set(target.id, chosen());
        drafts.set(target.id, draft());
      }
      const pushOp = beginOperation("push", `已提交 ${receipt.commitId.slice(0, 7)}，正在推送…`, {
        repoId: target.id,
      });
      if (!pushOp) return;
      status.set(`已提交 ${receipt.commitId.slice(0, 7)}，正在推送…`);
      let pushed: Awaited<ReturnType<GitService["push"]>>;
      try {
        pushed = await service.push(target.id);
      } finally {
        if (!disposed) endOperation(pushOp);
      }
      if (disposed) return;
      if (repo() !== target.id || epoch !== epochOf(target.id) || ticket !== navigation) return;
      if (!pushed.ok) {
        submission.reportPushFailure(
          target.id,
          receipt.commitId,
          pushed.error,
          receipt.refreshError,
          !receipt.overview,
        );
        status.set(`本地提交已创建 (${receipt.commitId.slice(0, 7)})，但推送失败 · ${pushed.error.reason}`);
        return;
      }
      if (pushed.value.overview) {
        if (!pushed.value.refreshError) {
          const pushTargets: VisualTarget[] = [{ type: "ref", name: pushed.value.remoteBranch }];
          if (pushed.value.overview.head.branch) {
            pushTargets.push({ type: "ref", name: pushed.value.overview.head.branch });
          }
          if (receipt.commitId) pushTargets.push({ type: "commit", sha: receipt.commitId });
          recordVisualChange(target.id, "push", pushTargets, pushOp.id);
        }
        applyRemoteOverview(target.id, pushed.value.overview);
      }
      submission.reportPushSuccess(
        target.id,
        receipt.commitId,
        pushed.value.remoteBranch,
        pushed.value.published,
        pushed.value.refreshError,
      );
      status.set(
        pushed.value.published
          ? `已提交 ${receipt.commitId.slice(0, 7)} 并发布分支至 ${pushed.value.remoteBranch}`
          : `已提交 ${receipt.commitId.slice(0, 7)} 并推送至 ${pushed.value.remoteBranch}`,
      );
    }
  }

  function submit(mode = commitMode()) {
    if (refreshing() || busy() || history() || loading() || confirm() || popup()) return;
    if (!capabilities.commit || !overview() || workspaceError()) return;
    if (mode === "push" && !capabilities.remoteSync) return;
    if (mode === "amend" && !canAmendWorkspace(overview())) return;
    void submission.prepare(mode).then(error => {
      if (error?.kind === "versionChanged") void refresh();
    });
  }

  function confirmDialogAction() {
    const current = confirm();
    if (!current) return;
    confirm.set(undefined);
    if (current.kind === "deleteBranch") void deleteBranch(current.branch, current.force);
    else if (current.kind === "mergeBranch") {
      void (current.updateFirst
        ? updateAndMergeBranch(current.branch)
        : mergeBranch(current.branch));
    } else if (current.kind === "push") void syncRemote("push");
    else if (current.kind === "abortMerge") void abortMerge();
    else if (current.kind === "revert") void revertCommit(current);
    else if (current.kind === "discardHunk") void discardHunk(current);
    else void removeRepository(current.id);
  }

  async function copy(value: string, description = value) {
    try {
      const result = await Clipboard.writeText(value);
      status.set(result === "failed" ? "复制失败" : "已复制 · " + description);
      return result !== "failed";
    } catch {
      status.set("剪贴板不可用");
      return false;
    }
  }

  const commitBusy = computed(() => !!activeOperation()?.blocksCommit || submission.executing());
  const canAmend = computed(() => canAmendWorkspace(overview()));
  const canSubmit = computed(() => {
    if (commitBusy()) return false;
    if (
      !capabilities.commit ||
      !draft().trim() ||
      submission.blocked() ||
      submission.preparing() ||
      refreshing()
    ) {
      return false;
    }
    const mode = commitMode();
    if (mode === "amend" && !canAmend()) return false;
    if (mode === "push" && !capabilities.remoteSync) return false;
    return canPrepareCommit({
      canEdit: true,
      amend: mode === "amend",
      blocked: !!submission.blocked(),
      preparing: !!submission.preparing(),
      hasPreview: false,
      chosenCount: chosen().length,
      message: draft(),
    });
  });
  const submitBlockReason = computed(() => {
    if (canSubmit()) return "";
    const active = activeOperation();
    if (submission.executing()) return "正在提交，请稍候…";
    if (active?.blocksCommit) return active.label.replace(/…$/, "") + "，暂不可提交";
    const report = submission.report();
    if (submission.blocked()) {
      if (report?.review) return "请先核对上方提交结果后再继续";
      if (report?.refresh) return "请先重新读取工作区状态后再继续";
      return "请先处理上方提交提示后再继续";
    }
    if (!capabilities.commit) return "当前仓库暂不支持提交";
    if (submission.preparing()) return "正在生成提交预览…";
    if (refreshing()) return "正在刷新工作区，请稍候…";
    const mode = commitMode();
    if (mode === "amend") {
      if (overview()?.head.kind !== "branch") return "当前 HEAD 状态不支持追加提交";
      if (overview()?.operation) return "当前仓库有进行中的操作，暂不支持追加提交";
    }
    if (mode === "push" && !capabilities.remoteSync) return "当前仓库暂不支持推送";
    if (chosen().length === 0 && mode !== "amend") {
      const draftMissing = !draft().trim();
      if (committableCount() === 0) return "没有可提交的文件";
      return draftMissing ? "请先勾选要提交的文件并填写提交说明" : "请先勾选要提交的文件";
    }
    if (!draft().trim()) return "请填写提交说明";
    return "";
  });
  const submitLabel = computed(() => {
    const active = activeOperation();
    if (active?.kind === "commit" || submission.executing()) return "正在提交…";
    if (active?.kind === "amend") return "正在追加提交…";
    if (active?.kind === "push") return "正在推送…";
    if (submission.preparing()) return "正在预览 (" + chosen().length + ")";
    const base = { commit: "预览提交", push: "预览提交并推送", amend: "预览追加提交" }[commitMode()];
    return base + " (" + chosen().length + ")";
  });
  const commitGate = { canAmend, commitBusy, canSubmit, submitBlockReason, submitLabel };

  const writeCoordinator: WriteCoordinator = { activeOperation, runWrite };
  const worktreeState = createWorktrees({
    service,
    repo: settledRepo,
    epoch: () => epochOf(settledRepo()),
    visible: worktreesTab,
    coordinator: writeCoordinator,
    onOpenPath: async (path) => {
      await openFolder(path);
      setTab("changes");
    },
    onRemoved: async (result) => {
      for (const removedId of result.removedRepositoryIds) {
        selections.delete(removedId);
        drafts.delete(removedId);
        submission.forget(removedId);
        setOperationReport(removedId);
        visualFeedback.clear(removedId);
        bumpEpoch(removedId);
      }
      await refreshRepositories();
      refsRefreshSeq.update((n) => n + 1);
    },
    onVisualChange: (repoId, kind, targets) => recordVisualChange(repoId, kind, targets),
    onStatus: (text) => status.set(text),
  });

  const stashState = createStash({
    service,
    open: stashOpen,
    repo: settledRepo,
    epoch: () => epochOf(settledRepo()),
    refsRefreshSeq,
    coordinator: writeCoordinator,
    onOverviewUpdated: (id, nextOverview) => {
      if (repo() !== id || settledRepo() !== id) return;
      applyWorkspaceOverview(id, nextOverview, { refreshDiff: true });
    },
    onRefreshError: (id, error) => {
      if (repo() !== id) return;
      setNotice(error, { label: "重新读取", run: () => void refresh() });
    },
    onVisualChange: (repoId, kind, targets) => recordVisualChange(repoId, kind, targets),
    onStatus: (text) => status.set(text),
  });

  const logState = createHistory(
    service,
    settledRepo,
    overview,
    historyListVisible,
    refsRefreshSeq,
    () => epochOf(settledRepo()),
    history,
  );

  const cloneOpen = signal(false);
  function requestClone() {
    if (!service.cloneRepository || busy() || initError()) return;
    popup.set("");
    cloneOpen.set(true);
  }
  async function cloneRepository(remote: string, destination: string): Promise<string | null> {
    if (!service.cloneRepository || busy() || initError()) return "当前无法克隆";
    const op = beginOperation("clone", "正在克隆仓库…", { detail: destination });
    if (!op) return "其他操作正在进行";
    status.set("正在克隆仓库…");
    let result;
    try { result = await service.cloneRepository(remote, destination); }
    finally { endOperation(op); }
    if (disposed) return null;
    if (!result.ok) {
      status.set(errorMessage(result.error));
      return [result.error.reason, result.error.nextStep].filter(Boolean).join("。");
    }
    cloneOpen.set(false);
    status.set("克隆完成，正在打开仓库…");
    await openFolder(destination);
    return null;
  }

  function canRevertCommit() {
    const current = logState.current();
    return !!service.revertCommit && canEditDraft() && !busy() && !refreshing() &&
      history() && overview()?.head.kind === "branch" && !!overview()?.isClean &&
      !overview()?.operation && current?.parents.length === 1;
  }
  function requestRevertCommit() {
    const current = logState.current();
    const head = overview()?.head;
    if (!canRevertCommit() || !current || !head?.branch || !head.commit) return;
    popup.set("");
    confirm.set({ kind: "revert", id: settledRepo(), branch: head.branch, head: head.commit,
      commit: current.fullSha, title: "回退提交", message: "回退此提交？",
      detail: `${current.fullSha.slice(0, 7)} · ${current.subject}\n将在 ${head.branch} 上创建一个新的反向提交，不重写历史。若发生冲突，保留现场供处理。`, confirmLabel: "创建回退提交" });
  }
  async function revertCommit(target: Extract<ConfirmDialog, { kind: "revert" }>) {
    const head = overview()?.head;
    if (!service.revertCommit || !canRevertCommit() || settledRepo() !== target.id ||
        head?.branch !== target.branch || head.commit !== target.head || logState.current()?.fullSha !== target.commit) return;
    const result = await runWrite("revert", "正在回退提交…", id =>
      service.revertCommit!(id, target.branch, target.head, target.commit), target.commit.slice(0, 7));
    if (!result) return;
    // 不论成功或失败都重新读取，以呈现 Git 保留的冲突现场。
    await refresh();
    if (disposed || settledRepo() !== target.id) return;
    if (!result.ok) {
      setNotice(result.error);
      status.set(errorMessage(result.error));
      if (overview()?.operation === "revert") setTab("changes");
    } else {
      setOperationReport(target.id, { tone: "success", title: "已创建回退提交" });
      status.set("已创建回退提交");
    }
  }

  async function openExternal(kind: "editor" | "terminal", targetRoot?: string, relative?: string, line?: number) {
    const id = settledRepo();
    if (!service.launchExternalTool || !id || !canEditDraft() || busy()) return;
    const config = pref();
    const program = (kind === "editor" ? config.editorExecutable : config.terminalExecutable)?.trim() ?? "";
    if (kind === "editor" && !program) {
      popup.set("externalTools");
      return;
    }
    const result = await service.launchExternalTool(id, targetRoot ?? null, relative ?? null, program,
      kind === "editor" ? config.editorKind ?? "generic" : "terminal", line ?? null);
    if (disposed || settledRepo() !== id) return;
    if (!result.ok) {
      setNotice(result.error);
      status.set(errorMessage(result.error));
    } else status.set(kind === "editor" ? "已启动编辑器" : "已启动终端");
  }

  async function pickDirectory(): Promise<string | null> {
    const picked = await service.pickFolder();
    if (!picked.ok) {
      setNotice(picked.error);
      status.set(errorMessage(picked.error));
      return null;
    }
    return picked.value;
  }

  function selectConflict(step: 1 | -1) {
    const conflicts = conflictFiles();
    if (!conflicts.length) return;
    const currentIdx = activeConflictIndex();
    const nextIdx =
      currentIdx < 0
        ? step === 1
          ? 0
          : conflicts.length - 1
        : (currentIdx + step + conflicts.length) % conflicts.length;
    setTab("changes");
    selected.set(conflicts[nextIdx]!.path);
  }

  return {
    capabilities,
    minLeft,
    maxLeft,
    maxLog,
    dragged,
    measured,
    repo,
    settledRepo,
    headerMotion: { opacity: headerMotion.opacity },
    repos,
    currentRepo,
    settledRepoEntry,
    pinnedRepos,
    displayName,
    overview,
    overviewFiles,
    review,
    reviewedCount,
    hasBlockingModal: () =>
      shortcutsOpen() || cloneOpen() || !!confirm() || !!submission.preview() || popup() === "externalTools",
    // 快捷键不能穿透弹窗，也不能在切换工作树或复核期间跳到别的文件。
    canUseReviewShortcuts: () =>
      tab() === "changes" && canEditDraft() && !busy() && !refreshing() && !review.pending() &&
      !shortcutsOpen() && !popup() && !stashOpen() && !cloneOpen() && !confirm() &&
      !discardTarget() && !submission.preview(),
    nextReviewPath: (paths: readonly string[], current: string) => nextReviewPath(paths, current, review.status),
    committableCount,
    conflictFiles,
    activeConflictIndex,
    selectConflict,
    searchRequestSeq,
    diffSearchRequestSeq,
    stashFocusRequestSeq,
    activeSearchTarget,
    shortcutsOpen,
    activeOverviewFile,
    createPatchReader: () =>
      createPatchReader(service, settledRepo, activeOverviewFile, diffPrefetch, diffRefreshSeq, () => tab() === "changes"),
    tab,
    setTab,
    overviewTab,
    history,
    worktreesTab,
    stashTab,
    setHistory,
    openStashView,
    sidebarCollapsed,
    toggleSidebar,
    needsCount,
    logState,
    worktreeState,
    stashState,
    gitVersion,
    gitError,
    initError,
    workspaceError,
    noticeError,
    noticeRetry,
    dismissNotice,
    status,
    activeOperation,
    isBranchBusy: computed(() => isBranchOperation(activeOperation()?.kind)),
    operationReport,
    dismissOperationReport,
    visualChange: visualFeedback.current,
    busy,
    loading,
    skeleton,
    refreshing,
    popup,
    confirm,
    confirmDialogAction,
    discardTarget,
    discardBlockReason,
    canDiscardHunk,
    requestDiscardHunk,
    requestDiscard,
    cancelDiscard,
    discardFile,
    submission,
    commitMode,
    setCommitMode,
    commitGate,
    chosen,
    chosenSet,
    selected,
    draft,
    pref,
    left,
    log,
    codeFontSize,
    codeLineHeight,
    setCodeFontSize,
    adjustCodeFontSize,
    resetCodeFontSize,
    save,
    reset,
    bootstrap,
    switchRepo,
    load,
    refresh,
    refreshOnFocus,
    setWindowMode,
    onSystemWake,
    watchDegraded,
    openFolder,
    pickDirectory,
    cloneAvailable: !!service.cloneRepository,
    cloneOpen,
    requestClone,
    cloneRepository,
    revertAvailable: !!service.revertCommit,
    canRevertCommit,
    requestRevertCommit,
    externalToolsAvailable: !!service.launchExternalTool,
    openExternal,
    pickAndOpenFolder,
    relocateRepository,
    pickAndRelocate,
    togglePin,
    requestRemoveRepository,
    removeRepository,
    switchBranch,
    createBranch,
    mergeBranch,
    updateAndMergeBranch,
    requestMergeBranch,
    requestUpdateAndMergeBranch,
    requestAbortMerge,
    abortMerge,
    requestPush,
    requestDeleteBranch,
    deleteBranch,
    syncRemote,
    fetchRemote,
    retryPushAfterCommit,
    submit,
    confirmCommit,
    copy,
  };
}

export type State = ReturnType<typeof createState>;
