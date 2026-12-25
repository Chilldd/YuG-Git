import { batch, type Signal } from "nsh";
import { repoName, type GitError, type GitService, type RepositoryEntry, type WorkspaceOverview } from "../contracts/git";
import { errorMessage } from "../contracts/result";
import type { ActiveOperation, OperationKind } from "./operations";
import type { ConfirmDialog } from "./state";

export interface RepositoryLoadOptions {
  skipActivate?: boolean;
  skipRefreshRepos?: boolean;
  reveal?: Promise<void>;
}

export interface RepositoryOpsDeps {
  service: GitService;
  isDisposed: () => boolean;
  busy: () => string;
  activeOperation: () => ActiveOperation | undefined;
  repo: Signal<string>;
  settledRepo: Signal<string>;
  repos: Signal<RepositoryEntry[]>;
  overview: Signal<WorkspaceOverview | undefined>;
  workspaceError: Signal<GitError | undefined>;
  initError: Signal<GitError | undefined>;
  gitError: Signal<GitError | undefined>;
  gitVersion: Signal<string>;
  loading: Signal<boolean>;
  skeleton: Signal<boolean>;
  refreshing: Signal<boolean>;
  popup: Signal<string>;
  confirm: Signal<ConfirmDialog | undefined>;
  selected: Signal<string>;
  chosen: Signal<string[]>;
  draft: Signal<string>;
  status: Signal<string>;
  selections: Map<string, string[]>;
  drafts: Map<string, string>;
  bumpEpoch: (id: string) => number;
  beginOperation: (
    kind: OperationKind,
    label: string,
    options?: { detail?: string; repoId?: string },
  ) => ActiveOperation | undefined;
  endOperation: (op: ActiveOperation | undefined) => void;
  setNotice: (error: GitError | undefined, retry?: { label: string; run: () => void }) => void;
  dismissNotice: () => void;
  setOperationReport: (id: string, value?: { tone: "success" | "info" | "warn" | "danger"; title: string; details?: string; refresh?: boolean }) => void;
  setRepos: (list: RepositoryEntry[]) => void;
  displayName: (entry: RepositoryEntry) => string;
  refreshRepositories: () => Promise<RepositoryEntry[] | undefined>;
  load: (id: string, options?: RepositoryLoadOptions) => Promise<void>;
  clearSkeletonTimer: () => void;
  clearPendingRefresh: () => void;
  clearPrefetchedDiff: () => void;
  watchController: { stopAndWait: () => Promise<void> };
  submission: { cancel: () => void; flush: () => Promise<void>; forget: (id: string) => void };
  counters: {
    nextNavigation: () => number;
    currentNavigation: () => number;
    bumpNavigation: () => void;
    bumpVersion: () => void;
  };
}

export function createRepositoryOps(deps: RepositoryOpsDeps) {
  const { service, repo, settledRepo, repos, overview, workspaceError, loading, skeleton, refreshing, popup, confirm, selected, chosen, draft, status } = deps;
  const disposed = deps.isDisposed;

  async function bootstrap() {
    if (deps.busy()) return;
    const ticket = deps.counters.nextNavigation();
    loading.set(true);
    skeleton.set(true);
    deps.initError.set(undefined);
    deps.gitError.set(undefined);
    workspaceError.set(undefined);
    deps.dismissNotice();

    // Git 版本探测会启动独立的外部进程，不阻塞初始化、仓库列表与首个工作区加载。
    const versionPromise = service.gitVersion().then((result) => {
      if (disposed()) return result;
      if (result.ok) deps.gitVersion.set(result.value);
      else deps.gitError.set(result.error);
      return result;
    });
    void versionPromise.catch(() => undefined);
    const initialized = await service.initialize();
    if (disposed() || ticket !== deps.counters.currentNavigation()) return;

    if (!initialized.ok) {
      deps.clearSkeletonTimer();
      deps.initError.set(initialized.error);
      status.set(errorMessage(initialized.error));
      loading.set(false);
      skeleton.set(false);
      return;
    }

    const listed = await service.repositories();
    if (disposed() || ticket !== deps.counters.currentNavigation()) return;
    if (!listed.ok) {
      deps.clearSkeletonTimer();
      deps.initError.set(listed.error);
      status.set(errorMessage(listed.error));
      loading.set(false);
      skeleton.set(false);
      return;
    }

    deps.setRepos(listed.value);
    if (!listed.value.length) {
      const versionResult = await versionPromise;
      if (disposed() || ticket !== deps.counters.currentNavigation()) return;
      deps.clearSkeletonTimer();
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
    await deps.load(listed.value[0].id, { skipRefreshRepos: true });
  }

  function switchRepo(id: string, reveal?: Promise<void>) {
    popup.set("");
    if (deps.activeOperation()?.blocksRepoSwitch) return;
    deps.counters.bumpNavigation();
    if (id === repo()) {
      if (!loading() && workspaceError()) void deps.load(id);
      return;
    }
    void deps.load(id, { reveal });
  }

  async function openFolder(folder: string, existingOp?: ActiveOperation) {
    const ownsOp = !existingOp;
    const op = existingOp ?? deps.beginOperation("openRepo", "正在打开仓库…", { detail: folder });
    if (!op) return;
    const ticket = deps.counters.nextNavigation();
    popup.set("");
    deps.dismissNotice();
    let openedId: string | undefined;
    let ended = false;
    try {
      const opened = await service.openFolder(folder);
      if (disposed()) return;
      if (!opened.ok) {
        if (ticket !== deps.counters.currentNavigation()) return;
        deps.setNotice(opened.error, { label: "重试打开", run: () => void openFolder(folder) });
        status.set(errorMessage(opened.error));
        return;
      }
      if (ticket !== deps.counters.currentNavigation()) {
        // 迟到的打开结果只同步仓库列表，不切换当前工作区。
        await deps.refreshRepositories();
        return;
      }
      openedId = opened.value.id;
      if (!disposed()) {
        deps.endOperation(op);
        ended = true;
      }
      const [reposOutcome, loadOutcome] = await Promise.allSettled([
        deps.refreshRepositories(),
        deps.load(openedId, { skipActivate: true }),
      ]);
      if (disposed()) return;
      if (reposOutcome.status === "rejected") throw reposOutcome.reason;
      if (loadOutcome.status === "rejected") throw loadOutcome.reason;
    } finally {
      if (!ended && ownsOp && !disposed()) deps.endOperation(op);
    }
  }

  async function pickAndOpenFolder() {
    const op = deps.beginOperation("openRepo", "正在选择并打开仓库…");
    if (!op) return;
    popup.set("");
    deps.dismissNotice();
    try {
      const picked = await service.pickFolder();
      if (disposed()) return;
      if (!picked.ok) {
        deps.setNotice(picked.error, { label: "重试", run: () => void pickAndOpenFolder() });
        status.set(errorMessage(picked.error));
        return;
      }
      if (!picked.value) return;
      await openFolder(picked.value, op);
    } finally {
      if (!disposed()) deps.endOperation(op);
    }
  }

  async function relocateRepository(id: string, folder: string, existingOp?: ActiveOperation) {
    const ownsOp = !existingOp;
    const op = existingOp ?? deps.beginOperation("relocate", "正在重新定位仓库…", { detail: folder, repoId: id });
    if (!op) return;
    popup.set("");
    deps.dismissNotice();
    deps.submission.cancel();
    void deps.submission.flush();
    // 重新定位保留原 ID，推进绑定代际以丢弃重定位前发出的旧读取响应。
    deps.bumpEpoch(id);
    if (id === repo()) {
      deps.clearSkeletonTimer();
      deps.clearPendingRefresh();
      await deps.watchController.stopAndWait();
      if (disposed()) {
        if (ownsOp) deps.endOperation(op);
        return;
      }
      deps.counters.bumpVersion();
      deps.counters.bumpNavigation();
      batch(() => {
        deps.clearPrefetchedDiff();
        refreshing.set(false);
        loading.set(true);
        skeleton.set(true);
        overview.set(undefined);
        workspaceError.set(undefined);
      });
    }
    let relocatedRoot: string | undefined;
    let ended = false;
    let relocatedOk = false;
    try {
      const relocated = await service.relocateRepository(id, folder);
      if (disposed()) return;
      if (!relocated.ok) {
        if (id === repo()) {
          batch(() => {
            workspaceError.set(relocated.error);
            settledRepo.set(id);
            loading.set(false);
            skeleton.set(false);
          });
        } else {
          deps.setNotice(relocated.error, {
            label: "重试重新定位",
            run: () => void relocateRepository(id, folder),
          });
        }
        status.set(errorMessage(relocated.error));
        return;
      }
      deps.bumpEpoch(id);
      deps.selections.delete(id);
      relocatedRoot = relocated.value.root;
      if (id === repo()) {
        if (!ended && !disposed()) {
          deps.endOperation(op);
          ended = true;
        }
        if (relocatedRoot) {
          await Promise.all([
            deps.refreshRepositories(),
            deps.load(id, { skipActivate: true }),
          ]);
          if (disposed()) return;
          if (repo() !== id || workspaceError()) return;
        }
      } else {
        await deps.refreshRepositories();
        if (disposed()) return;
      }
      relocatedOk = true;
    } finally {
      if (!ended && ownsOp && !disposed()) {
        deps.endOperation(op);
        ended = true;
      }
    }
    if (relocatedOk) {
      if (!ended && !disposed()) {
        deps.endOperation(op);
        ended = true;
      }
      if (relocatedRoot) {
        const summary = "已重新定位 · " + repoName(relocatedRoot);
        deps.setOperationReport(id, { tone: "success", title: summary, details: relocatedRoot });
        status.set(summary);
      }
    }
  }

  async function pickAndRelocate(id: string) {
    const op = deps.beginOperation("relocate", "正在选择新的仓库目录…", { repoId: id });
    if (!op) return;
    popup.set("");
    deps.dismissNotice();
    try {
      const picked = await service.pickFolder();
      if (disposed()) return;
      if (!picked.ok) {
        deps.setNotice(picked.error, { label: "重试", run: () => void pickAndRelocate(id) });
        status.set(errorMessage(picked.error));
        return;
      }
      if (!picked.value) return;
      await relocateRepository(id, picked.value, op);
    } finally {
      if (!disposed()) deps.endOperation(op);
    }
  }

  async function togglePin(id: string) {
    const entry = repos().find((item) => item.id === id);
    if (!entry) return;
    const op = deps.beginOperation("pin", entry.pinned ? "正在取消置顶…" : "正在置顶仓库…", { repoId: id });
    if (!op) return;
    const nextPinned = !entry.pinned;
    try {
      const result = await service.setPinned(id, nextPinned);
      if (disposed()) return;
      if (!result.ok) {
        deps.setNotice(result.error, { label: "重试", run: () => void togglePin(id) });
        status.set(errorMessage(result.error));
        return;
      }
      await deps.refreshRepositories();
    } finally {
      if (!disposed()) deps.endOperation(op);
    }
  }

  function requestRemoveRepository(id: string) {
    const entry = repos().find((item) => item.id === id);
    if (!entry || deps.busy()) return;
    popup.set("");
    deps.confirm.set({
      kind: "removeRepo",
      id,
      title: "移除仓库记录",
      message: `确定从仓库列表移除「${deps.displayName(entry)}」吗？\n${entry.path}\n仅移除记录并清理该工作树的提交草稿，不会删除磁盘文件。`,
    });
  }

  async function removeRepository(id: string) {
    const op = deps.beginOperation("remove", "正在移除仓库记录…", { repoId: id });
    if (!op) return;
    deps.confirm.set(undefined);
    deps.submission.cancel();
    let removedOk = false;
    let removedCurrentRepo = false;
    let nextTargetId: string | undefined;
    let removalNav = 0;
    let ended = false;
    try {
      await deps.submission.flush();
      if (repo() === id) {
        deps.clearPendingRefresh();
        await deps.watchController.stopAndWait();
        if (disposed()) return;
      }
      const removed = await service.removeRepository(id);
      if (disposed()) return;
      if (!removed.ok) {
        deps.setNotice(removed.error);
        status.set(errorMessage(removed.error));
        return;
      }
      removedOk = true;
      deps.selections.delete(id);
      deps.drafts.delete(id);
      deps.submission.forget(id);
      deps.setOperationReport(id);
      deps.bumpEpoch(id);
      repos.update((list) => list.filter((entry) => entry.id !== id));
      removedCurrentRepo = repo() === id;
      if (removedCurrentRepo) {
        nextTargetId = repos()[0]?.id;
        deps.counters.bumpVersion();
        removalNav = deps.counters.nextNavigation();
        batch(() => {
          overview.set(undefined);
          workspaceError.set(undefined);
          selected.set("");
          chosen.set([]);
          draft.set("");
        });
        if (!disposed()) {
          deps.endOperation(op);
          ended = true;
        }
      } else {
        await deps.refreshRepositories();
        if (disposed()) return;
      }
    } finally {
      if (!ended && !disposed()) {
        deps.endOperation(op);
        ended = true;
      }
    }
    if (disposed() || !removedOk) return;
    if (removedCurrentRepo) {
      if (nextTargetId) {
        const loadPromise = deps.load(nextTargetId);
        const expectedNav = deps.counters.currentNavigation();
        const [refreshed] = await Promise.all([
          deps.refreshRepositories(),
          loadPromise,
        ]);
        if (disposed()) return;
        if (!refreshed || deps.counters.currentNavigation() !== expectedNav) return;
        if (refreshed[0]?.id !== nextTargetId && repo() === nextTargetId) {
          if (refreshed.length) {
            await deps.load(refreshed[0].id);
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
        }
      } else {
        const refreshed = await deps.refreshRepositories();
        if (disposed()) return;
        if (deps.counters.currentNavigation() !== removalNav || repo() !== id) return;
        if (refreshed?.length) {
          await deps.load(refreshed[0].id);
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
      }
    } else {
      status.set("已从仓库列表移除");
    }
  }

  return {
    bootstrap,
    switchRepo,
    openFolder,
    pickAndOpenFolder,
    relocateRepository,
    pickAndRelocate,
    togglePin,
    requestRemoveRepository,
    removeRepository,
  };
}
