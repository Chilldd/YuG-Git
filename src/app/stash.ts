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

export interface StashStateOptions {
  service: GitService;
  open?: Signal<boolean>;
  repo: () => string;
  refsRefreshSeq: () => number;
  onOverviewUpdated: (repoId: string, overview: WorkspaceOverview) => void;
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
  const busy = signal(false);
  const feedback = signal<StashFeedback | undefined>(undefined);
  const dropTarget = signal<StashEntry | undefined>(undefined);

  let listSeq = 0;
  let detailSeq = 0;
  let diffSeq = 0;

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
    const ticket = ++listSeq;
    if (!silent) loading.set(true);
    error.set(undefined);
    const result = await service.listStashes(id);
    if (ticket !== listSeq || repo() !== id) return;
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

  // 切换仓库或引用变化时静默刷新数量角标；关闭状态下不抢占焦点或弹错误。
  effect(() => {
    const id = repo();
    void refsRefreshSeq();
    let active = true;
    cleanup(() => {
      active = false;
    });
    if (!id || !service.capabilities.stash) {
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          entries.set([]);
          selectedCommitId.set("");
          detail.set(undefined);
          selectedFileKey.set("");
          fileDiff.set(undefined);
          dropTarget.set(undefined);
          feedback.set(undefined);
        });
      });
      return;
    }
    queueMicrotask(() => {
      if (active) void refreshList(!open());
    });
  });

  // 仅在对话框打开期间按需加载选中 Stash 详情。
  effect(() => {
    if (!open()) return;
    const id = repo();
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
        if (!active || ticket !== detailSeq || repo() !== id || !open()) return;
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
          if (!active || ticket !== diffSeq || repo() !== id || !open()) return;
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
    if (!id || busy() || !service.capabilities.stash) return false;
    busy.set(true);
    feedback.set(undefined);
    const result = await service.createStash(id, message.trim() || null, includeUntracked);
    busy.set(false);
    if (repo() !== id) return false;
    if (!result.ok) {
      feedback.set({
        tone: "danger",
        title: `${result.error.operation}失败`,
        detail: result.error.reason,
      });
      options.onStatus(errorMessage(result.error));
      return false;
    }
    if (result.value.overview) options.onOverviewUpdated(id, result.value.overview);
    feedback.set({
      tone: result.value.partialWarning ? "warn" : "success",
      title: `已创建暂存 ${result.value.reference}`,
      detail: result.value.partialWarning ?? undefined,
    });
    options.onStatus(`已暂存当前改动 (${result.value.reference})`);
    await refreshList(false);
    return true;
  }

  async function applyOrPop(kind: "apply" | "pop", entry: StashEntry): Promise<boolean> {
    const id = repo();
    if (!id || busy() || !service.capabilities.stash) return false;
    busy.set(true);
    feedback.set(undefined);
    dropTarget.set(undefined);
    const result =
      kind === "apply"
        ? await service.applyStash(id, entry.reference, entry.commitId)
        : await service.popStash(id, entry.reference, entry.commitId);
    busy.set(false);
    if (repo() !== id) return false;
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
    if (result.value.overview) options.onOverviewUpdated(id, result.value.overview);
    if (result.value.conflicted) {
      feedback.set({
        tone: "danger",
        title: `${kind === "pop" ? "弹出" : "应用"} ${entry.reference} 产生冲突`,
        detail: result.value.partialWarning ?? "请在编辑器中解决冲突文件后刷新状态",
        paths: result.value.conflictedPaths,
      });
      options.onStatus(`暂存${kind === "pop" ? "弹出" : "应用"}产生冲突`);
    } else if (result.value.partialWarning) {
      feedback.set({
        tone: "warn",
        title: `${kind === "pop" ? "弹出" : "应用"} ${entry.reference} 部分完成`,
        detail: result.value.partialWarning,
      });
      options.onStatus(result.value.partialWarning);
    } else {
      const label = kind === "pop" ? `已弹出暂存 ${entry.reference}` : `已应用暂存 ${entry.reference}`;
      feedback.set({ tone: "success", title: label });
      options.onStatus(label);
    }
    await refreshList(false);
    return true;
  }

  async function confirmDrop(): Promise<boolean> {
    const target = dropTarget();
    const id = repo();
    if (!target || !id || busy() || !service.capabilities.stash) return false;
    busy.set(true);
    feedback.set(undefined);
    const result = await service.dropStash(id, target.reference, target.commitId);
    busy.set(false);
    if (repo() !== id) return false;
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
    if (result.value.overview) options.onOverviewUpdated(id, result.value.overview);
    feedback.set({ tone: "success", title: `已删除暂存 ${target.reference}` });
    options.onStatus(`已删除暂存 ${target.reference}`);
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
