import { createStashPrefetch } from "./stashPrefetch";
import { batch, cleanup, computed, effect, signal, untracked, type Signal } from "nsh";
import type { DiffContent } from "../contracts/diff";
import {
  stashFileKey,
  type GitError,
  type GitService,
  type ServiceResult,
  type StashDetail,
  type StashEntry,
  type StashFileChange,
  type WorkspaceOverview,
} from "../contracts/git";
import { errorMessage } from "../contracts/result";
import { BoundedLru } from "./historyModel";
import type { OperationKind, WriteCoordinator } from "./operations";
import type { VisualTarget } from "./visualFeedback";

export interface StashStateOptions {
  service: GitService;
  open?: Signal<boolean>;
  repo: () => string;
  epoch?: () => number;
  refsRefreshSeq: () => number;
  coordinator: WriteCoordinator;
  onOverviewUpdated: (repoId: string, overview: WorkspaceOverview) => void;
  onRefreshError: (repoId: string, error: GitError) => void;
  onVisualChange?: (repoId: string, kind: OperationKind, targets: readonly VisualTarget[]) => void;
  onStatus: (text: string) => void;
}

export interface StashFeedback {
  tone: "success" | "warn" | "danger";
  title: string;
  detail?: string;
  paths?: string[];
}

export function createStash(options: StashStateOptions) {
  const { service, repo, refsRefreshSeq } = options;
  const currentEpoch = options.epoch ?? (() => 0);
  const open = options.open ?? signal(false);
  const entries = signal<StashEntry[]>([]);
  const count = computed(() => entries().length);
  const loading = signal(false);
  const error = signal<GitError | undefined>(undefined);
  const selectedCommitId = signal("");
  const detail = signal<ServiceResult<StashDetail> | undefined>(undefined);
  const detailRepo = signal("");
  const detailEpoch = signal(-1);
  const detailCommit = signal("");
  const detailLoading = signal(false);
  const selectedFileKey = signal("");
  const fileDiff = signal<ServiceResult<DiffContent> | undefined>(undefined);
  const fileDiffRepo = signal("");
  const fileDiffEpoch = signal(-1);
  const fileDiffCommit = signal("");
  const fileDiffTarget = signal("");
  const fileDiffLoading = signal(false);
  const feedback = signal<StashFeedback | undefined>(undefined);
  const confirmTarget = signal<{ kind: "pop" | "drop"; entry: StashEntry } | undefined>(undefined);
  const dropTarget = computed(() => {
    const t = confirmTarget();
    return t?.kind === "drop" ? t.entry : undefined;
  });
  const pendingAction = signal<
    { kind: "create" | "apply" | "pop" | "drop"; commitId?: string } | undefined
  >(undefined);
  const detailReloadSeq = signal(0);
  const diffReloadSeq = signal(0);
  const detailCache = new BoundedLru<StashDetail>(64);
  const diffCache = new BoundedLru<DiffContent>(64);

  const operation = computed(() => options.coordinator.activeOperation());
  const busy = computed(() => operation()?.kind === "stash");
  const creating = computed(() => busy() && pendingAction()?.kind === "create");
  const blocked = computed(() => !!operation());

  let listSeq = 0;
  let detailSeq = 0;
  let diffSeq = 0;
  const { prefetchList, clearListPrefetch, takeListPrefetch } = createStashPrefetch(service, () => lastScope);

  function reportRefreshError(id: string, value: { refreshError: GitError | null }): string | undefined {
    if (!value.refreshError) return undefined;
    options.onRefreshError(id, value.refreshError);
    return `刷新工作树概览失败：${value.refreshError.reason}`;
  }

  function combineWarnings(partialWarning: string | null, refreshWarning?: string): string | undefined {
    return [partialWarning, refreshWarning].filter(Boolean).join("；") || undefined;
  }

  const selectedEntry = computed(() => {
    const list = entries();
    if (!list.length) return undefined;
    const id = selectedCommitId();
    return list.find((item) => item.commitId === id) ?? list[0];
  });

  const activeDetail = computed<ServiceResult<StashDetail> | undefined>(() => {
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    void detailReloadSeq();
    if (!id || !commitId) return undefined;
    return detailRepo() === id && detailEpoch() === epoch && detailCommit() === commitId
      ? detail()
      : undefined;
  });

  const detailFiles = computed(() => {
    const res = activeDetail();
    return res?.ok ? res.value.files : [];
  });

  const selectedFile = computed(() => {
    const files = detailFiles();
    if (!files.length) return undefined;
    const key = selectedFileKey();
    return files.find((item) => stashFileKey(item) === key) ?? files[0];
  });

  const matchedDetailCommit = computed(() => {
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    void detailReloadSeq();
    if (!id || !commitId) return "";
    if (detailRepo() !== id || detailEpoch() !== epoch || detailCommit() !== commitId) return "";
    const res = detail();
    if (!res) return "";
    return res.ok ? commitId : `!${commitId}`;
  });

  const resolvedFileKey = computed(() => {
    const file = selectedFile();
    return file ? `${file.source}\0${file.path}\0${file.originalPath ?? ""}` : "";
  });

  const activeFileDiff = computed<ServiceResult<DiffContent> | undefined>(() => {
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    const fileKey = resolvedFileKey();
    void detailReloadSeq();
    void diffReloadSeq();
    if (!id || !commitId || !fileKey) return undefined;
    return fileDiffRepo() === id &&
      fileDiffEpoch() === epoch &&
      fileDiffCommit() === commitId &&
      fileDiffTarget() === fileKey
      ? fileDiff()
      : undefined;
  });

  function resetFileDiffState() {
    fileDiff.set(undefined);
    fileDiffRepo.set("");
    fileDiffEpoch.set(-1);
    fileDiffCommit.set("");
    fileDiffTarget.set("");
    fileDiffLoading.set(false);
  }

  async function refreshList(
    silent = false,
    usePrefetch = false,
    beforeApply?: (nextEntries: readonly StashEntry[]) => void,
  ) {
    const id = repo();
    if (!id || !service.capabilities.stash) {
      clearListPrefetch();
      batch(() => {
        entries.set([]);
        loading.set(false);
        error.set(undefined);
      });
      return;
    }
    const epoch = currentEpoch();
    const ticket = ++listSeq;
    if (!silent) loading.set(true);
    error.set(undefined);
    const prefetched = usePrefetch ? takeListPrefetch(id, epoch) : undefined;
    if (!usePrefetch) clearListPrefetch();
    const result = await (prefetched ?? service.listStashes(id));
    if (ticket !== listSeq || repo() !== id || currentEpoch() !== epoch) return;
    if (!result.ok) {
      batch(() => {
        loading.set(false);
        if (!silent || open()) error.set(result.error);
      });
      return;
    }
    batch(() => {
      beforeApply?.(result.value);
      loading.set(false);
      error.set(undefined);
      entries.set(result.value);
      const picked = selectedCommitId();
      if (!result.value.some((item) => item.commitId === picked)) {
        selectedCommitId.set(result.value[0]?.commitId ?? "");
      }
      const pendingConfirm = confirmTarget();
      if (pendingConfirm && !result.value.some((item) => item.commitId === pendingConfirm.entry.commitId)) {
        confirmTarget.set(undefined);
      }
    });
  }

  // 切换仓库、重定位代际变化或引用变化时刷新数量角标；关闭状态下不抢占焦点或弹错误。
  let lastScope = "";
  effect(() => {
    const id = repo();
    const epoch = currentEpoch();
    void refsRefreshSeq();
    const scope = id ? `${id}:${epoch}` : "";
    const scopeChanged = scope !== lastScope;
    lastScope = scope;
    let active = true;
    cleanup(() => {
      active = false;
      listSeq++;
    });
    const clearCache = () => {
      detailCache.clear();
      diffCache.clear();
      batch(() => {
        entries.set([]);
        loading.set(false);
        error.set(undefined);
        selectedCommitId.set("");
        detail.set(undefined);
        detailRepo.set("");
        detailEpoch.set(-1);
        detailCommit.set("");
        detailLoading.set(false);
        selectedFileKey.set("");
        fileDiff.set(undefined);
        fileDiffRepo.set("");
        fileDiffEpoch.set(-1);
        fileDiffCommit.set("");
        fileDiffTarget.set("");
        fileDiffLoading.set(false);
        confirmTarget.set(undefined);
        pendingAction.set(undefined);
        feedback.set(undefined);
      });
    };
    if (!id || !service.capabilities.stash) {
      queueMicrotask(() => {
        if (!active) return;
        clearCache();
      });
      return;
    }
    if (scopeChanged) {
      queueMicrotask(() => {
        if (!active) return;
        clearCache();
      });
    }
    queueMicrotask(() => {
      if (active) void refreshList(!open(), scopeChanged);
    });
  });

  // 仅在对话框打开期间按需加载选中 Stash 详情。
  effect(() => {
    if (!open()) return;
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    void detailReloadSeq();
    let active = true;
    cleanup(() => {
      active = false;
      detailSeq++;
    });
    if (!id || !commitId || !service.capabilities.stash) {
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          detail.set(undefined);
          detailRepo.set("");
          detailEpoch.set(-1);
          detailCommit.set("");
          detailLoading.set(false);
          selectedFileKey.set("");
          resetFileDiffState();
        });
      });
      return;
    }
    const alreadyLoaded = untracked(
      () =>
        detailRepo() === id &&
        detailEpoch() === epoch &&
        detailCommit() === commitId &&
        detail()?.ok === true,
    );
    if (alreadyLoaded) return;

    const cacheKey = `${id}\0${epoch}\0${commitId}`;
    const cached = detailCache.get(cacheKey);
    if (cached) {
      queueMicrotask(() => {
        if (
          !active ||
          untracked(repo) !== id ||
          untracked(currentEpoch) !== epoch ||
          untracked(selectedCommitId) !== commitId ||
          !untracked(open)
        ) {
          return;
        }
        batch(() => {
          applyDetailResult(id, epoch, commitId, { ok: true, value: cached });
        });
      });
      return;
    }

    const ticket = ++detailSeq;
    queueMicrotask(() => {
      if (!active || ticket !== detailSeq) return;
      detailLoading.set(true);
      resetFileDiffState();
      void service.stashDetail(id, commitId).then((res) => {
        if (
          !active ||
          ticket !== detailSeq ||
          untracked(repo) !== id ||
          untracked(currentEpoch) !== epoch ||
          untracked(selectedCommitId) !== commitId ||
          !untracked(open)
        ) {
          return;
        }
        batch(() => {
          if (res.ok) detailCache.set(cacheKey, res.value);
          applyDetailResult(id, epoch, commitId, res);
        });
      });
    });
  });

  function applyDetailResult(
    id: string,
    epoch: number,
    commitId: string,
    res: ServiceResult<StashDetail>,
  ) {
    const files = res.ok ? res.value.files : [];
    const picked = untracked(selectedFileKey);
    const resolved = files.find((file) => stashFileKey(file) === picked) ?? files[0];
    const nextKey = resolved ? stashFileKey(resolved) : "";
    detailLoading.set(false);
    detailRepo.set(id);
    detailEpoch.set(epoch);
    detailCommit.set(commitId);
    detail.set(res);
    selectedFileKey.set(nextKey);
    if (!res.ok || !resolved) {
      resetFileDiffState();
      return;
    }
    const scalar = `${resolved.source}\0${resolved.path}\0${resolved.originalPath ?? ""}`;
    const cacheKey = `${id}\0${epoch}\0${commitId}\0${resolved.source}\0${resolved.path}\0${resolved.originalPath ?? ""}`;
    const cachedDiff = diffCache.get(cacheKey);
    if (cachedDiff) {
      fileDiffRepo.set(id);
      fileDiffEpoch.set(epoch);
      fileDiffCommit.set(commitId);
      fileDiffTarget.set(scalar);
      fileDiffLoading.set(false);
      fileDiff.set({ ok: true, value: cachedDiff });
      return;
    }
    resetFileDiffState();
  }

  // 仅在对话框打开期间按需加载选中文件的统一 Diff。
  effect(() => {
    if (!open()) return;
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    void detailReloadSeq();
    const matched = matchedDetailCommit();
    const fileKey = resolvedFileKey();
    void diffReloadSeq();
    let active = true;
    cleanup(() => {
      active = false;
      diffSeq++;
    });
    if (
      !id ||
      !commitId ||
      !matched ||
      matched.startsWith("!") ||
      !fileKey ||
      !service.capabilities.stash
    ) {
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          fileDiff.set(undefined);
          fileDiffRepo.set("");
          fileDiffEpoch.set(-1);
          fileDiffCommit.set("");
          fileDiffTarget.set("");
          fileDiffLoading.set(false);
        });
      });
      return;
    }
    const file = untracked(() => selectedFile());
    if (!file) return;
    const alreadyLoaded = untracked(
      () =>
        fileDiffRepo() === id &&
        fileDiffEpoch() === epoch &&
        fileDiffCommit() === commitId &&
        fileDiffTarget() === fileKey &&
        fileDiff()?.ok === true,
    );
    if (alreadyLoaded) return;

    const cacheKey = `${id}\0${epoch}\0${commitId}\0${file.source}\0${file.path}\0${file.originalPath ?? ""}`;
    const cached = diffCache.get(cacheKey);
    if (cached) {
      queueMicrotask(() => {
        if (
          !active ||
          untracked(repo) !== id ||
          untracked(currentEpoch) !== epoch ||
          untracked(selectedCommitId) !== commitId ||
          untracked(resolvedFileKey) !== fileKey ||
          !untracked(open)
        ) {
          return;
        }
        batch(() => {
          fileDiffRepo.set(id);
          fileDiffEpoch.set(epoch);
          fileDiffCommit.set(commitId);
          fileDiffTarget.set(fileKey);
          fileDiffLoading.set(false);
          fileDiff.set({ ok: true, value: cached });
        });
      });
      return;
    }

    const ticket = ++diffSeq;
    queueMicrotask(() => {
      if (!active || ticket !== diffSeq) return;
      fileDiffLoading.set(true);
      void service
        .stashFileDiff(id, commitId, file.path, file.originalPath, file.source, false)
        .then((res) => {
          if (
            !active ||
            ticket !== diffSeq ||
            untracked(repo) !== id ||
            untracked(currentEpoch) !== epoch ||
            untracked(selectedCommitId) !== commitId ||
            untracked(resolvedFileKey) !== fileKey ||
            !untracked(open)
          ) {
            return;
          }
          batch(() => {
            if (res.ok) diffCache.set(cacheKey, res.value);
            fileDiffRepo.set(id);
            fileDiffEpoch.set(epoch);
            fileDiffCommit.set(commitId);
            fileDiffTarget.set(fileKey);
            fileDiffLoading.set(false);
            fileDiff.set(res);
          });
        });
    });
  });

  function openDialog() {
    if (!service.capabilities.stash || !repo()) return;
    batch(() => {
      feedback.set(undefined);
      confirmTarget.set(undefined);
      open.set(true);
    });
    void refreshList(false);
  }

  function closeDialog() {
    batch(() => {
      open.set(false);
      confirmTarget.set(undefined);
      detailLoading.set(false);
      fileDiffLoading.set(false);
    });
  }

  function selectEntry(commitId: string) {
    batch(() => {
      selectedCommitId.set(commitId);
      confirmTarget.set(undefined);
    });
  }

  function retryDetail() {
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    if (!id || !commitId) return;
    batch(() => {
      detail.set(undefined);
      detailRepo.set("");
      detailEpoch.set(-1);
      detailCommit.set("");
      detailReloadSeq.update((n) => n + 1);
    });
  }

  function retryFileDiff() {
    const id = repo();
    const epoch = currentEpoch();
    const commitId = selectedCommitId();
    const fileKey = resolvedFileKey();
    if (!id || !commitId || !fileKey) return;
    batch(() => {
      fileDiff.set(undefined);
      fileDiffRepo.set("");
      fileDiffEpoch.set(-1);
      fileDiffCommit.set("");
      fileDiffTarget.set("");
      diffReloadSeq.update((n) => n + 1);
    });
  }

  function selectFile(file: StashFileChange) {
    selectedFileKey.set(stashFileKey(file));
  }

  async function create(message: string, includeUntracked: boolean): Promise<boolean> {
    const id = repo();
    if (!id || blocked() || !service.capabilities.stash) return false;
    const epoch = currentEpoch();
    feedback.set(undefined);
    pendingAction.set({ kind: "create" });
    let result: ServiceResult<Awaited<ReturnType<typeof service.createStash>> extends ServiceResult<infer U> ? U : never> | undefined;
    try {
      result = await options.coordinator.runWrite(
        "stash",
        "正在创建暂存…",
        (repoId) => service.createStash(repoId, message.trim() || null, includeUntracked),
        message.trim() || undefined,
      );
    } finally {
      pendingAction.set(undefined);
    }
    if (!result) return false;
    if (repo() !== id || currentEpoch() !== epoch) return false;
    if (!result.ok) {
      feedback.set({
        tone: "danger",
        title: `${result.error.operation}失败`,
        detail: result.error.reason,
      });
      options.onStatus(errorMessage(result.error));
      return false;
    }
    const prevCommitIds = new Set(entries().map((item) => item.commitId));
    const refreshWarning = reportRefreshError(id, result.value);
    if (result.value.overview) options.onOverviewUpdated(id, result.value.overview);
    feedback.set({
      tone: result.value.partialWarning || refreshWarning ? "warn" : "success",
      title: `已创建暂存 ${result.value.reference}`,
      detail: combineWarnings(result.value.partialWarning, refreshWarning),
    });
    options.onStatus(
      refreshWarning
        ? `已暂存当前改动 (${result.value.reference})（状态刷新失败）`
        : `已暂存当前改动 (${result.value.reference})`,
    );
    await refreshList(false, false, (nextEntries) => {
      const created = nextEntries.find((item) => !prevCommitIds.has(item.commitId));
      if (created) {
        options.onVisualChange?.(id, "stash", [{ type: "stash", id: created.commitId }]);
      }
    });
    return true;
  }

  async function applyOrPop(kind: "apply" | "pop", entry: StashEntry): Promise<boolean> {
    const id = repo();
    if (!id || blocked() || !service.capabilities.stash) return false;
    const epoch = currentEpoch();
    feedback.set(undefined);
    pendingAction.set({ kind, commitId: entry.commitId });
    let result: ServiceResult<Awaited<ReturnType<typeof service.applyStash>> extends ServiceResult<infer U> ? U : never> | undefined;
    try {
      result = await options.coordinator.runWrite(
        "stash",
        kind === "apply" ? "正在应用暂存…" : "正在弹出暂存…",
        (repoId) =>
          kind === "apply"
            ? service.applyStash(repoId, entry.reference, entry.commitId)
            : service.popStash(repoId, entry.reference, entry.commitId),
        entry.reference,
      );
    } finally {
      pendingAction.set(undefined);
      if (kind === "pop") confirmTarget.set(undefined);
    }
    if (!result) return false;
    if (repo() !== id || currentEpoch() !== epoch) return false;
    if (!result.ok) {
      feedback.set({
        tone: "danger",
        title: `${result.error.operation}失败`,
        detail: result.error.reason,
        paths: result.error.affectedPaths.length ? result.error.affectedPaths : undefined,
      });
      options.onStatus(errorMessage(result.error));
      if (result.error.kind === "versionChanged") await refreshList(false);
      return false;
    }
    const refreshWarning = reportRefreshError(id, result.value);
    if (result.value.overview) options.onOverviewUpdated(id, result.value.overview);
    if (result.value.conflicted) {
      feedback.set({
        tone: "danger",
        title: `${kind === "pop" ? "弹出" : "应用"} ${entry.reference} 产生冲突`,
        detail: combineWarnings(
          result.value.partialWarning ?? "请在编辑器中解决冲突文件后刷新状态",
          refreshWarning,
        ),
        paths: result.value.conflictedPaths,
      });
      options.onStatus(`暂存${kind === "pop" ? "弹出" : "应用"}产生冲突`);
    } else if (result.value.partialWarning) {
      feedback.set({
        tone: "warn",
        title: `${kind === "pop" ? "弹出" : "应用"} ${entry.reference} 部分完成`,
        detail: combineWarnings(result.value.partialWarning, refreshWarning),
      });
      options.onStatus(result.value.partialWarning);
    } else {
      const label = kind === "pop" ? `已弹出暂存 ${entry.reference}` : `已应用暂存 ${entry.reference}`;
      feedback.set({
        tone: refreshWarning ? "warn" : "success",
        title: label,
        detail: refreshWarning,
      });
      options.onStatus(refreshWarning ? `${label}（状态刷新失败）` : label);
    }
    await refreshList(false, false, (nextEntries) => {
      // 仅当 pop 成功且确认该 commitId 已从真实列表消失时记录删除反馈；apply 不假设移除暂存。
      if (kind === "pop" && !result.value.conflicted && !nextEntries.some((item) => item.commitId === entry.commitId)) {
        options.onVisualChange?.(id, "stash", [{ type: "stash", id: entry.commitId }]);
      }
    });
    return true;
  }

  async function confirmDrop(): Promise<boolean> {
    const target = dropTarget();
    const id = repo();
    if (!target || !id || blocked() || !service.capabilities.stash) return false;
    const epoch = currentEpoch();
    feedback.set(undefined);
    pendingAction.set({ kind: "drop", commitId: target.commitId });
    let result: ServiceResult<Awaited<ReturnType<typeof service.dropStash>> extends ServiceResult<infer U> ? U : never> | undefined;
    try {
      result = await options.coordinator.runWrite(
        "stash",
        "正在删除暂存…",
        (repoId) => service.dropStash(repoId, target.reference, target.commitId),
        target.reference,
      );
    } finally {
      pendingAction.set(undefined);
      confirmTarget.set(undefined);
    }
    if (!result) return false;
    if (repo() !== id || currentEpoch() !== epoch) return false;
    if (!result.ok) {
      feedback.set({
        tone: "danger",
        title: `${result.error.operation}失败`,
        detail: result.error.reason,
      });
      options.onStatus(errorMessage(result.error));
      if (result.error.kind === "versionChanged") await refreshList(false);
      return false;
    }
    const refreshWarning = reportRefreshError(id, result.value);
    if (result.value.overview) options.onOverviewUpdated(id, result.value.overview);
    feedback.set({
      tone: refreshWarning ? "warn" : "success",
      title: `已删除暂存 ${target.reference}`,
      detail: refreshWarning,
    });
    options.onStatus(
      refreshWarning
        ? `已删除暂存 ${target.reference}（状态刷新失败）`
        : `已删除暂存 ${target.reference}`,
    );
    await refreshList(false, false, (nextEntries) => {
      if (!nextEntries.some((item) => item.commitId === target.commitId)) {
        options.onVisualChange?.(id, "stash", [{ type: "stash", id: target.commitId }]);
      }
    });
    return true;
  }

  return {
    open,
    entries,
    count,
    loading,
    error,
    selectedEntry,
    selectedCommitId,
    detail: activeDetail,
    detailLoading,
    detailFiles,
    selectedFile,
    selectedFileKey,
    fileDiff: activeFileDiff,
    fileDiffLoading,
    busy,
    creating,
    pendingAction,
    blocked,
    feedback,
    confirmTarget,
    dropTarget,
    openDialog,
    closeDialog,
    refreshList,
    prefetchList,
    clearListPrefetch,
    selectEntry,
    selectFile,
    retryDetail,
    retryFileDiff,
    create,
    apply: (entry: StashEntry) => applyOrPop("apply", entry),
    pop: (entry: StashEntry) => applyOrPop("pop", entry),
    requestPop: (entry: StashEntry) => confirmTarget.set({ kind: "pop", entry }),
    requestDrop: (entry: StashEntry) => confirmTarget.set({ kind: "drop", entry }),
    cancelDrop: () => confirmTarget.set(undefined),
    cancelConfirm: () => confirmTarget.set(undefined),
    confirmAction: () => {
      const target = confirmTarget();
      if (!target) return Promise.resolve(false);
      return target.kind === "drop" ? confirmDrop() : applyOrPop("pop", target.entry);
    },
    confirmDrop,
  };
}

export type StashState = ReturnType<typeof createStash>;
