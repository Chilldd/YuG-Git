import { canAmendWorkspace, canPrepareCommit, createCommit } from "./commit";
import { createBranchOps } from "./branchOps";
import { createHistory } from "./history";
import { createPatchReader, type PrefetchedDiff } from "./changes";
import { createPreferences, type UiPreferences } from "./preferences";
import { createRemoteOps } from "./remoteOps";
import { createRepositoryOps, type RepositoryLoadOptions } from "./repositoryOps";
import { createSilentRefresh } from "./silentRefresh";
import { createSessionGuard } from "./session";
import { createStash } from "./stash";
import { createWorktrees } from "./worktrees";
import {
  createOperation,
  isBranchOperation,
  type ActiveOperation,
  type NoticeRetry,
  type OperationKind,
  type OperationReport,
  type RepositoryOperationOptions,
  type WriteCoordinator,
} from "./operations";
import {
  branchesEqual,
  filesEqual,
  overviewEquals,
  type WindowVisibilityMode,
} from "./refresh";
import { batch, signal, computed, cleanup, effect, linkedSignal, untracked, Clipboard } from "nsh";
import type { Comparison, DiffContent } from "../contracts/diff";
import {
  repoName,
  type FileStatus,
  type GitService,
  type WorkspaceOverview,
  type Mode,
  type RepositoryEntry,
  type GitError,
  type ServiceResult,
} from "../contracts/git";
import { errorMessage } from "../contracts/result";

export type WorkspaceTab = "changes" | "history" | "worktrees";
export type { UiPreferences } from "./preferences";

export type ConfirmDialog =
  | { kind: "removeRepo"; id: string; title: string; message: string; detail?: string; confirmLabel?: string }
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
  const repoDirection = signal(1);
  const overview = signal<WorkspaceOverview | undefined>(undefined);
  let prefetchedDiff: { repoId: string; path: string; comparison: Comparison; entry: PrefetchedDiff } | undefined;
  const tab = signal<WorkspaceTab>("changes");
  const history = computed(() => tab() === "history");
  const worktreesTab = computed(() => tab() === "worktrees");
  const gitVersion = signal("");
  const gitError = signal<GitError | undefined>(undefined);
  const initError = signal<GitError | undefined>(undefined);
  const workspaceError = signal<GitError | undefined>(undefined);
  const noticeError = signal<GitError | undefined>(undefined);
  const noticeRetry = signal<NoticeRetry | undefined>(undefined);
  const status = signal("就绪");
  const activeOperation = signal<ActiveOperation | undefined>(undefined);
  const busy = computed(() => activeOperation()?.kind ?? "");
  const operationReports = signal(new Map<string, OperationReport>());
  const operationReport = computed(() => operationReports().get(repo()));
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
  function setOperationReport(id: string, value?: OperationReport) {
    const next = new Map(operationReports());
    if (value) next.set(id, value);
    else next.delete(id);
    operationReports.set(next);
  }
  function dismissOperationReport() {
    setOperationReport(repo());
  }
  function beginOperation(
    kind: OperationKind,
    label: string,
    options?: { detail?: string; repoId?: string },
  ): ActiveOperation | undefined {
    if (activeOperation()) return undefined;
    const op = createOperation(kind, label, options);
    activeOperation.set(op);
    return op;
  }
  function endOperation(op: ActiveOperation | undefined) {
    if (!op) return;
    if (activeOperation()?.id === op.id) activeOperation.set(undefined);
  }
  async function runWrite<T>(
    kind: OperationKind,
    label: string,
    execute: (id: string) => Promise<ServiceResult<T>>,
    detail?: string,
  ): Promise<ServiceResult<T> | undefined> {
    const id = repo();
    if (!id || loading() || refreshing() || settledRepo() !== id || !overview() || workspaceError()) {
      return undefined;
    }
    const op = beginOperation(kind, label, { repoId: id, detail });
    if (!op) return undefined;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    submission.cancel();
    status.set(label);
    let result: ServiceResult<T>;
    try {
      result = await execute(id);
    } finally {
      if (!disposed) endOperation(op);
    }
    if (!isCurrentRequest(id, epoch, ticket)) return undefined;
    return result;
  }
  async function runRepoOperation<T>(options: RepositoryOperationOptions<T>): Promise<boolean> {
    const id = repo();
    if (!id || (options.requireOverview !== false && !overview())) return false;
    const op = beginOperation(options.kind, options.label, { repoId: id, detail: options.detail });
    if (!op) return false;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    options.prepare?.();
    setOperationReport(id);
    status.set(options.label);
    let result: ServiceResult<T>;
    try {
      result = await options.execute(id);
    } finally {
      if (!disposed) endOperation(op);
    }
    if (!isCurrentRequest(id, epoch, ticket)) return false;
    if (!result.ok) {
      options.onError(result.error, id);
      return false;
    }
    options.onSuccess(result.value, id);
    return true;
  }
  const canEditDraft = () =>
    !loading() && !!settledRepo() && repo() === settledRepo() && !!overview() && !workspaceError();
  const submission = createCommit(
    service,
    settledRepo,
    (error) => setNotice(error),
    canEditDraft,
  );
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
  const { pref, dragged, measured, minLeft, maxLeft, left, maxLog, log, save, flushSave } = preferences;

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
    submission.cancel();
    discardTarget.set("");
    tab.set(next);
  }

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

  function startPrefetchFirstDiff(id: string, path: string, ticket: number, epoch: number) {
    const promise = service.fileDiff(id, path, "headToWorktree");
    const record: { repoId: string; path: string; comparison: Comparison; entry: PrefetchedDiff } = {
      repoId: id,
      path,
      comparison: "headToWorktree",
      entry: { ready: false, promise },
    };
    prefetchedDiff = record;
    void promise.then((result) => {
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
      if (prefetchedDiff === record) {
        record.entry = { ready: true, result };
      }
    });
    return promise;
  }

  function takePrefetchedDiff(
    repoId: string,
    path: string,
    comparison: Comparison,
  ): PrefetchedDiff | undefined {
    const cached = prefetchedDiff;
    if (!cached || cached.repoId !== repoId || cached.path !== path || cached.comparison !== comparison) {
      return undefined;
    }
    prefetchedDiff = undefined;
    return cached.entry;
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
        prefetchedDiff = undefined;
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
        prefetchedDiff = undefined;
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
    prefetchedDiff = undefined;
    const preview = firstFile
      ? startPrefetchFirstDiff(id, firstFile.path, ticket, epoch)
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
    const order = pinOrder().length ? pinOrder() : repos().map((r) => r.id);
    const prevIdx = order.indexOf(repo());
    const nextIdx = order.indexOf(id);
    const nextDirection = prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx ? (nextIdx > prevIdx ? 1 : -1) : undefined;
    const hasContent = !workspaceError() && !!overview();
    batch(() => {
      watchDegraded.set(undefined);
      if (nextDirection !== undefined) repoDirection.set(nextDirection);
      repo.set(id);
      commitMode.set("commit");
      loading.set(true);
      refreshing.set(false);
      reset();
      dismissNotice();
      if (hasContent) {
        skeleton.set(false);
      } else {
        prefetchedDiff = undefined;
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
          prefetchedDiff = undefined;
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
          prefetchedDiff = undefined;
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
      prefetchedDiff = undefined;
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
      prefetchedDiff = undefined;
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
      prefetchedDiff = undefined;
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
    runRepoOperation,
    submission,
  });
  const { requestPush, syncRemote, fetchRemote, retryPushAfterCommit } = remoteOps;

  async function confirmCommit() {
    const target = submission.preview();
    if (!target || target.id !== repo() || busy() || refreshing() || loading()) return;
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
      batch(() => {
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
      if (pushed.value.overview) applyRemoteOverview(target.id, pushed.value.overview);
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
    else void removeRepository(current.id);
  }

  async function copy(value: string) {
    try {
      const result = await Clipboard.writeText(value);
      status.set(result === "failed" ? "复制失败" : "已复制 · " + value);
    } catch {
      status.set("剪贴板不可用");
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
        bumpEpoch(removedId);
      }
      await refreshRepositories();
      refsRefreshSeq.update((n) => n + 1);
    },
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
    onStatus: (text) => status.set(text),
  });

  const logState = createHistory(
    service,
    settledRepo,
    overview,
    history,
    refsRefreshSeq,
    () => epochOf(settledRepo()),
  );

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
    repoDirection,
    repos,
    currentRepo,
    settledRepoEntry,
    pinnedRepos,
    displayName,
    overview,
    overviewFiles,
    committableCount,
    conflictFiles,
    activeConflictIndex,
    selectConflict,
    searchRequestSeq,
    diffSearchRequestSeq,
    activeSearchTarget,
    shortcutsOpen,
    activeOverviewFile,
    createPatchReader: () =>
      createPatchReader(service, settledRepo, activeOverviewFile, takePrefetchedDiff, diffRefreshSeq),
    tab,
    setTab,
    history,
    setHistory,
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
    busy,
    loading,
    skeleton,
    refreshing,
    popup,
    confirm,
    confirmDialogAction,
    discardTarget,
    discardBlockReason,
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
