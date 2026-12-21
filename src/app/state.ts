import { canAmendWorkspace, canPrepareCommit, createCommit } from "./commit";
import { createHistory } from "./history";
import { createPatchReader, type PrefetchedDiff } from "./changes";
import { createStash } from "./stash";
import { createWorktrees } from "./worktrees";
import {
  createOperation,
  isBranchOperation,
  type ActiveOperation,
  type NoticeRetry,
  type OperationKind,
  type OperationReport,
  type WriteCoordinator,
} from "./operations";
import {
  branchesEqual,
  createWatchController,
  filesEqual,
  mergePendingRefresh,
  overviewEquals,
  shouldRefreshDiffForWatch,
  type PendingRefresh,
  type RefreshTriggerSource,
  type WindowVisibilityMode,
} from "./refresh";
import { batch, signal, computed, cleanup, effect, linkedSignal, Storage, setColorScheme, windowSize, Clipboard } from "nsh";
import { titleBar } from "nsh/desktop";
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
  type WatchEvent,
} from "../contracts/git";
import { errorMessage } from "../contracts/result";
import { dim } from "../design/theme";

type Appearance = "system" | "dark" | "light";
export type WorkspaceTab = "changes" | "history" | "worktrees";
const TAB_ORDER: readonly WorkspaceTab[] = ["changes", "history", "worktrees"];

export interface UiPreferences {
  theme: Appearance;
  left: number;
  log: number;
  wrap: boolean;
  split: boolean;
  tree: boolean;
  historyTree: boolean;
}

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

function pickUiPreferences(raw: unknown): Partial<UiPreferences> {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const next: Partial<UiPreferences> = {};
  if (record.theme === "system" || record.theme === "dark" || record.theme === "light") {
    next.theme = record.theme;
  }
  if (typeof record.left === "number" && Number.isFinite(record.left)) next.left = record.left;
  if (typeof record.log === "number" && Number.isFinite(record.log)) next.log = record.log;
  if (typeof record.wrap === "boolean") next.wrap = record.wrap;
  if (typeof record.split === "boolean") next.split = record.split;
  if (typeof record.tree === "boolean") next.tree = record.tree;
  if (typeof record.historyTree === "boolean") next.historyTree = record.historyTree;
  return next;
}

function parentTail(path: string): string {
  const parts = path.replaceAll("\\", "/").replace(/\/+$/, "").split("/").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : parts[0] || path;
}

const FOCUS_REFRESH_COOLDOWN_MS = 1500;
const PREF_SAVE_DEBOUNCE_MS = 200;

export function createState(service: GitService) {
  const capabilities = service.capabilities;
  const repos = signal<RepositoryEntry[]>([]);
  const pinOrder = signal<string[]>([]);
  const repo = signal("");
  const settledRepo = signal("");
  const repoDirection = signal(1);
  const transitionDirection = signal(1);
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
  const silentInFlight = signal(false);
  const windowMode = signal<WindowVisibilityMode>("active");
  const watchDegraded = signal<string | undefined>(undefined);
  let pendingRefresh: PendingRefresh | undefined;
  let dirtySeq = 0;
  let cooldownTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSyncedAt = 0;
  let skeletonTimer: ReturnType<typeof setTimeout> | undefined;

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
  async function runRepoOperation<T>(options: {
    kind: OperationKind;
    label: string;
    detail?: string;
    requireOverview?: boolean;
    prepare?: () => void;
    execute: (id: string) => Promise<ServiceResult<T>>;
    onError: (error: GitError, id: string) => void;
    onSuccess: (value: T, id: string) => void;
  }): Promise<boolean> {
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
  const conflictFiles = computed(() => overviewFiles().filter((f) => f.state.kind === "unmerged"));
  const activeOverviewFile = computed(
    () => overviewFiles().find((f) => f.path === selected()) ?? overviewFiles()[0],
  );
  const currentRepo = computed(() => repos().find((entry) => entry.id === repo()));
  const settledRepoEntry = computed(() => repos().find((entry) => entry.id === settledRepo()) ?? currentRepo());
  const pinnedRepos = computed(() => {
    const map = new Map(repos().filter((entry) => entry.pinned).map((entry) => [entry.id, entry]));
    return pinOrder()
      .map((id) => map.get(id))
      .filter((entry): entry is RepositoryEntry => !!entry);
  });

  function displayName(entry: RepositoryEntry): string {
    const base = repoName(entry.path);
    const duplicated = repos().filter((item) => repoName(item.path) === base).length > 1;
    return duplicated ? parentTail(entry.path) : base;
  }

  const pref = signal<UiPreferences>({
    theme: "system",
    left: dim.left,
    log: dim.log,
    wrap: false,
    split: true,
    tree: false,
    historyTree: true,
  });
  const dragged = signal<number>();
  const measured = signal<number>();
  const minLeft = computed(() => 260 + Math.max(0, titleBar().left));
  const maxLeft = computed(() => Math.max(minLeft(), Math.min(520, windowSize().width * 0.45)));
  const left = computed(() => Math.round(Math.max(minLeft(), Math.min(dragged() ?? pref().left, maxLeft()))));
  const maxLog = computed(() => Math.max(140, (windowSize().height - 100) * 0.62));
  const log = computed(() => Math.round(Math.max(140, Math.min(pref().log, maxLog()))));

  let prefSaveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingPrefPayload: string | undefined;
  let prefWriteQueue = Promise.resolve();
  let prefWriteQueued = false;

  function flushPrefSave(): Promise<void> {
    if (prefSaveTimer !== undefined) {
      clearTimeout(prefSaveTimer);
      prefSaveTimer = undefined;
    }
    if (pendingPrefPayload === undefined || prefWriteQueued) {
      return prefWriteQueue;
    }
    prefWriteQueued = true;
    prefWriteQueue = prefWriteQueue.then(async () => {
      try {
        while (pendingPrefPayload !== undefined) {
          const payload = pendingPrefPayload;
          pendingPrefPayload = undefined;
          try {
            await Storage.setItem("preferences", payload);
          } catch {
            if (!disposed) status.set("偏好保存失败");
          }
        }
      } finally {
        prefWriteQueued = false;
      }
    });
    return prefWriteQueue;
  }

  function save(change: Partial<UiPreferences>) {
    const prev = pref();
    const next = { ...prev, ...change };
    if (
      next.theme === prev.theme &&
      next.left === prev.left &&
      next.log === prev.log &&
      next.wrap === prev.wrap &&
      next.split === prev.split &&
      next.tree === prev.tree &&
      next.historyTree === prev.historyTree
    ) {
      return;
    }
    pref.set(next);
    pendingPrefPayload = JSON.stringify(next);
    if (prefSaveTimer !== undefined) clearTimeout(prefSaveTimer);
    prefSaveTimer = setTimeout(() => {
      prefSaveTimer = undefined;
      void flushPrefSave();
    }, PREF_SAVE_DEBOUNCE_MS);
  }

  const theme = computed(() => pref().theme);
  effect(() => setColorScheme(theme()));

  let version = 0;
  let navigation = 0;
  let listRequest = 0;
  let disposed = false;
  const bindingEpochs = new Map<string, number>();
  const bindingEpochVersion = signal(0);

  function epochOf(id: string): number {
    bindingEpochVersion();
    return bindingEpochs.get(id) ?? 0;
  }

  function bumpEpoch(id: string): number {
    const next = epochOf(id) + 1;
    bindingEpochs.set(id, next);
    bindingEpochVersion.update((value) => value + 1);
    return next;
  }

  function isCurrentRequest(id: string, epoch: number, ticket: number): boolean {
    return !disposed && repo() === id && epoch === epochOf(id) && ticket === navigation;
  }

  const watchController = createWatchController({
    service,
    getRepo: () => repo(),
    getEpoch: epochOf,
    getWindowMode: () => windowMode(),
    isDisposed: () => disposed,
    onEvent: (event) => {
      if (!event.degradedReason) watchDegraded.set(undefined);
      enqueueSilentRefresh("watch", event);
    },
    onDegraded: (reason) => {
      watchDegraded.set(reason);
    },
  });

  cleanup(() => {
    disposed = true;
    amendAutofillSeq++;
    clearSkeletonTimer();
    clearPendingRefresh();
    watchController.dispose();
    void flushPrefSave();
    version++;
  });

  // 仅恢复界面偏好，忽略旧版 preferences 中的置顶与提交模式字段。
  Storage.getItem("preferences")
    .then((value) => {
      if (value && !disposed) {
        const parsed = JSON.parse(value);
        pref.set({ ...pref(), ...pickUiPreferences(parsed) });
      }
    })
    .catch(() => status.set("偏好读取失败"));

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
    const prev = tab();
    if (next !== prev) {
      transitionDirection.set(TAB_ORDER.indexOf(next) > TAB_ORDER.indexOf(prev) ? 1 : -1);
    }
    tab.set(next);
  }

  function setHistory(next: boolean) {
    setTab(next ? "history" : "changes");
  }

  function setCommitMode(mode: Mode) {
    if (!capabilities.commit) return;
    if (mode === "push" && !capabilities.remoteSync) return;
    if (mode === "amend" && !canAmendWorkspace(overview())) return;
    const prevMode = commitMode();
    commitMode.set(mode);
    if (mode !== "amend") {
      if (prevMode === "amend" && autoFilledAmendMessage !== undefined && draft() === autoFilledAmendMessage) {
        submission.setMessage("");
      }
      clearAmendAutofill();
      return;
    }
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
    pinOrder.update((prev) => {
      const kept = prev.filter((id) => pinnedIds.has(id));
      for (const entry of list) {
        if (entry.pinned && !kept.includes(entry.id)) kept.push(entry.id);
      }
      return kept;
    });
    repos.set(list);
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

  async function fetchWorkspaceState(id: string, ticket: number, epoch: number, isRefresh: boolean) {
    const restoring = !selections.has(id);
    const [ovResult, saved] = await Promise.all([
      service.overview(id), restoring ? submission.restore(id) : undefined,
    ]);
    if (disposed || ticket !== version || epoch !== epochOf(id)) return;
    if (!ovResult.ok) {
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
    const firstFile = !isRefresh && !history() ? ovResult.value.files[0] : undefined;
    if (firstFile) {
      startPrefetchFirstDiff(id, firstFile.path, ticket, epoch);
    } else {
      prefetchedDiff = undefined;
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
    let cleared = false;
    batch(() => {
      if (!isRefresh) selected.set("");
      overview.set(ovResult.value);
      workspaceError.set(undefined);
      if (mustResetCommitMode && commitMode() !== "commit") {
        commitMode.set("commit");
        clearAmendAutofill();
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
      if (isRefresh) diffRefreshSeq.update((n) => n + 1);
    });
    syncSelectionAfterRefresh(id, cleared, { nextChosen: paths, persist: false });
  }

  async function load(id: string, options?: { skipActivate?: boolean; skipRefreshRepos?: boolean }) {
    if (!id || activeOperation()?.blocksRepoSwitch) return;
    submission.cancel();
    void submission.flush();
    clearSkeletonTimer();
    clearPendingRefresh();
    watchController.stopImmediate();
    watchDegraded.set(undefined);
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
    if (prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx) {
      const dir = nextIdx > prevIdx ? 1 : -1;
      repoDirection.set(dir);
      transitionDirection.set(dir);
    }
    repo.set(id);
    commitMode.set("commit");
    clearAmendAutofill();
    loading.set(true);
    refreshing.set(false);
    reset();
    dismissNotice();

    const hasContent = !workspaceError() && !!overview();
    if (hasContent) {
      skeleton.set(false);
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
    } else {
      batch(() => {
        prefetchedDiff = undefined;
        selected.set("");
        draft.set(drafts.get(id) ?? "");
        chosen.set(selections.get(id) ?? []);
        overview.set(undefined);
        workspaceError.set(undefined);
        skeleton.set(true);
      });
    }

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
      if (!options?.skipRefreshRepos && (!target || firstInGroup?.id !== id)) {
        void refreshRepositories();
      }
    }
    // 激活成功后先启动文件监听再读初始概览，覆盖首次读取期间的外部修改。
    watchController.ensureWatching(id, true);
    await fetchWorkspaceState(id, ticket, epoch, false);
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

  function isSilentRefreshBlocked(options?: { ignoreInFlight?: boolean }): boolean {
    return (
      disposed ||
      windowMode() === "background" ||
      !repo() ||
      !!busy() ||
      loading() ||
      refreshing() ||
      (!options?.ignoreInFlight && silentInFlight()) ||
      !!confirm() ||
      !!submission.preview() ||
      submission.preparing() ||
      !!discardTarget() ||
      !!popup() ||
      stashOpen()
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
    if (disposed || !repo()) return;
    if (source === "focus" && !watchEvent && !canSilentRefresh()) return;
    pendingRefresh = mergePendingRefresh(pendingRefresh, source, watchEvent, forceDiffRefresh);
    dirtySeq++;
    scheduleDrain();
  }

  function scheduleDrain() {
    if (!pendingRefresh || !canSilentRefresh()) return;
    if (cooldownTimer !== undefined) return;
    const now = Date.now();
    if (pendingRefresh.source === "focus" && !pendingRefresh.watchEvent) {
      const elapsed = now - lastSyncedAt;
      if (elapsed < FOCUS_REFRESH_COOLDOWN_MS) {
        // 纯焦点刷新在冷却期内跳过，避免高频切窗重复触发；若有 watch 事件则不丢弃。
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
    if (disposed || request.lockRetryUsed || !request.watchEvent) return;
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
      if (!disposed) scheduleDrain();
    }, 650);
  }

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
    const id = repo();
    const ver = version;
    const nav = navigation;
    const epoch = epochOf(id);
    const hadWorkspaceError = !!workspaceError();
    const hadOverview = !!overview();
    const prevOverview = overview();
    const prevHeadKey = prevOverview
      ? `${prevOverview.head.kind}:${prevOverview.head.branch ?? ""}:${prevOverview.head.commit ?? ""}`
      : "";
    silentInFlight.set(true);
    try {
      if (!hadOverview) {
        const activated = await service.activateRepository(id);
        if (
          disposed ||
          !activated.ok ||
          repo() !== id ||
          version !== ver ||
          navigation !== nav ||
          epoch !== epochOf(id)
        ) {
          return;
        }
        watchController.ensureWatching(id, false);
      }
      const restoring = !selections.has(id);
      const [ovResult, saved] = await Promise.all([
        service.overview(id),
        restoring ? submission.restore(id) : undefined,
      ]);
      if (
        disposed ||
        repo() !== id ||
        version !== ver ||
        navigation !== nav ||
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
        // 遇到临时 Git 锁占用时保留一次短退避重试，避免锁释放事件被过滤后界面长期停留在旧态。
        if (!ovResult.ok && ovResult.error.kind === "gitLocked") {
          scheduleLockRetry(request);
        }
        return;
      }
      markSynced();
      const nextOverview = ovResult.value;
      const unchanged = !hadWorkspaceError && overviewEquals(prevOverview, nextOverview);
      const nextHeadKey = `${nextOverview.head.kind}:${nextOverview.head.branch ?? ""}:${nextOverview.head.commit ?? ""}`;
      const branchesChanged =
        !prevOverview || !branchesEqual(prevOverview.branches, nextOverview.branches);
      const shouldRefreshRefs =
        nextHeadKey === prevHeadKey &&
        (branchesChanged || !!request.watchEvent?.gitRefsChanged);
      const watchOnline = watchController.isOnlineFor(id) && !watchDegraded();
      const shouldRefreshDiff =
        request.source === "focus"
          ? !!request.forceDiffRefresh ||
            !watchOnline ||
            !unchanged ||
            (request.watchEvent !== undefined &&
              shouldRefreshDiffForWatch(request.watchEvent, activeOverviewFile()))
          : shouldRefreshDiffForWatch(request.watchEvent, activeOverviewFile());

      if (unchanged) {
        batch(() => {
          if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
          if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
        });
        return;
      }
      const previous = restoring ? saved?.value?.selectedPaths : chosen();
      const previousSet = previous
        ? (restoring ? new Set(previous) : chosenSet())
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
        (nextChosen.length !== chosen().length ||
          nextChosen.some((p, i) => p !== chosen()[i]));
      const mustResetCommitMode = !canAmendWorkspace(nextOverview);
      let cleared = false;
      batch(() => {
        prefetchedDiff = undefined;
        overview.set(nextOverview);
        if (hadWorkspaceError) {
          workspaceError.set(undefined);
          status.set("就绪");
        }
        if (restoring && saved?.value && !draft().trim()) {
          draft.set(saved.value.message);
        }
        if (restoring) {
          chosen.set(nextChosen);
        }
        if (mustResetCommitMode && commitMode() !== "commit") {
          commitMode.set("commit");
          autoFilledAmendMessage = undefined;
        }
        if (selected() && !nextOverview.files.some((f) => f.path === selected())) {
          selected.set("");
        }
        cleared = submission.refreshed(id);
        settledRepo.set(id);
        if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
        if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
      });
      syncSelectionAfterRefresh(id, cleared, { nextChosen, persist: chosenChanged });
    } catch {
      // 静默刷新遇到临时异常时保留当前工作区界面，不标记已同步，等待下次刷新重试。
    } finally {
      silentInFlight.set(false);
      if (!disposed && pendingRefresh && dirtySeq > startedSeq) {
        scheduleDrain();
      }
    }
  }

  function refreshOnFocus() {
    enqueueSilentRefresh("focus");
  }

  function setWindowMode(nextMode: WindowVisibilityMode) {
    if (disposed) return;
    const prevMode = windowMode();
    if (prevMode === nextMode) return;
    windowMode.set(nextMode);
    const id = repo();
    const canWatch = !!id && !loading() && !workspaceError() && !!overview();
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
    if (disposed) return;
    const id = repo();
    if (!id) return;
    if (windowMode() !== "background" && !loading() && !workspaceError() && !!overview()) {
      watchController.ensureWatching(id, true);
    }
    lastSyncedAt = 0;
    enqueueSilentRefresh("focus", undefined, true);
  }

  async function bootstrap() {
    if (busy()) return;
    const ticket = ++navigation;
    loading.set(true);
    skeleton.set(true);
    initError.set(undefined);
    gitError.set(undefined);
    workspaceError.set(undefined);
    dismissNotice();

    const [versionResult, initialized] = await Promise.all([
      service.gitVersion(),
      service.initialize(),
    ]);
    if (disposed || ticket !== navigation) return;

    if (versionResult.ok) {
      gitVersion.set(versionResult.value);
    } else {
      gitError.set(versionResult.error);
    }

    if (!initialized.ok) {
      clearSkeletonTimer();
      initError.set(initialized.error);
      status.set(errorMessage(initialized.error));
      loading.set(false);
      skeleton.set(false);
      return;
    }

    const listed = await service.repositories();
    if (disposed || ticket !== navigation) return;
    if (!listed.ok) {
      clearSkeletonTimer();
      initError.set(listed.error);
      status.set(errorMessage(listed.error));
      loading.set(false);
      skeleton.set(false);
      return;
    }

    setRepos(listed.value);
    if (!listed.value.length) {
      clearSkeletonTimer();
      batch(() => {
        repo.set("");
        settledRepo.set("");
        overview.set(undefined);
        status.set(versionResult.ok ? "尚未打开仓库" : errorMessage(versionResult.error));
        loading.set(false);
        skeleton.set(false);
      });
      return;
    }
    await load(listed.value[0].id, { skipRefreshRepos: true });
  }

  function switchRepo(id: string) {
    popup.set("");
    if (activeOperation()?.blocksRepoSwitch) return;
    navigation++;
    if (id === repo()) {
      if (loading() || workspaceError()) void load(id);
      return;
    }
    void load(id);
  }

  async function openFolder(folder: string, existingOp?: ActiveOperation) {
    const ownsOp = !existingOp;
    const op = existingOp ?? beginOperation("openRepo", "正在打开仓库…", { detail: folder });
    if (!op) return;
    const ticket = ++navigation;
    popup.set("");
    dismissNotice();
    let openedId: string | undefined;
    try {
      const opened = await service.openFolder(folder);
      if (disposed) return;
      if (!opened.ok) {
        if (ticket !== navigation) return;
        setNotice(opened.error, { label: "重试打开", run: () => void openFolder(folder) });
        status.set(errorMessage(opened.error));
        return;
      }
      const list = await refreshRepositories();
      if (disposed || ticket !== navigation || !list?.some((r) => r.id === opened.value.id)) return;
      openedId = opened.value.id;
    } finally {
      if (ownsOp && !disposed) endOperation(op);
    }
    if (openedId) {
      if (!disposed) endOperation(op);
      await load(openedId, { skipActivate: true });
    }
  }

  async function pickAndOpenFolder() {
    const op = beginOperation("openRepo", "正在选择并打开仓库…");
    if (!op) return;
    popup.set("");
    dismissNotice();
    try {
      const picked = await service.pickFolder();
      if (disposed) return;
      if (!picked.ok) {
        setNotice(picked.error, { label: "重试", run: () => void pickAndOpenFolder() });
        status.set(errorMessage(picked.error));
        return;
      }
      if (!picked.value) return;
      await openFolder(picked.value, op);
    } finally {
      if (!disposed) endOperation(op);
    }
  }

  async function relocateRepository(id: string, folder: string, existingOp?: ActiveOperation) {
    const ownsOp = !existingOp;
    const op = existingOp ?? beginOperation("relocate", "正在重新定位仓库…", { detail: folder, repoId: id });
    if (!op) return;
    popup.set("");
    dismissNotice();
    submission.cancel();
    void submission.flush();
    // 重新定位保留原 ID，推进绑定代际以丢弃重定位前发出的旧读取响应。
    bumpEpoch(id);
    if (id === repo()) {
      clearSkeletonTimer();
      clearPendingRefresh();
      await watchController.stopAndWait();
      if (disposed) {
        if (ownsOp) endOperation(op);
        return;
      }
      version++;
      navigation++;
      batch(() => {
        prefetchedDiff = undefined;
        refreshing.set(false);
        loading.set(true);
        skeleton.set(true);
        overview.set(undefined);
        workspaceError.set(undefined);
      });
    }
    let relocatedRoot: string | undefined;
    try {
      const relocated = await service.relocateRepository(id, folder);
      if (disposed) return;
      if (!relocated.ok) {
        if (id === repo()) {
          batch(() => {
            workspaceError.set(relocated.error);
            settledRepo.set(id);
            loading.set(false);
            skeleton.set(false);
          });
        } else {
          setNotice(relocated.error, {
            label: "重试重新定位",
            run: () => void relocateRepository(id, folder),
          });
        }
        status.set(errorMessage(relocated.error));
        return;
      }
      bumpEpoch(id);
      selections.delete(id);
      await refreshRepositories();
      if (disposed) return;
      relocatedRoot = relocated.value.root;
    } finally {
      if (ownsOp && !disposed) endOperation(op);
    }
    if (relocatedRoot) {
      if (!disposed) endOperation(op);
      if (id === repo()) {
        await load(id, { skipActivate: true });
      }
      const summary = "已重新定位 · " + repoName(relocatedRoot);
      setOperationReport(id, { tone: "success", title: summary, details: relocatedRoot });
      status.set(summary);
    }
  }

  async function pickAndRelocate(id: string) {
    const op = beginOperation("relocate", "正在选择新的仓库目录…", { repoId: id });
    if (!op) return;
    popup.set("");
    dismissNotice();
    try {
      const picked = await service.pickFolder();
      if (disposed) return;
      if (!picked.ok) {
        setNotice(picked.error, { label: "重试", run: () => void pickAndRelocate(id) });
        status.set(errorMessage(picked.error));
        return;
      }
      if (!picked.value) return;
      await relocateRepository(id, picked.value, op);
    } finally {
      if (!disposed) endOperation(op);
    }
  }

  async function togglePin(id: string) {
    const entry = repos().find((item) => item.id === id);
    if (!entry) return;
    const op = beginOperation("pin", entry.pinned ? "正在取消置顶…" : "正在置顶仓库…", { repoId: id });
    if (!op) return;
    const nextPinned = !entry.pinned;
    try {
      const result = await service.setPinned(id, nextPinned);
      if (disposed) return;
      if (!result.ok) {
        setNotice(result.error, { label: "重试", run: () => void togglePin(id) });
        status.set(errorMessage(result.error));
        return;
      }
      await refreshRepositories();
    } finally {
      if (!disposed) endOperation(op);
    }
  }

  function requestRemoveRepository(id: string) {
    const entry = repos().find((item) => item.id === id);
    if (!entry || busy()) return;
    popup.set("");
    confirm.set({
      kind: "removeRepo",
      id,
      title: "移除仓库记录",
      message: `确定从仓库列表移除「${displayName(entry)}」吗？\n${entry.path}\n仅移除记录并清理该工作树的提交草稿，不会删除磁盘文件。`,
    });
  }

  async function removeRepository(id: string) {
    const op = beginOperation("remove", "正在移除仓库记录…", { repoId: id });
    if (!op) return;
    confirm.set(undefined);
    submission.cancel();
    let removedOk = false;
    let nextList: RepositoryEntry[] = [];
    try {
      await submission.flush();
      if (repo() === id) {
        clearPendingRefresh();
        await watchController.stopAndWait();
        if (disposed) return;
      }
      const removed = await service.removeRepository(id);
      if (disposed) return;
      if (!removed.ok) {
        setNotice(removed.error);
        status.set(errorMessage(removed.error));
        return;
      }
      removedOk = true;
      selections.delete(id);
      drafts.delete(id);
      submission.forget(id);
      setOperationReport(id);
      bumpEpoch(id);
      repos.update((list) => list.filter((entry) => entry.id !== id));
      nextList = (await refreshRepositories()) ?? repos();
    } finally {
      if (!disposed) endOperation(op);
    }
    if (disposed || !removedOk) return;
    if (repo() === id) {
      version++;
      overview.set(undefined);
      workspaceError.set(undefined);
      selected.set("");
      chosen.set([]);
      draft.set("");
      if (nextList.length) {
        await load(nextList[0].id);
      } else {
        batch(() => {
          repo.set("");
          settledRepo.set("");
          refreshing.set(false);
          loading.set(false);
          skeleton.set(false);
          status.set("尚未打开仓库");
        });
      }
    } else {
      status.set("已从仓库列表移除");
    }
  }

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
        commitMode.set("commit");
        clearAmendAutofill();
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

  async function switchBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    await runRepoOperation({
      kind: "switch",
      label: "正在切换分支 · " + branch,
      detail: branch,
      prepare: () => {
        popup.set("");
        confirm.set(undefined);
        discardTarget.set("");
        submission.cancel();
        dismissNotice();
      },
      execute: (id) => service.switchBranch(id, branch),
      onError: (error) => {
        setNotice(error, { label: "重试切换", run: () => void switchBranch(branch) });
        status.set(errorMessage(error));
      },
      onSuccess: ({ overview: nextOverview, refreshError }, id) => {
        if (nextOverview) applyWorkspaceOverview(id, nextOverview);
        if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
        const summary = refreshError
          ? `已切换到分支 ${branch}（状态刷新失败，请手动刷新）`
          : `已切换到分支 ${branch}`;
        setOperationReport(id, { tone: refreshError ? "warn" : "success", title: summary, refresh: !!refreshError });
        status.set(summary);
      },
    });
  }

  async function createBranch(name: string): Promise<boolean> {
    if (!capabilities.branchWrite || busy() || loading() || refreshing()) return false;
    const trimmed = name.trim();
    return runRepoOperation({
      kind: "create",
      label: "正在新建分支 · " + (trimmed || name),
      detail: trimmed || name,
      prepare: () => {
        confirm.set(undefined);
        discardTarget.set("");
        submission.cancel();
        dismissNotice();
      },
      execute: (id) => service.createBranch(id, trimmed),
      onError: (error) => {
        setNotice(error, trimmed ? { label: "重试创建", run: () => void createBranch(trimmed) } : undefined);
        status.set(errorMessage(error));
      },
      onSuccess: ({ branch: created, overview: nextOverview, refreshError }, id) => {
        popup.set("");
        if (nextOverview) applyWorkspaceOverview(id, nextOverview, { refreshDiff: false });
        if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
        const summary = refreshError
          ? `已新建并切换到分支 ${created}（状态刷新失败，请手动刷新）`
          : `已新建并切换到分支 ${created}`;
        setOperationReport(id, { tone: refreshError ? "warn" : "success", title: summary, refresh: !!refreshError });
        status.set(summary);
      },
    });
  }

  async function runMergeBranch(branch: string, updateFirst: boolean) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    const label = updateFirst ? `正在更新 ${branch} 并合入当前分支…` : `正在合并分支 ${branch}…`;
    await runRepoOperation({
      kind: updateFirst ? "update" : "merge",
      label,
      detail: branch,
      prepare: () => {
        popup.set("");
        confirm.set(undefined);
        discardTarget.set("");
        submission.cancel();
        dismissNotice();
      },
      execute: (id) =>
        updateFirst ? service.updateAndMergeBranch(id, branch) : service.mergeBranch(id, branch),
      onError: (error) => {
        setNotice(error, {
          label: updateFirst ? "重试更新并合入" : "重试合并",
          run: () => void runMergeBranch(branch, updateFirst),
        });
        status.set(errorMessage(error));
      },
      onSuccess: (value, id) => {
        const {
          targetBranch,
          currentBranch,
          conflicted,
          conflictedPaths,
          alreadyUpToDate,
          updatedTarget,
          overview: nextOverview,
          refreshError,
        } = value;
        if (nextOverview) {
          applyWorkspaceOverview(id, nextOverview, {
            focusPath: conflicted ? conflictedPaths[0] : undefined,
            refreshDiff: !alreadyUpToDate,
          });
        }
        if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
        if (conflicted) {
          const count =
            conflictedPaths.length || (nextOverview?.files.filter((f) => f.state.kind === "unmerged").length ?? 0);
          const summary =
            count > 0
              ? `合并 ${targetBranch} 时产生 ${count} 个冲突文件，请在编辑器中解决`
              : `合并 ${targetBranch} 时产生冲突，请在编辑器中解决`;
          status.set(refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary);
          return;
        }
        const summary = alreadyUpToDate
          ? updatedTarget
            ? `已更新 ${targetBranch}，${currentBranch} 已是最新`
            : `${currentBranch} 已包含 ${targetBranch} 的全部提交`
          : updateFirst
            ? updatedTarget
              ? `已更新 ${targetBranch} 并合入 ${currentBranch}`
              : `已将 ${targetBranch} 合入 ${currentBranch}（远端无新提交）`
            : `已将 ${targetBranch} 合入 ${currentBranch}`;
        const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
        setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
        status.set(fullSummary);
      },
    });
  }

  function mergeBranch(branch: string) {
    return runMergeBranch(branch, false);
  }

  function updateAndMergeBranch(branch: string) {
    return runMergeBranch(branch, true);
  }

  function requestMergeBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    const currentBranch = overview()?.head.branch ?? "当前分支";
    popup.set("");
    confirm.set({
      kind: "mergeBranch",
      branch,
      updateFirst: false,
      title: "确认合并分支",
      message: `确定将本地分支 ${branch} 合并到当前分支 ${currentBranch} 吗？`,
      detail: "合并会修改当前分支历史或工作树；若产生冲突，可在顶部横幅中止合并或在编辑器中解决。",
      confirmLabel: "确认合并",
    });
  }

  function requestUpdateAndMergeBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    const currentBranch = overview()?.head.branch ?? "当前分支";
    popup.set("");
    confirm.set({
      kind: "mergeBranch",
      branch,
      updateFirst: true,
      title: "确认更新并合入分支",
      message: `确定先更新本地分支 ${branch}，再合入当前分支 ${currentBranch} 吗？`,
      detail: "将仅快进更新目标分支引用并执行合并，不会切换当前分支。",
      confirmLabel: "确认更新并合入",
    });
  }

  function requestAbortMerge() {
    if (!capabilities.branchWrite || busy() || loading() || refreshing()) return;
    if (overview()?.operation !== "merge") return;
    popup.set("");
    confirm.set({
      kind: "abortMerge",
      title: "确认中止合并",
      message: "确定中止当前正在进行的合并操作吗？",
      detail: "将执行 git merge --abort，清除冲突状态并恢复到合并前工作树。",
      confirmLabel: "确认中止合并",
    });
  }

  async function abortMerge() {
    if (!capabilities.branchWrite || busy() || loading() || refreshing()) return;
    await runRepoOperation({
      kind: "abortMerge",
      label: "正在中止合并…",
      prepare: () => {
        popup.set("");
        confirm.set(undefined);
        discardTarget.set("");
        submission.cancel();
        dismissNotice();
      },
      execute: (id) => service.abortMerge(id),
      onError: (error) => {
        setNotice(error, { label: "重试中止合并", run: () => void abortMerge() });
        status.set(errorMessage(error));
      },
      onSuccess: ({ overview: nextOverview, refreshError }, id) => {
        if (nextOverview) applyWorkspaceOverview(id, nextOverview);
        if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
        const summary = refreshError
          ? "已中止合并（状态刷新失败，请手动刷新）"
          : "已中止合并并恢复到合并前状态";
        setOperationReport(id, { tone: refreshError ? "warn" : "success", title: summary, refresh: !!refreshError });
        status.set(summary);
      },
    });
  }

  function requestPush() {
    if (!capabilities.remoteSync || busy() || loading() || refreshing() || !overview()) return;
    const head = overview()?.head;
    const branch = head?.branch ?? "当前分支";
    const unpublished = head?.kind === "branch" && !head.upstream;
    const upstream = head?.upstream?.name ?? "远端";
    const ahead = head?.upstream?.aheadBehind?.ahead ?? 0;
    popup.set("");
    confirm.set({
      kind: "push",
      title: unpublished ? "确认发布分支" : "确认推送提交",
      message: unpublished
        ? `确定将本地分支 ${branch} 发布到远端吗？`
        : `确定将分支 ${branch} 的提交推送到 ${upstream} 吗？`,
      detail: unpublished
        ? "发布后将在远端创建同名分支并建立上游跟踪。"
        : ahead > 0
          ? `当前领先远端 ${ahead} 个提交，推送后将更新共享远端分支。`
          : "推送将把当前分支最新提交同步至共享远端。",
      confirmLabel: unpublished ? "确认发布" : "确认推送",
    });
  }

  function requestDeleteBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    popup.set("");
    confirm.set({
      kind: "deleteBranch",
      branch,
      force: false,
      title: "确认删除分支",
      message: `确定删除本地分支 ${branch} 吗？`,
      detail: "若该分支包含尚未合并的提交，普通删除将被阻止并提示确认。",
      confirmLabel: "删除分支",
    });
  }

  async function deleteBranch(branch: string, force: boolean) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    const label = force ? `正在强制删除分支 ${branch}…` : `正在删除分支 ${branch}…`;
    await runRepoOperation({
      kind: "delete",
      label,
      detail: branch,
      prepare: () => {
        popup.set("");
        confirm.set(undefined);
        discardTarget.set("");
        submission.cancel();
        dismissNotice();
      },
      execute: (id) => service.deleteBranch(id, branch, force),
      onError: (error) => {
        if (!force && error.kind === "branchNotMerged") {
          status.set(error.reason);
          confirm.set({
            kind: "deleteBranch",
            branch,
            force: true,
            title: "确认强制删除分支",
            message: `分支 ${branch} 包含尚未合并的提交，确定要强制删除吗？`,
            detail: "强制删除会丢弃该分支独有的提交记录，此操作无法撤销。",
            confirmLabel: "强制删除",
          });
          return;
        }
        setNotice(error);
        status.set(errorMessage(error));
      },
      onSuccess: ({ overview: nextOverview, refreshError }, id) => {
        if (nextOverview) applyWorkspaceOverview(id, nextOverview, { refreshDiff: false });
        if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
        const summary = force ? `已强制删除分支 ${branch}` : `已删除分支 ${branch}`;
        const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
        setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
        status.set(fullSummary);
      },
    });
  }

  async function syncRemote(kind: "pull" | "push") {
    if (!capabilities.remoteSync || busy() || loading() || refreshing()) return;
    const label = kind === "pull" ? "正在拉取更新…" : "正在推送提交…";
    const prepare = () => {
      popup.set("");
      submission.cancel();
      dismissNotice();
    };
    if (kind === "pull") {
      await runRepoOperation({
        kind: "pull",
        label,
        prepare,
        execute: (id) => service.pull(id),
        onError: (error) => {
          setNotice(error, { label: "重试拉取", run: () => void syncRemote("pull") });
          status.set(errorMessage(error));
        },
        onSuccess: (value, id) => {
          const { overview: nextOverview, refreshError, updated, afterHead, branch } = value;
          if (nextOverview) applyRemoteOverview(id, nextOverview, { refreshDiff: updated });
          if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
          const summary = updated
            ? `拉取成功 · 已更新至 ${afterHead.slice(0, 7)}`
            : `已是最新 · ${branch}`;
          const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
          setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
          status.set(fullSummary);
        },
      });
      return;
    }
    await runRepoOperation({
      kind: "push",
      label,
      prepare,
      execute: (id) => service.push(id),
      onError: (error) => {
        setNotice(error, { label: "重试推送", run: () => void syncRemote("push") });
        status.set(errorMessage(error));
      },
      onSuccess: (value, id) => {
        const { overview: nextOverview, refreshError, published, remoteBranch } = value;
        if (nextOverview) applyRemoteOverview(id, nextOverview);
        if (refreshError) setNotice(refreshError, { label: "重新读取", run: () => void refresh() });
        const summary = published
          ? `已发布分支并推送至 ${remoteBranch}`
          : `推送成功 · ${remoteBranch}`;
        const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
        setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
        status.set(fullSummary);
      },
    });
  }

  async function fetchRemote() {
    if (!capabilities.remoteSync || busy() || loading() || refreshing()) return;
    await runRepoOperation({
      kind: "fetch",
      label: "正在获取远端状态…",
      prepare: () => {
        submission.cancel();
        dismissNotice();
      },
      execute: (id) => service.fetch(id),
      onError: (error) => {
        setNotice(error, { label: "重试获取", run: () => void fetchRemote() });
        status.set(errorMessage(error));
      },
      onSuccess: (value, id) => {
        if (value.overview) applyRemoteOverview(id, value.overview);
        if (value.refreshError) {
          setNotice(value.refreshError, { label: "重新读取", run: () => void refresh() });
        }
        const summary = value.refreshError ? "已获取远端状态（刷新概览失败）" : "已获取远端状态";
        setOperationReport(id, {
          tone: value.refreshError ? "warn" : "success",
          title: summary,
          refresh: !!value.refreshError,
        });
        status.set(summary);
      },
    });
  }

  async function retryPushAfterCommit() {
    const currentReport = submission.report();
    const id = repo();
    if (!currentReport?.retryPush || !id || busy() || loading() || refreshing() || !capabilities.remoteSync) return;
    const commitId = currentReport.commitId ?? overview()?.head.commit ?? "";
    await runRepoOperation({
      kind: "push",
      label: "正在重新推送提交…",
      requireOverview: false,
      prepare: () => {
        submission.cancel();
        dismissNotice();
      },
      execute: (repoId) => service.push(repoId),
      onError: (error, repoId) => {
        submission.reportPushFailure(repoId, commitId, error);
        status.set(`本地提交已创建 (${commitId.slice(0, 7)})，推送仍失败 · ${error.reason}`);
      },
      onSuccess: (pushed, repoId) => {
        if (pushed.overview) applyRemoteOverview(repoId, pushed.overview);
        submission.reportPushSuccess(
          repoId,
          commitId,
          pushed.remoteBranch,
          pushed.published,
          pushed.refreshError,
        );
        status.set(
          pushed.published
            ? `已提交 ${commitId.slice(0, 7)} 并发布分支至 ${pushed.remoteBranch}`
            : `已提交 ${commitId.slice(0, 7)} 并推送至 ${pushed.remoteBranch}`,
        );
      },
    });
  }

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
      overview.set(receipt.overview);
      if (receipt.overview.files.length > 0) {
        diffRefreshSeq.update((n) => n + 1);
      }
      if (receipt.verification === "matched") submission.clearSubmitted(target.id);
      else {
        const allowed = new Set(
          receipt.overview.files.filter((f) => f.eligibility.allowed).map((f) => f.path),
        );
        chosen.set(chosen().filter((path) => allowed.has(path)));
      }
      selections.set(target.id, chosen());
      drafts.set(target.id, draft());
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
    else if (current.kind === "mergeBranch") void runMergeBranch(current.branch, current.updateFirst);
    else if (current.kind === "push") void syncRemote("push");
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

  function applyOverviewFromStash(id: string, nextOverview: WorkspaceOverview) {
    if (repo() !== id) return;
    applyWorkspaceOverview(id, nextOverview, { refreshDiff: true });
  }

  const commitBusy = () => !!activeOperation()?.blocksCommit || submission.executing();
  const canAmend = () => canAmendWorkspace(overview());
  const canSubmit = () => {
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
  };
  const submitBlockReason = () => {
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
      if (overviewFiles().filter((f) => f.eligibility.allowed).length === 0) return "没有可提交的文件";
      return draftMissing ? "请先勾选要提交的文件并填写提交说明" : "请先勾选要提交的文件";
    }
    if (!draft().trim()) return "请填写提交说明";
    return "";
  };
  const submitLabel = () => {
    const active = activeOperation();
    if (active?.kind === "commit" || submission.executing()) return "正在提交…";
    if (active?.kind === "amend") return "正在追加提交…";
    if (active?.kind === "push") return "正在推送…";
    if (submission.preparing()) return "正在预览 (" + chosen().length + ")";
    const base = { commit: "预览提交", push: "预览提交并推送", amend: "预览追加提交" }[commitMode()];
    return base + " (" + chosen().length + ")";
  };
  const commitGate = { canAmend, commitBusy, canSubmit, submitBlockReason, submitLabel };

  const writeCoordinator: WriteCoordinator = { activeOperation, runWrite };
  const worktreeState = createWorktrees({
    service,
    repo: settledRepo,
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
    refsRefreshSeq,
    coordinator: writeCoordinator,
    onOverviewUpdated: applyOverviewFromStash,
    onRefreshError: (id, error) => {
      if (repo() !== id) return;
      setNotice(error, { label: "重新读取", run: () => void refresh() });
    },
    onStatus: (text) => status.set(text),
  });

  async function pickDirectory(): Promise<string | null> {
    const picked = await service.pickFolder();
    if (!picked.ok) {
      setNotice(picked.error);
      status.set(errorMessage(picked.error));
      return null;
    }
    return picked.value;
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
    transitionDirection,
    repos,
    currentRepo,
    settledRepoEntry,
    pinnedRepos,
    displayName,
    overview,
    overviewFiles,
    conflictFiles,
    activeOverviewFile,
    createPatchReader: () =>
      createPatchReader(service, settledRepo, activeOverviewFile, takePrefetchedDiff, diffRefreshSeq),
    tab,
    setTab,
    history,
    setHistory,
    logState: createHistory(
      service,
      settledRepo,
      overview,
      history,
      refsRefreshSeq,
      () => epochOf(settledRepo()),
    ),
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
