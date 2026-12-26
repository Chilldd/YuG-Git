import { cleanup, computed, effect, linkedSignal, signal, untracked } from "nsh";
import type { Change, FileStatus, GitService, ServiceResult, StatusCode } from "../contracts/git";
import { hasTextPatch, type Comparison, type DiffContent } from "../contracts/diff";

export type PrefetchedDiff =
  | { ready: true; result: ServiceResult<DiffContent> }
  | { ready: false; promise: Promise<ServiceResult<DiffContent>> };

type ReadPrefetchedDiff = (
  repoId: string,
  path: string,
  comparison: Comparison,
) => PrefetchedDiff | undefined;

function isLayeredFile(file?: FileStatus): boolean {
  return (
    file?.state.kind === "changed" &&
    file.state.index !== "unchanged" &&
    file.state.worktree !== "unchanged"
  );
}

function statusOf(code: StatusCode | null): Change["status"] {
  switch (code) {
    case "added":
    case "untracked":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "copied":
      return "C";
    case "typeChanged":
      return "T";
    default:
      return "M";
  }
}

// 按当前比较范围映射 Git 真实状态，新增和删除文件据此走全宽差异视图。
function fileDiffStatus(file: FileStatus, mode: Comparison): Change["status"] {
  if (file.state.kind === "untracked") return "A";
  if (file.state.kind === "unmerged") return "M";
  const { index, worktree } = file.state;
  if (mode === "headToIndex") return statusOf(index === "unchanged" ? worktree : index);
  if (mode === "indexToWorktree") return statusOf(worktree === "unchanged" ? index : worktree);
  if (index === "added" || worktree === "added") return "A";
  if (index === "deleted" || worktree === "deleted") return "D";
  if (index === "renamed" || worktree === "renamed") return "R";
  if (index === "copied" || worktree === "copied") return "C";
  if (index === "typeChanged" || worktree === "typeChanged") return "T";
  return "M";
}

function diffResponseEquals(
  a: ServiceResult<DiffContent> | undefined,
  b: ServiceResult<DiffContent>,
): boolean {
  if (!a || a.ok !== b.ok) return false;
  if (a.ok && b.ok) {
    return (
      a.value.kind === b.value.kind &&
      a.value.text === b.value.text &&
      a.value.truncated === b.value.truncated
    );
  }
  return !a.ok && !b.ok && a.error.kind === b.error.kind && a.error.reason === b.error.reason;
}

function fileStatusEquals(a: FileStatus | undefined, b: FileStatus): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}

export function createPatchReader(
  service: GitService,
  repo: () => string,
  file: () => FileStatus | undefined,
  prefetch: { peek: ReadPrefetchedDiff; take: ReadPrefetchedDiff },
  refreshSeq?: () => number,
  visible: () => boolean = () => true,
) {
  // 概览刷新会为所有文件重建状态对象；内容未变时沿用上一份引用，避免触发无意义的差异重读。
  const currentFile = computed<FileStatus | undefined>((prev: FileStatus | undefined) => {
    const next = file();
    if (!next) return undefined;
    return prev && fileStatusEquals(prev, next) ? prev : next;
  });
  const selection = signal<{ repoId: string; path: string; comparison: Comparison }>();
  const fullContextSelection = signal<{ repoId: string; path: string; comparison: Comparison; full: boolean }>();
  const comparison = computed(() => {
    const selected = selection();
    const current = currentFile();
    return selected && current && selected.repoId === repo() && selected.path === current.path && isLayeredFile(current)
      ? selected.comparison
      : "headToWorktree";
  });
  const fullContext = computed(() => {
    const current = currentFile();
    const id = repo();
    const mode = comparison();
    const sel = fullContextSelection();
    return !!sel && !!current && sel.repoId === id && sel.path === current.path && sel.comparison === mode && sel.full;
  });
  const status = computed<Change["status"]>(() => {
    const current = currentFile();
    return current ? fileDiffStatus(current, comparison()) : "M";
  });
  const layered = computed(() => isLayeredFile(currentFile()));
  const largeDiff = linkedSignal(() => {
    repo(); currentFile()?.path; comparison();
    return false;
  });
  // 仅切仓时重置预览。首份差异已就绪时，与仓库和文件列表在同一批更新中展示。
  // 同仓库换文件仍保留上一份正文，预读请求统一由下方读取逻辑消费。
  const result = linkedSignal<{
    repoId: string;
    file: FileStatus;
    comparison: Comparison;
    status: Change["status"];
    fullContext: boolean;
    large?: boolean;
    response: ServiceResult<DiffContent>;
  } | undefined>(() => {
    const id = repo();
    return untracked(() => {
      const target = currentFile();
      if (!id || !target || fullContext() || largeDiff() || !visible()) return undefined;
      const mode = comparison();
      const entry = prefetch.peek(id, target.path, mode);
      if (!entry?.ready) return undefined;
      return {
        repoId: id, file: target, comparison: mode, status: fileDiffStatus(target, mode),
        fullContext: false, response: entry.result,
      };
    });
  });
  const retry = signal(0);
  let lastRetry = 0;
  effect(() => {
    const target = currentFile();
    const id = repo();
    const mode = comparison();
    const full = fullContext();
    const large = largeDiff();
    const retryCount = retry();
    if (refreshSeq) refreshSeq();
    let current = true;
    cleanup(() => {
      current = false;
    });
    if (!target || !id || !visible()) {
      // 页签隐藏时停止读取。只保留同仓库、同一文件的有效预览，返回时仍重新读取。
      const last = untracked(result);
      if (target && id && last?.repoId === id && last.response.ok &&
          fileStatusEquals(last.file, target) && last.comparison === mode && last.fullContext === full && !!last.large === large) return;
      queueMicrotask(() => {
        if (current) result.set(undefined);
      });
      return;
    }
    const isRetry = retryCount !== lastRetry;
    lastRetry = retryCount;
    const prev = untracked(result);
    const isSameTarget =
      prev?.repoId === id &&
      prev.file.path === target.path &&
      prev.comparison === mode &&
      prev.fullContext === full && !!prev.large === large;
    const prefetched = !isRetry && !full && !large ? prefetch.take(id, target.path, mode) : undefined;
    if (prefetched?.ready) {
      if (isSameTarget && prev.file === target && prev.response === prefetched.result) return;
      queueMicrotask(() => {
        if (!current) return;
        result.set({
          repoId: id,
          file: target,
          comparison: mode,
          status: fileDiffStatus(target, mode),
          fullContext: false,
          response: prefetched.result,
        });
      });
      return;
    }
    // 保留同仓库的代码到下一份补丁到达，让过渡容器始终有上一帧可用。
    if (prev && !isSameTarget && (prev.repoId !== id || !prev.response.ok || !hasTextPatch(prev.response.value))) {
      queueMicrotask(() => {
        if (current) result.set(undefined);
      });
    }
    const request = prefetched
      ? prefetched.promise
      : large && service.fileDiffForPreview
        ? service.fileDiffForPreview(id, target.path, mode, full, true)
        : service.fileDiff(id, target.path, mode, full);
    void request.then((response) => {
      if (!current) return;
      if (
        isSameTarget &&
        fileStatusEquals(prev.file, target) &&
        diffResponseEquals(prev.response, response)
      ) {
        return;
      }
      result.set({
        repoId: id,
        file: target,
        comparison: mode,
        status: fileDiffStatus(target, mode),
        fullContext: full,
        large,
        response,
      });
    });
  });
  return {
    result,
    comparison,
    status,
    layered,
    fullContext,
    largeDiff,
    canLoadLarge: !!service.fileDiffForPreview,
    toggleLargeDiff: () => largeDiff.set(!largeDiff()),
    select(mode: Comparison) {
      const target = currentFile();
      if (target) selection.set({ repoId: repo(), path: target.path, comparison: mode });
    },
    setFullContext(full: boolean) {
      const target = currentFile();
      const id = repo();
      if (!target || !id) return;
      fullContextSelection.set({ repoId: id, path: target.path, comparison: comparison(), full });
    },
    toggleFullContext() {
      const target = currentFile();
      const id = repo();
      if (!target || !id) return;
      fullContextSelection.set({
        repoId: id,
        path: target.path,
        comparison: comparison(),
        full: !fullContext(),
      });
    },
    retry: () => retry.update((n) => n + 1),
  };
}
