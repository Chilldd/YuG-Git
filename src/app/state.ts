import { createCommit } from "./commit";
import { createHistory } from "./history";
import { createPatchReader, type PrefetchedDiff } from "./changes";
import {
  createWatchController,
  mergePendingRefresh,
  shouldRefreshDiffForWatch,
  type PendingRefresh,
  type RefreshTriggerSource,
  type WindowVisibilityMode,
} from "./refresh";
import { batch, signal, computed, cleanup, effect, Storage, setColorScheme, windowSize, Clipboard } from "nsh";
import type { Comparison, DiffContent } from "../contracts/diff";
import {
  pathOf,
  repoName,
  type FileStatus,
  type GitService,
  type Action,
  type Workspace,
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
  | { kind: "action"; message: string; action: Action }
  | { kind: "removeRepo"; id: string; message: string }
  | {
      kind: "deleteBranch";
      branch: string;
      force: boolean;
      message: string;
      detail?: string;
      confirmLabel?: string;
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

function overviewEquals(a: WorkspaceOverview | undefined, b: WorkspaceOverview): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}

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
  const data = signal<Workspace | undefined>(undefined);
  const history = signal(false);
  const gitVersion = signal("");
  const gitError = signal<GitError | undefined>(undefined);
  const initError = signal<GitError | undefined>(undefined);
  const workspaceError = signal<GitError | undefined>(undefined);
  const noticeError = signal<GitError | undefined>(undefined);
  const status = signal("就绪");
  const busy = signal("");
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
  const empty = signal(false);
  const blocked = signal(false);
  const conflict = signal(false);
  const raw = signal(false);
  const popup = signal("");
  const confirm = signal<ConfirmDialog | undefined>(undefined);
  const discardTarget = signal("");
  const commitMode = signal<Mode>("commit");
  let autoFilledAmendMessage: string | undefined;

  const selections = new Map<string, string[]>();
  const submission = createCommit(service, repo, (error) => noticeError.set(error));
  const chosen = submission.chosen;
  const selected = signal("");
  const draft = submission.message;
  const drafts = new Map<string, string>();

  const files = computed(() => (empty() ? [] : (data()?.files ?? [])));
  const file = computed(() => files().find((f) => pathOf(f) === selected()) ?? files()[0]);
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
  const maxLeft = computed(() => Math.max(230, Math.min(520, windowSize().width * 0.45)));
  const left = computed(() => Math.round(Math.max(230, Math.min(dragged() ?? pref().left, maxLeft()))));
  const maxLog = computed(() => Math.max(140, (windowSize().height - 100) * 0.62));
  const log = computed(() => Math.round(Math.max(140, Math.min(pref().log, maxLog()))));

  function save(change: Partial<UiPreferences>) {
    pref.set({ ...pref(), ...change });
    Storage.setItem("preferences", JSON.stringify(pref())).catch(() => status.set("偏好保存失败"));
  }

  const theme = computed(() => pref().theme);
  effect(() => setColorScheme(theme()));
  effect(() => {
    const current = selected();
    if (discardTarget() && current && current !== discardTarget()) {
      discardTarget.set("");
    }
  });

  let version = 0;
  let navigation = 0;
  let listRequest = 0;
  let disposed = false;
  const bindingEpochs = new Map<string, number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function epochOf(id: string): number {
    return bindingEpochs.get(id) ?? 0;
  }

  function bumpEpoch(id: string): number {
    const next = epochOf(id) + 1;
    bindingEpochs.set(id, next);
    return next;
  }

  function later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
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
    clearSkeletonTimer();
    clearPendingRefresh();
    watchController.dispose();
    version++;
    for (const timer of timers) clearTimeout(timer);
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
    empty.set(false);
    conflict.set(false);
    blocked.set(false);
    raw.set(false);
    confirm.set(undefined);
    discardTarget.set("");
    popup.set("");
  }

  function setHistory(next: boolean) {
    if (next && !capabilities.history) return;
    submission.cancel();
    discardTarget.set("");
    if (next !== history()) {
      transitionDirection.set(next ? 1 : -1);
    }
    history.set(next);
  }

  function setCommitMode(mode: Mode) {
    if (!capabilities.commit) return;
    if (!capabilities.demoControls) {
      if (mode === "push" && !capabilities.remoteSync) return;
      if (mode === "amend" && (overview()?.head.kind !== "branch" || !!overview()?.operation)) return;
    }
    const prevMode = commitMode();
    commitMode.set(mode);
    if (!capabilities.demoControls && prevMode === "amend" && mode !== "amend") {
      if (autoFilledAmendMessage !== undefined && draft() === autoFilledAmendMessage) {
        submission.setMessage("");
      }
      autoFilledAmendMessage = undefined;
    }
    if (!capabilities.demoControls && mode === "amend" && !draft().trim()) {
      const id = repo();
      const headCommit = overview()?.head.kind === "branch" ? overview()?.head.commit : null;
      if (id && headCommit) {
        const epoch = epochOf(id);
        void service.commitDetail(id, headCommit).then((detail) => {
          if (
            disposed ||
            !detail.ok ||
            repo() !== id ||
            epoch !== epochOf(id) ||
            commitMode() !== "amend" ||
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
      noticeError.set(listed.error);
      status.set(errorMessage(listed.error));
      return undefined;
    }
    setRepos(listed.value);
    return listed.value;
  }

  async function prefetchFirstDiff(id: string, path: string): Promise<PrefetchedDiff> {
    const promise = service.fileDiff(id, path, "headToWorktree");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raced = await Promise.race([
        promise.then((result): PrefetchedDiff => ({ ready: true, result })),
        new Promise<PrefetchedDiff>((resolve) => {
          timer = setTimeout(() => resolve({ ready: false, promise }), 260);
        }),
      ]);
      return raced;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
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

  async function fetchWorkspaceState(id: string, ticket: number, epoch: number, isRefresh: boolean) {
    if (capabilities.demoControls) {
      const [ovResult, wsResult] = await Promise.all([service.overview(id), service.read(id)]);
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
      if (!wsResult.ok) {
        clearSkeletonTimer();
        batch(() => {
          data.set(undefined);
          overview.set(undefined);
          selected.set("");
          workspaceError.set(wsResult.error);
          status.set(errorMessage(wsResult.error));
          settledRepo.set(id);
          loading.set(false);
          skeleton.set(false);
          refreshing.set(false);
        });
        return;
      }
      const previous = selections.get(id);
      const nextChosen = wsResult.value.files
        .filter((f) => (previous ? previous.includes(pathOf(f)) : f.checked))
        .map(pathOf);
      clearSkeletonTimer();
      batch(() => {
        if (!isRefresh) selected.set("");
        data.set(wsResult.value);
        overview.set(ovResult.ok ? ovResult.value : undefined);
        workspaceError.set(undefined);
        draft.set(drafts.get(id) ?? "");
        chosen.set(nextChosen);
        status.set(isRefresh ? "已刷新" : "就绪");
        settledRepo.set(id);
        loading.set(false);
        skeleton.set(false);
        refreshing.set(false);
      });
      markSynced();
      return;
    }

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
    let firstDiff: PrefetchedDiff | undefined;
    if (firstFile) {
      firstDiff = await prefetchFirstDiff(id, firstFile.path);
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
    }
    const previous = restoring ? saved?.value?.selectedPaths : (isRefresh ? chosen() : selections.get(id));
    const paths = ovResult.value.files.filter(({ path, state, eligibility }) =>
      eligibility.allowed && (previous ? previous.includes(path) :
        state.kind === "changed" && state.index !== "unchanged" && state.worktree === "unchanged"),
    ).map((file) => file.path);
    clearSkeletonTimer();
    markSynced();
    prefetchedDiff = firstFile && firstDiff
      ? { repoId: id, path: firstFile.path, comparison: "headToWorktree", entry: firstDiff }
      : undefined;
    const mustResetCommitMode =
      ovResult.value.head.kind !== "branch" || !!ovResult.value.operation;
    batch(() => {
      if (!isRefresh) selected.set("");
      overview.set(ovResult.value);
      workspaceError.set(undefined);
      if (mustResetCommitMode && commitMode() !== "commit") {
        commitMode.set("commit");
        autoFilledAmendMessage = undefined;
      }
      if (saved?.value) draft.set(saved.value.message);
      else if (!isRefresh) draft.set(drafts.get(id) ?? "");
      chosen.set(paths);
      submission.refreshed(id);
      selections.set(id, chosen());
      status.set(isRefresh ? "已刷新" : "就绪");
      settledRepo.set(id);
      loading.set(false);
      skeleton.set(false);
      refreshing.set(false);
      if (isRefresh) diffRefreshSeq.update((n) => n + 1);
    });
  }

  async function load(id: string, options?: { skipActivate?: boolean }) {
    if (!id || busy()) return;
    submission.cancel();
    void submission.flush();
    clearSkeletonTimer();
    clearPendingRefresh();
    watchController.stopImmediate();
    watchDegraded.set(undefined);
    navigation++;
    const ticket = ++version;
    const epoch = epochOf(id);
    if (repo() && (data() || selections.has(repo()))) {
      selections.set(repo(), chosen());
      drafts.set(repo(), draft());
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
    autoFilledAmendMessage = undefined;
    loading.set(true);
    refreshing.set(false);
    reset();
    noticeError.set(undefined);

    const hasContent = !workspaceError() && (!!overview() || !!data());
    if (hasContent) {
      skeleton.set(false);
      skeletonTimer = setTimeout(() => {
        if (disposed || ticket !== version || !loading()) return;
        batch(() => {
          prefetchedDiff = undefined;
          selected.set("");
          draft.set(drafts.get(id) ?? "");
          chosen.set(selections.get(id) ?? []);
          data.set(undefined);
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
        data.set(undefined);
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
          data.set(undefined);
          overview.set(undefined);
          workspaceError.set(activated.error);
          status.set(errorMessage(activated.error));
          settledRepo.set(id);
          loading.set(false);
          skeleton.set(false);
        });
        return;
      }
      void refreshRepositories();
    }
    // 激活成功后先启动文件监听再读初始概览，覆盖首次读取期间的外部修改。
    if (!capabilities.demoControls) {
      watchController.ensureWatching(id, true);
    }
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
    noticeError.set(undefined);
    if (!overview() && !data()) {
      const activated = await service.activateRepository(id);
      if (disposed || ticket !== version || epoch !== epochOf(id)) return;
      if (!activated.ok) {
        workspaceError.set(activated.error);
        status.set(errorMessage(activated.error));
        refreshing.set(false);
        return;
      }
      if (!capabilities.demoControls) {
        watchController.ensureWatching(id, true);
      }
    } else if (!capabilities.demoControls && !watchController.isActiveFor(id)) {
      watchController.ensureWatching(id, false);
    }
    await fetchWorkspaceState(id, ticket, epoch, true);
  }

  function canSilentRefresh(): boolean {
    return (
      !disposed &&
      !capabilities.demoControls &&
      windowMode() !== "background" &&
      !!repo() &&
      !busy() &&
      !loading() &&
      !refreshing() &&
      !silentInFlight() &&
      !confirm() &&
      !submission.preview() &&
      !submission.preparing() &&
      !discardTarget() &&
      !popup()
    );
  }

  function enqueueSilentRefresh(source: RefreshTriggerSource, watchEvent?: WatchEvent) {
    if (disposed || capabilities.demoControls || !repo()) return;
    if (source === "focus" && !watchEvent && !canSilentRefresh()) return;
    pendingRefresh = mergePendingRefresh(pendingRefresh, source, watchEvent);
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
    pendingRefresh = mergePendingRefresh(pendingRefresh, request.source, request.watchEvent);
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
    const blockedNow =
      windowMode() === "background" ||
      !!busy() ||
      loading() ||
      refreshing() ||
      silentInFlight() ||
      !!confirm() ||
      !!submission.preview() ||
      submission.preparing() ||
      !!discardTarget() ||
      !!popup() ||
      !repo();
    if (!blockedNow && pendingRefresh) {
      queueMicrotask(() => scheduleDrain());
    }
  });

  async function runSilentRefresh(request: PendingRefresh, startedSeq: number) {
    if (!canSilentRefresh()) {
      pendingRefresh = mergePendingRefresh(pendingRefresh, request.source, request.watchEvent);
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
      if (
        busy() ||
        loading() ||
        refreshing() ||
        !!confirm() ||
        !!submission.preview() ||
        !!submission.preparing() ||
        !!discardTarget() ||
        !!popup()
      ) {
        // 刷新返回瞬间用户刚好打开弹层或启动写操作：回填挂起事件，待交互结束后再同步。
        pendingRefresh = mergePendingRefresh(pendingRefresh, request.source, request.watchEvent);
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
        !prevOverview ||
        JSON.stringify(prevOverview.branches) !== JSON.stringify(nextOverview.branches);
      const shouldRefreshRefs =
        nextHeadKey === prevHeadKey &&
        (branchesChanged || !!request.watchEvent?.gitRefsChanged);
      const shouldRefreshDiff =
        request.source === "focus"
          ? true
          : shouldRefreshDiffForWatch(request.watchEvent, activeOverviewFile());

      if (unchanged) {
        batch(() => {
          if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
          if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
        });
        return;
      }
      const previous = restoring ? saved?.value?.selectedPaths : chosen();
      const nextChosen = nextOverview.files
        .filter(
          ({ path, state, eligibility }) =>
            eligibility.allowed &&
            (previous
              ? previous.includes(path)
              : state.kind === "changed" &&
                state.index !== "unchanged" &&
                state.worktree === "unchanged"),
        )
        .map((file) => file.path);
      const chosenChanged =
        !restoring &&
        (nextChosen.length !== chosen().length ||
          nextChosen.some((p, i) => p !== chosen()[i]));
      const mustResetCommitMode =
        nextOverview.head.kind !== "branch" || !!nextOverview.operation;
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
          selections.set(id, nextChosen);
        }
        if (mustResetCommitMode && commitMode() !== "commit") {
          commitMode.set("commit");
          autoFilledAmendMessage = undefined;
        }
        if (selected() && !nextOverview.files.some((f) => f.path === selected())) {
          selected.set("");
        }
        submission.refreshed(id);
        settledRepo.set(id);
        if (shouldRefreshDiff) diffRefreshSeq.update((n) => n + 1);
        if (shouldRefreshRefs) refsRefreshSeq.update((n) => n + 1);
      });
      if (chosenChanged) {
        submission.setSelection(nextChosen);
        void submission.flush();
        selections.set(id, nextChosen);
      }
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
    const canWatch = !capabilities.demoControls && !!id && !loading() && !workspaceError() && !!overview();
    watchController.handleWindowModeChange(nextMode, id, canWatch);
    if (prevMode === "background" && nextMode !== "background") {
      // 从后台休眠恢复可见：绕过焦点冷却，确保补刷休眠期间发生的改动。
      lastSyncedAt = 0;
      enqueueSilentRefresh("focus");
    } else if (nextMode === "active") {
      enqueueSilentRefresh("focus");
    }
  }

  function onSystemWake() {
    if (disposed || capabilities.demoControls) return;
    const id = repo();
    if (!id) return;
    if (windowMode() !== "background" && !loading() && !workspaceError() && !!overview()) {
      watchController.ensureWatching(id, true);
    }
    lastSyncedAt = 0;
    enqueueSilentRefresh("focus");
  }

  async function bootstrap() {
    if (busy()) return;
    const ticket = ++navigation;
    loading.set(true);
    skeleton.set(true);
    initError.set(undefined);
    gitError.set(undefined);
    workspaceError.set(undefined);
    noticeError.set(undefined);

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
        data.set(undefined);
        status.set(versionResult.ok ? "尚未打开仓库" : errorMessage(versionResult.error));
        loading.set(false);
        skeleton.set(false);
      });
      return;
    }
    await load(listed.value[0].id);
  }

  function switchRepo(id: string) {
    popup.set("");
    if (busy()) return;
    navigation++;
    if (id === repo()) {
      if (loading() || workspaceError()) void load(id);
      return;
    }
    void load(id);
  }

  async function openFolder(folder: string) {
    if (busy()) return;
    const ticket = ++navigation;
    popup.set("");
    noticeError.set(undefined);
    const opened = await service.openFolder(folder);
    if (disposed) return;
    if (!opened.ok) {
      if (ticket !== navigation) return;
      noticeError.set(opened.error);
      status.set(errorMessage(opened.error));
      return;
    }
    const list = await refreshRepositories();
    if (disposed || ticket !== navigation || !list?.some((r) => r.id === opened.value.id)) return;
    await load(opened.value.id, { skipActivate: true });
  }

  async function pickAndOpenFolder() {
    if (busy()) return;
    popup.set("");
    noticeError.set(undefined);
    const picked = await service.pickFolder();
    if (disposed) return;
    if (!picked.ok) {
      noticeError.set(picked.error);
      status.set(errorMessage(picked.error));
      return;
    }
    if (!picked.value) return;
    await openFolder(picked.value);
  }

  async function relocateRepository(id: string, folder: string) {
    if (busy()) return;
    popup.set("");
    noticeError.set(undefined);
    submission.cancel();
    void submission.flush();
    // 重新定位保留原 ID，推进绑定代际以丢弃重定位前发出的旧读取响应。
    bumpEpoch(id);
    if (id === repo()) {
      clearSkeletonTimer();
      clearPendingRefresh();
      await watchController.stopAndWait();
      if (disposed) return;
      version++;
      navigation++;
      batch(() => {
        prefetchedDiff = undefined;
        refreshing.set(false);
        loading.set(true);
        skeleton.set(true);
        overview.set(undefined);
        data.set(undefined);
        workspaceError.set(undefined);
      });
    }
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
        noticeError.set(relocated.error);
      }
      status.set(errorMessage(relocated.error));
      return;
    }
    bumpEpoch(id);
    selections.delete(id);
    await refreshRepositories();
    if (disposed) return;
    if (id === repo()) {
      await load(id, { skipActivate: true });
    }
    status.set("已重新定位 · " + repoName(relocated.value.root));
  }

  async function pickAndRelocate(id: string) {
    if (busy()) return;
    popup.set("");
    noticeError.set(undefined);
    const picked = await service.pickFolder();
    if (disposed) return;
    if (!picked.ok) {
      noticeError.set(picked.error);
      status.set(errorMessage(picked.error));
      return;
    }
    if (!picked.value) return;
    await relocateRepository(id, picked.value);
  }

  async function togglePin(id: string) {
    if (busy()) return;
    const entry = repos().find((item) => item.id === id);
    if (!entry) return;
    const nextPinned = !entry.pinned;
    const result = await service.setPinned(id, nextPinned);
    if (disposed) return;
    if (!result.ok) {
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    await refreshRepositories();
  }

  function requestRemoveRepository(id: string) {
    const entry = repos().find((item) => item.id === id);
    if (!entry || busy()) return;
    popup.set("");
    confirm.set({
      kind: "removeRepo",
      id,
      message: `确定从仓库列表移除「${displayName(entry)}」吗？\n${entry.path}\n仅移除记录并清理该工作树的提交草稿，不会删除磁盘文件。`,
    });
  }

  async function removeRepository(id: string) {
    if (busy()) return;
    confirm.set(undefined);
    submission.cancel();
    busy.set("remove");
    await submission.flush();
    if (repo() === id) {
      clearPendingRefresh();
      await watchController.stopAndWait();
      if (disposed) return;
    }
    const removed = await service.removeRepository(id);
    if (disposed) return;
    busy.set("");
    if (!removed.ok) {
      noticeError.set(removed.error);
      status.set(errorMessage(removed.error));
      return;
    }
    selections.delete(id);
    drafts.delete(id);
    submission.forget(id);
    bumpEpoch(id);
    repos.update((list) => list.filter((entry) => entry.id !== id));
    const nextList = (await refreshRepositories()) ?? repos();
    if (disposed) return;
    if (repo() === id) {
      version++;
      overview.set(undefined);
      data.set(undefined);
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

  function canRun(action: Action): boolean {
    switch (action.kind) {
      case "pull":
      case "push":
        return capabilities.remoteSync;
      case "create":
      case "switch":
      case "delete":
      case "merge":
      case "update":
        return capabilities.branchWrite;
      case "discard":
        return capabilities.discard;
      case "commit":
        return capabilities.demoControls && capabilities.commit;
    }
  }

  void bootstrap();

  function run(action: Action) {
    if (!canRun(action) || busy() || loading() || !data()) return;
    popup.set("");
    confirm.set(undefined);
    if ((conflict() || blocked()) && action.kind !== "discard") {
      blocked.set(true);
      return;
    }
    const id = repo();
    const conflictPath = files()[0] ? pathOf(files()[0]) : "";
    const names = {
      pull: "拉取",
      push: "推送",
      commit: action.kind === "commit" && action.mode === "push" ? "提交并推送" : "提交",
      discard: "撤销改动",
      create: "创建分支",
      switch: "切换分支",
      delete: "删除分支",
      merge: "合并",
      update: "更新并合入",
    };
    const title = names[action.kind];
    busy.set(action.kind);
    status.set("正在" + title + "…");
    later(
      async () => {
        try {
          const result = await service.execute(id, action);
          if (disposed || repo() !== id) return;
          if (!result.ok) {
            status.set(errorMessage(result.error));
            return;
          }
          const next = result.value;
          data.set(next);
          const ov = await service.overview(id);
          if (!disposed && repo() === id && ov.ok) overview.set(ov.value);
          chosen.update((list) => list.filter((p) => next.files.some((f) => pathOf(f) === p)));
          if (action.kind === "commit") draft.set("");
          if (action.kind === "discard" && action.path === conflictPath) conflict.set(false);
          status.set(title + "成功 · " + next.branch);
        } catch (e) {
          if (!disposed) status.set(e instanceof Error ? e.message : String(e));
        } finally {
          if (!disposed) busy.set("");
        }
      },
      action.kind === "pull" || action.kind === "push" ? 650 : 180,
    );
  }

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
    if (!capabilities.demoControls) {
      const target = overviewFiles().find((f) => f.path === path);
      if (!target || discardBlockReason(target)) return;
    }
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
    if (capabilities.demoControls) {
      discardTarget.set("");
      run({ kind: "discard", path });
      return;
    }
    const id = repo();
    if (!id || !overview()) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    discardTarget.set("");
    popup.set("");
    submission.cancel();
    noticeError.set(undefined);
    busy.set("discard");
    status.set("正在撤销改动 · " + path);
    const result = await service.discardFile(id, path);
    if (disposed) return;
    busy.set("");
    if (!result.ok) {
      if (repo() === id && epoch === epochOf(id) && ticket === navigation) {
        noticeError.set(result.error);
        status.set(errorMessage(result.error));
      }
      return;
    }
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    const { overview: nextOverview, refreshError } = result.value;
    if (nextOverview) {
      const allowed = new Set(
        nextOverview.files.filter((f) => f.eligibility.allowed).map((f) => f.path),
      );
      const prevChosen = chosen();
      const nextChosen = prevChosen.filter((p) => allowed.has(p));
      const chosenChanged = nextChosen.length !== prevChosen.length;
      markSynced();
      batch(() => {
        prefetchedDiff = undefined;
        overview.set(nextOverview);
        if (selected() === path) selected.set("");
        submission.refreshed(id);
        status.set("已撤销改动 · " + path);
        diffRefreshSeq.update((n) => n + 1);
      });
      if (chosenChanged) {
        submission.setSelection(nextChosen);
        void submission.flush();
        selections.set(id, nextChosen);
      }
      return;
    }
    if (refreshError) noticeError.set(refreshError);
    status.set("已撤销改动 · " + path + "（状态刷新失败，请手动刷新）");
  }

  function applyWorkspaceOverview(
    id: string,
    nextOverview: WorkspaceOverview,
    focusPath?: string,
  ) {
    const allowed = new Set(
      nextOverview.files.filter((f) => f.eligibility.allowed).map((f) => f.path),
    );
    const prevChosen = chosen();
    const nextChosen = prevChosen.filter((p) => allowed.has(p));
    const chosenChanged = nextChosen.length !== prevChosen.length;
    const mustResetCommitMode =
      nextOverview.head.kind !== "branch" || !!nextOverview.operation;
    markSynced();
    batch(() => {
      prefetchedDiff = undefined;
      overview.set(nextOverview);
      if (mustResetCommitMode && commitMode() !== "commit") {
        commitMode.set("commit");
        autoFilledAmendMessage = undefined;
      }
      if (focusPath && nextOverview.files.some((f) => f.path === focusPath)) {
        selected.set(focusPath);
      } else if (selected() && !nextOverview.files.some((f) => f.path === selected())) {
        selected.set("");
      }
      submission.refreshed(id);
      diffRefreshSeq.update((n) => n + 1);
    });
    if (chosenChanged) {
      submission.setSelection(nextChosen);
      void submission.flush();
      selections.set(id, nextChosen);
    }
  }

  function applyRemoteOverview(id: string, nextOverview: WorkspaceOverview) {
    applyWorkspaceOverview(id, nextOverview);
  }

  async function switchBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    if (capabilities.demoControls) {
      run({ kind: "switch", branch });
      return;
    }
    const id = repo();
    if (!id || !overview()) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    popup.set("");
    confirm.set(undefined);
    discardTarget.set("");
    submission.cancel();
    noticeError.set(undefined);
    busy.set("switch");
    status.set("正在切换分支 · " + branch);
    const result = await service.switchBranch(id, branch);
    if (disposed) return;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    if (!result.ok) {
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    const { overview: nextOverview, refreshError } = result.value;
    if (nextOverview) applyWorkspaceOverview(id, nextOverview);
    if (refreshError) noticeError.set(refreshError);
    status.set(
      refreshError
        ? `已切换到分支 ${branch}（状态刷新失败，请手动刷新）`
        : `已切换到分支 ${branch}`,
    );
  }

  async function createBranch(name: string): Promise<boolean> {
    if (!capabilities.branchWrite || busy() || loading() || refreshing()) return false;
    const trimmed = name.trim();
    if (capabilities.demoControls) {
      if (!trimmed) return false;
      run({ kind: "create", branch: trimmed });
      return true;
    }
    const id = repo();
    if (!id || !overview()) return false;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    confirm.set(undefined);
    discardTarget.set("");
    submission.cancel();
    noticeError.set(undefined);
    busy.set("create");
    status.set("正在新建分支 · " + (trimmed || name));
    const result = await service.createBranch(id, trimmed);
    if (disposed) return false;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return false;
    if (!result.ok) {
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return false;
    }
    popup.set("");
    const { branch: created, overview: nextOverview, refreshError } = result.value;
    if (nextOverview) applyWorkspaceOverview(id, nextOverview);
    if (refreshError) noticeError.set(refreshError);
    status.set(
      refreshError
        ? `已新建并切换到分支 ${created}（状态刷新失败，请手动刷新）`
        : `已新建并切换到分支 ${created}`,
    );
    return true;
  }

  async function runMergeBranch(branch: string, updateFirst: boolean) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    if (capabilities.demoControls) {
      run({ kind: updateFirst ? "update" : "merge", branch });
      return;
    }
    const id = repo();
    if (!id || !overview()) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    popup.set("");
    confirm.set(undefined);
    discardTarget.set("");
    submission.cancel();
    noticeError.set(undefined);
    busy.set(updateFirst ? "update" : "merge");
    status.set(updateFirst ? `正在更新 ${branch} 并合入当前分支…` : `正在合并分支 ${branch}…`);
    const result = updateFirst
      ? await service.updateAndMergeBranch(id, branch)
      : await service.mergeBranch(id, branch);
    if (disposed) return;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    if (!result.ok) {
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    const {
      targetBranch,
      currentBranch,
      conflicted,
      conflictedPaths,
      alreadyUpToDate,
      updatedTarget,
      overview: nextOverview,
      refreshError,
    } = result.value;
    if (nextOverview) {
      applyWorkspaceOverview(id, nextOverview, conflicted ? conflictedPaths[0] : undefined);
    }
    if (refreshError) noticeError.set(refreshError);
    if (conflicted) {
      const count = conflictedPaths.length || (nextOverview?.files.filter((f) => f.state.kind === "unmerged").length ?? 0);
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
    status.set(refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary);
  }

  function mergeBranch(branch: string) {
    return runMergeBranch(branch, false);
  }

  function updateAndMergeBranch(branch: string) {
    return runMergeBranch(branch, true);
  }

  function requestDeleteBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    popup.set("");
    if (capabilities.demoControls) {
      confirm.set({
        kind: "action",
        message: "确定删除分支 " + branch + " 吗？",
        action: { kind: "delete", branch },
      });
      return;
    }
    confirm.set({
      kind: "deleteBranch",
      branch,
      force: false,
      message: `确定删除本地分支 ${branch} 吗？`,
      detail: "若该分支包含尚未合并的提交，普通删除将被阻止并提示确认。",
      confirmLabel: "删除分支",
    });
  }

  async function deleteBranch(branch: string, force: boolean) {
    if (!capabilities.branchWrite || !branch || busy() || loading() || refreshing()) return;
    const id = repo();
    if (!id || !overview()) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    popup.set("");
    confirm.set(undefined);
    discardTarget.set("");
    submission.cancel();
    noticeError.set(undefined);
    busy.set("delete");
    status.set(force ? `正在强制删除分支 ${branch}…` : `正在删除分支 ${branch}…`);
    const result = await service.deleteBranch(id, branch, force);
    if (disposed) return;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    if (!result.ok) {
      if (!force && result.error.kind === "branchNotMerged") {
        status.set(result.error.reason);
        confirm.set({
          kind: "deleteBranch",
          branch,
          force: true,
          message: `分支 ${branch} 包含尚未合并的提交，确定要强制删除吗？`,
          detail: "强制删除会丢弃该分支独有的提交记录，此操作无法撤销。",
          confirmLabel: "强制删除",
        });
        return;
      }
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    const { overview: nextOverview, refreshError } = result.value;
    if (nextOverview) applyWorkspaceOverview(id, nextOverview);
    if (refreshError) noticeError.set(refreshError);
    const summary = force ? `已强制删除分支 ${branch}` : `已删除分支 ${branch}`;
    status.set(refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary);
  }

  async function syncRemote(kind: "pull" | "push") {
    if (!capabilities.remoteSync || busy() || loading() || refreshing()) return;
    if (capabilities.demoControls) {
      run({ kind });
      return;
    }
    const id = repo();
    if (!id || !overview()) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    popup.set("");
    if (kind === "pull") submission.cancel();
    noticeError.set(undefined);
    busy.set(kind);
    status.set(kind === "pull" ? "正在拉取更新…" : "正在推送提交…");

    if (kind === "pull") {
      const result = await service.pull(id);
      if (disposed) return;
      busy.set("");
      if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
      if (!result.ok) {
        noticeError.set(result.error);
        status.set(errorMessage(result.error));
        return;
      }
      const { overview: nextOverview, refreshError, updated, afterHead, branch } = result.value;
      if (nextOverview) applyRemoteOverview(id, nextOverview);
      if (refreshError) noticeError.set(refreshError);
      const summary = updated
        ? `拉取成功 · 已更新至 ${afterHead.slice(0, 7)}`
        : `已是最新 · ${branch}`;
      status.set(refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary);
      return;
    }

    const result = await service.push(id);
    if (disposed) return;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    if (!result.ok) {
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    const { overview: nextOverview, refreshError, published, remoteBranch } = result.value;
    if (nextOverview) applyRemoteOverview(id, nextOverview);
    if (refreshError) noticeError.set(refreshError);
    const summary = published
      ? `已发布分支并推送至 ${remoteBranch}`
      : `推送成功 · ${remoteBranch}`;
    status.set(refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary);
  }

  async function fetchRemote() {
    if (!capabilities.remoteSync || capabilities.demoControls || busy() || loading() || refreshing()) return;
    const id = repo();
    if (!id || !overview()) return;
    const ticket = ++navigation;
    const epoch = epochOf(id);
    noticeError.set(undefined);
    busy.set("fetch");
    status.set("正在获取远端状态…");
    const result = await service.fetch(id);
    if (disposed) return;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    if (!result.ok) {
      noticeError.set(result.error);
      status.set(errorMessage(result.error));
      return;
    }
    if (result.value.overview) applyRemoteOverview(id, result.value.overview);
    if (result.value.refreshError) noticeError.set(result.value.refreshError);
    status.set(result.value.refreshError ? "已获取远端状态（刷新概览失败）" : "已获取远端状态");
  }

  async function retryPushAfterCommit() {
    const currentReport = submission.report();
    const id = repo();
    if (!currentReport?.retryPush || !id || busy() || loading() || refreshing() || !capabilities.remoteSync) return;
    const commitId = currentReport.commitId ?? overview()?.head.commit ?? "";
    const ticket = ++navigation;
    const epoch = epochOf(id);
    noticeError.set(undefined);
    busy.set("push");
    status.set("正在重新推送提交…");
    const pushed = await service.push(id);
    if (disposed) return;
    busy.set("");
    if (repo() !== id || epoch !== epochOf(id) || ticket !== navigation) return;
    if (!pushed.ok) {
      submission.reportPushFailure(id, commitId, pushed.error);
      status.set(`本地提交已创建 (${commitId.slice(0, 7)})，推送仍失败 · ${pushed.error.reason}`);
      return;
    }
    if (pushed.value.overview) applyRemoteOverview(id, pushed.value.overview);
    submission.reportPushSuccess(
      id,
      commitId,
      pushed.value.remoteBranch,
      pushed.value.published,
      pushed.value.refreshError,
    );
    status.set(
      pushed.value.published
        ? `已提交 ${commitId.slice(0, 7)} 并发布分支至 ${pushed.value.remoteBranch}`
        : `已提交 ${commitId.slice(0, 7)} 并推送至 ${pushed.value.remoteBranch}`,
    );
  }

  async function confirmCommit() {
    const target = submission.preview();
    if (!target || target.id !== repo() || busy() || refreshing() || loading()) return;
    const ticket = ++navigation;
    const epoch = epochOf(target.id);
    busy.set("commit");
    status.set(target.mode === "amend" ? "正在追加提交" : "正在提交");
    const result = await submission.execute();
    if (disposed) return;
    busy.set("");
    status.set(submission.report()!.title);
    if (!result.ok) {
      if (result.error.kind === "versionChanged") await refresh();
      return;
    }
    const receipt = result.value;
    if (receipt.overview) {
      markSynced();
      overview.set(receipt.overview);
      diffRefreshSeq.update((n) => n + 1);
      if (receipt.verification === "matched") submission.clearSubmitted(target.id);
      else {
        const allowed = receipt.overview.files.filter(f => f.eligibility.allowed).map(f => f.path);
        chosen.set(chosen().filter(path => allowed.includes(path)));
      }
      selections.set(target.id, chosen());
      drafts.set(target.id, draft());
    }
    if (target.mode === "amend" && receipt.verification === "matched") {
      commitMode.set("commit");
      autoFilledAmendMessage = undefined;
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
      busy.set("push");
      status.set(`已提交 ${receipt.commitId.slice(0, 7)}，正在推送…`);
      const pushed = await service.push(target.id);
      if (disposed) return;
      busy.set("");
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
    if (refreshing() || busy() || history() || loading() || empty() || confirm() || popup()) return;
    if (!capabilities.demoControls) {
      if (!capabilities.commit || !overview() || workspaceError()) return;
      if (mode === "push" && !capabilities.remoteSync) return;
      if (mode === "amend" && (overview()?.head.kind !== "branch" || !!overview()?.operation)) return;
      void submission.prepare(mode).then(error => {
        if (error?.kind === "versionChanged") void refresh();
      });
      return;
    }
    const action: Action = { kind: "commit", mode, paths: chosen(), message: draft().trim() };
    if (mode === "amend") {
      confirm.set({ kind: "action", message: "追加会改写最近一次提交，确定继续吗？", action });
    } else {
      run(action);
    }
  }

  function confirmDialogAction() {
    const current = confirm();
    if (!current) return;
    if (current.kind === "action") run(current.action);
    else if (current.kind === "deleteBranch") void deleteBranch(current.branch, current.force);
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

  return {
    capabilities,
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
    data,
    history,
    setHistory,
    logState: createHistory(
      service,
      settledRepo,
      overview,
      history,
      () => data()?.commits ?? [],
      refsRefreshSeq,
    ),
    gitVersion,
    gitError,
    initError,
    workspaceError,
    noticeError,
    status,
    busy,
    loading,
    skeleton,
    refreshing,
    empty,
    blocked,
    conflict,
    raw,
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
    chosen,
    selected,
    draft,
    files,
    file,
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
    pickAndOpenFolder,
    relocateRepository,
    pickAndRelocate,
    togglePin,
    requestRemoveRepository,
    removeRepository,
    run,
    switchBranch,
    createBranch,
    mergeBranch,
    updateAndMergeBranch,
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
