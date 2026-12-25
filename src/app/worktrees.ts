import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import type {
  GitError,
  GitService,
  LinkedWorktree,
  RemoveWorktreeResult,
} from "../contracts/git";
import { errorMessage } from "../contracts/result";
import type { OperationKind, WriteCoordinator } from "./operations";
import type { VisualTarget } from "./visualFeedback";

export interface WorktreeStateOptions {
  service: GitService;
  repo: () => string;
  epoch?: () => number;
  visible: () => boolean;
  coordinator: WriteCoordinator;
  onOpenPath: (path: string) => Promise<void>;
  onRemoved: (result: RemoveWorktreeResult) => Promise<void>;
  onVisualChange?: (repoId: string, kind: OperationKind, targets: readonly VisualTarget[]) => void;
  onStatus: (text: string) => void;
}

export function createWorktrees(options: WorktreeStateOptions) {
  const { service, repo, visible } = options;
  const currentEpoch = options.epoch ?? (() => 0);
  const items = signal<LinkedWorktree[]>([]);
  const loading = signal(false);
  const error = signal<GitError | undefined>(undefined);
  const selectedPath = signal("");
  const creating = signal(false);
  const actionError = signal<GitError | undefined>(undefined);
  const actionNotice = signal<string | undefined>(undefined);
  const dirtyConfirm = signal<{ path: string; deleteBranch: boolean } | undefined>(undefined);

  const operation = computed(() => options.coordinator.activeOperation());
  const busy = computed(() => operation()?.kind === "worktree");
  const blocked = computed(() => !!operation());

  let requestSeq = 0;

  const selected = computed(() => {
    const list = items();
    if (!list.length) return undefined;
    const picked = selectedPath();
    return list.find((item) => item.path === picked) ?? list.find((item) => item.isCurrent) ?? list[0];
  });

  async function refresh() {
    const id = repo();
    if (!id || !service.capabilities.worktreeManage) {
      batch(() => {
        items.set([]);
        loading.set(false);
        error.set(undefined);
      });
      return;
    }
    const epoch = currentEpoch();
    const ticket = ++requestSeq;
    loading.set(true);
    error.set(undefined);
    const result = await service.listWorktrees(id);
    if (ticket !== requestSeq || repo() !== id || currentEpoch() !== epoch) return;
    if (!result.ok) {
      batch(() => {
        loading.set(false);
        error.set(result.error);
      });
      return;
    }
    batch(() => {
      loading.set(false);
      error.set(undefined);
      items.set(result.value);
      const currentPicked = selectedPath();
      if (!result.value.some((item) => item.path === currentPicked)) {
        selectedPath.set(
          result.value.find((item) => item.isCurrent)?.path ?? result.value[0]?.path ?? "",
        );
      }
    });
  }

  effect(() => {
    const id = repo();
    void currentEpoch();
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
      const willRefresh =
        untracked(visible) && !!id && untracked(repo) === id && service.capabilities.worktreeManage;
      batch(() => {
        creating.set(false);
        items.set([]);
        loading.set(willRefresh);
        error.set(undefined);
        actionError.set(undefined);
        actionNotice.set(undefined);
        dirtyConfirm.set(undefined);
        selectedPath.set("");
      });
    });
  });

  effect(() => {
    const id = repo();
    void currentEpoch();
    const isVisible = visible();
    if (!isVisible || !id || !service.capabilities.worktreeManage) return;
    let active = true;
    cleanup(() => {
      active = false;
      requestSeq++;
    });
    queueMicrotask(() => {
      if (!active) return;
      batch(() => {
        actionError.set(undefined);
        dirtyConfirm.set(undefined);
      });
      void refresh();
    });
  });

  function select(path: string) {
    batch(() => {
      selectedPath.set(path);
      creating.set(false);
      actionError.set(undefined);
      actionNotice.set(undefined);
      dirtyConfirm.set(undefined);
    });
  }

  function startCreate() {
    batch(() => {
      creating.set(true);
      actionError.set(undefined);
      actionNotice.set(undefined);
      dirtyConfirm.set(undefined);
    });
  }

  function cancelCreate() {
    batch(() => {
      creating.set(false);
      actionError.set(undefined);
    });
  }

  async function create(branchName: string, baseRef: string, targetPath: string): Promise<boolean> {
    const id = repo();
    if (!id || blocked() || !service.capabilities.worktreeManage) return false;
    const epoch = currentEpoch();
    actionError.set(undefined);
    actionNotice.set(undefined);
    const result = await options.coordinator.runWrite(
      "worktree",
      "正在创建工作树…",
      (repoId) => service.createWorktree(repoId, branchName.trim(), baseRef.trim(), targetPath.trim()),
      branchName.trim(),
    );
    if (!result) return false;
    if (repo() !== id || currentEpoch() !== epoch) return false;
    if (!result.ok) {
      actionError.set(result.error);
      options.onStatus(errorMessage(result.error));
      return false;
    }
    options.onVisualChange?.(id, "worktree", [{ type: "worktree", path: result.value.path }]);
    batch(() => {
      creating.set(false);
      selectedPath.set(result.value.path);
      items.update((prev) => {
        if (prev.some((item) => item.path === result.value.path)) {
          return prev.map((item) => (item.path === result.value.path ? result.value : item));
        }
        return [...prev, result.value];
      });
    });
    options.onStatus(`已创建工作树 · ${branchName.trim()}`);
    if (options.onOpenPath) {
      try {
        await options.onOpenPath(result.value.path);
      } catch (error) {
        if (repo() === id && currentEpoch() === epoch) await refresh();
        throw error;
      }
      if (repo() === id && currentEpoch() === epoch) await refresh();
    } else {
      await refresh();
    }
    return true;
  }

  async function remove(path: string, force: boolean, deleteBranch: boolean): Promise<boolean> {
    const id = repo();
    if (!id || blocked() || !service.capabilities.worktreeManage) return false;
    const epoch = currentEpoch();
    actionError.set(undefined);
    actionNotice.set(undefined);
    const result = await options.coordinator.runWrite(
      "worktree",
      "正在移除工作树…",
      (repoId) => service.removeWorktree(repoId, path, force, deleteBranch),
      path,
    );
    if (!result) return false;
    if (repo() !== id || currentEpoch() !== epoch) return false;
    if (!result.ok) {
      if (result.error.kind === "worktreeDirty" && !force) {
        dirtyConfirm.set({ path, deleteBranch });
      }
      actionError.set(result.error);
      options.onStatus(errorMessage(result.error));
      return false;
    }
    dirtyConfirm.set(undefined);
    options.onVisualChange?.(id, "worktree", [{ type: "worktree", path }]);
    const summaryParts: string[] = [result.value.pruned ? "已清理残留工作树记录" : "已清理工作树"];
    if (result.value.removedBranch) {
      summaryParts.push(`已安全删除分支 ${result.value.removedBranch}`);
    } else if (result.value.branchDeleteSkippedReason) {
      summaryParts.push(`未删除分支：${result.value.branchDeleteSkippedReason}`);
    }
    const summary = summaryParts.join("；");
    actionNotice.set(summary);
    options.onStatus(summary);
    const removedPromise = options.onRemoved(result.value);
    const refreshPromise = refresh();
    const [removedOutcome, refreshOutcome] = await Promise.allSettled([
      removedPromise,
      refreshPromise,
    ]);
    if (removedOutcome.status === "rejected") throw removedOutcome.reason;
    if (refreshOutcome.status === "rejected") throw refreshOutcome.reason;
    return true;
  }

  async function switchTo(path: string) {
    if (!path || blocked()) return;
    await options.onOpenPath(path);
  }

  return {
    items,
    loading,
    error,
    selected,
    selectedPath,
    creating,
    busy,
    blocked,
    actionError,
    actionNotice,
    dirtyConfirm,
    refresh,
    select,
    startCreate,
    cancelCreate,
    create,
    remove,
    switchTo,
  };
}

export type WorktreeState = ReturnType<typeof createWorktrees>;
