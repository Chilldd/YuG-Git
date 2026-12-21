import { batch, cleanup, computed, effect, signal, type Signal } from "nsh";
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
import type { WriteCoordinator } from "./operations";

export interface StashStateOptions {
  service: GitService;
  open?: Signal<boolean>;
  repo: () => string;
  epoch?: () => number;
  refsRefreshSeq: () => number;
  coordinator: WriteCoordinator;
  onOverviewUpdated: (repoId: string, overview: WorkspaceOverview) => void;
  onRefreshError: (repoId: string, error: GitError) => void;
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
  const detailLoading = signal(false);
  const selectedFileKey = signal("");
  const fileDiff = signal<ServiceResult<DiffContent> | undefined>(undefined);
  const fileDiffLoading = signal(false);
  const feedback = signal<StashFeedback | undefined>(undefined);
  const dropTarget = signal<StashEntry | undefined>(undefined);

  const operation = computed(() => options.coordinator.activeOperation());
  const busy = computed(() => operation()?.kind === "stash");
  const blocked = computed(() => !!operation());

  let listSeq = 0;
  let detailSeq = 0;
  let diffSeq = 0;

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

  const detailFiles = computed(() => {
    const res = detail();
    return res?.ok ? res.value.files : [];
  });

  const selectedFile = computed(() => {
    const files = detailFiles();
    if (!files.length) return undefined;
    const key = selectedFileKey();
    return files.find((item) => stashFileKey(item) === key) ?? files[0];
  });

  async function refreshList(silent = false) {
    const id = repo();
    if (!id || !service.capabilities.stash) {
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
    const result = await service.listStashes(id);
    if (ticket !== listSeq || repo() !== id || currentEpoch() !== epoch) return;
    if (!result.ok) {
      batch(() => {
        loading.set(false);
        if (!silent || open()) error.set(result.error);
      });
      return;
    }
    batch(() => {
      loading.set(false);
      error.set(undefined);
      entries.set(result.value);
      const picked = selectedCommitId();
      if (!result.value.some((item) => item.commitId === picked)) {
        selectedCommitId.set(result.value[0]?.commitId ?? "");
      }
      const pendingDrop = dropTarget();
      if (pendingDrop && !result.value.some((item) => item.commitId === pendingDrop.commitId)) {
        dropTarget.set(undefined);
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
      batch(() => {
        entries.set([]);
        loading.set(false);
        error.set(undefined);
        selectedCommitId.set("");
        detail.set(undefined);
        detailLoading.set(false);
        selectedFileKey.set("");
        fileDiff.set(undefined);
        fileDiffLoading.set(false);
        dropTarget.set(undefined);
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
      if (active) void refreshList(!open());
    });
  });

  // 仅在对话框打开期间按需加载选中 Stash 详情。
  effect(() => {
    if (!open()) return;
    const id = repo();
    const epoch = currentEpoch();
    const entry = selectedEntry();
    let active = true;
    cleanup(() => {
      active = false;
      detailSeq++;
    });
    if (!id || !entry || !service.capabilities.stash) {
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          detail.set(undefined);
          detailLoading.set(false);
          selectedFileKey.set("");
          fileDiff.set(undefined);
        });
      });
      return;
    }
    const ticket = ++detailSeq;
    queueMicrotask(() => {
      if (!active || ticket !== detailSeq) return;
      detailLoading.set(true);
      fileDiff.set(undefined);
      void service.stashDetail(id, entry.commitId).then((res) => {
        if (!active || ticket !== detailSeq || repo() !== id || currentEpoch() !== epoch || !open()) return;
        batch(() => {
          detailLoading.set(false);
          detail.set(res);
          if (res.ok) {
            const first = res.value.files[0];
            selectedFileKey.set(first ? stashFileKey(first) : "");
          } else {
            selectedFileKey.set("");
          }
        });
      });
    });
  });

  // 仅在对话框打开期间按需加载选中文件的统一 Diff。
  effect(() => {
    if (!open()) return;
    const id = repo();
    const epoch = currentEpoch();
    const entry = selectedEntry();
    const file = selectedFile();
    let active = true;
    cleanup(() => {
      active = false;
      diffSeq++;
    });
    if (!id || !entry || !file || !service.capabilities.stash) {
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          fileDiff.set(undefined);
          fileDiffLoading.set(false);
        });
      });
      return;
    }
    const ticket = ++diffSeq;
    queueMicrotask(() => {
      if (!active || ticket !== diffSeq) return;
      fileDiffLoading.set(true);
      void service
        .stashFileDiff(id, entry.commitId, file.path, file.originalPath, file.source, false)
        .then((res) => {
          if (!active || ticket !== diffSeq || repo() !== id || currentEpoch() !== epoch || !open()) return;
          batch(() => {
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
      dropTarget.set(undefined);
      open.set(true);
    });
    void refreshList(false);
  }

  function closeDialog() {
    batch(() => {
      open.set(false);
      dropTarget.set(undefined);
    });
  }

  function selectEntry(commitId: string) {
    batch(() => {
      selectedCommitId.set(commitId);
      dropTarget.set(undefined);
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
    const result = await options.coordinator.runWrite(
      "stash",
      "正在创建暂存…",
      (repoId) => service.createStash(repoId, message.trim() || null, includeUntracked),
      message.trim() || undefined,
    );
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
    await refreshList(false);
    return true;
  }

  async function applyOrPop(kind: "apply" | "pop", entry: StashEntry): Promise<boolean> {
    const id = repo();
    if (!id || blocked() || !service.capabilities.stash) return false;
    const epoch = currentEpoch();
    feedback.set(undefined);
    dropTarget.set(undefined);
    const result = await options.coordinator.runWrite(
      "stash",
      kind === "apply" ? "正在应用暂存…" : "正在弹出暂存…",
      (repoId) =>
        kind === "apply"
          ? service.applyStash(repoId, entry.reference, entry.commitId)
          : service.popStash(repoId, entry.reference, entry.commitId),
      entry.reference,
    );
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
    await refreshList(false);
    return true;
  }

  async function confirmDrop(): Promise<boolean> {
    const target = dropTarget();
    const id = repo();
    if (!target || !id || blocked() || !service.capabilities.stash) return false;
    const epoch = currentEpoch();
    feedback.set(undefined);
    const result = await options.coordinator.runWrite(
      "stash",
      "正在删除暂存…",
      (repoId) => service.dropStash(repoId, target.reference, target.commitId),
      target.reference,
    );
    if (!result) return false;
    if (repo() !== id || currentEpoch() !== epoch) return false;
    dropTarget.set(undefined);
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
    await refreshList(false);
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
    detail,
    detailLoading,
    detailFiles,
    selectedFile,
    selectedFileKey,
    fileDiff,
    fileDiffLoading,
    busy,
    blocked,
    feedback,
    dropTarget,
    openDialog,
    closeDialog,
    refreshList,
    selectEntry,
    selectFile,
    create,
    apply: (entry: StashEntry) => applyOrPop("apply", entry),
    pop: (entry: StashEntry) => applyOrPop("pop", entry),
    requestDrop: (entry: StashEntry) => dropTarget.set(entry),
    cancelDrop: () => dropTarget.set(undefined),
    confirmDrop,
  };
}

export type StashState = ReturnType<typeof createStash>;
