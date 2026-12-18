import { cleanup, computed, effect, signal, untracked } from "nsh";
import type { FileStatus, GitService, ServiceResult } from "../contracts/git";
import { hasTextPatch, type Comparison, type DiffContent } from "../contracts/diff";

export type PrefetchedDiff =
  | { ready: true; result: ServiceResult<DiffContent> }
  | { ready: false; promise: Promise<ServiceResult<DiffContent>> };

export type TakePrefetchedDiff = (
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
  takePrefetched?: TakePrefetchedDiff,
  refreshSeq?: () => number,
) {
  const selection = signal<{ path: string; comparison: Comparison }>();
  const comparison = computed(() => {
    const selected = selection();
    const current = file();
    return selected && current && selected.path === current.path && isLayeredFile(current)
      ? selected.comparison
      : "headToWorktree";
  });
  // 等待下一份差异时，文件、比较方式和正文必须来自同一次读取。
  const result = signal<{
    repoId: string;
    file: FileStatus;
    comparison: Comparison;
    response: ServiceResult<DiffContent>;
  }>();
  const retry = signal(0);
  effect(() => {
    const target = file();
    const id = repo();
    const mode = comparison();
    const retryCount = retry();
    if (refreshSeq) refreshSeq();
    if (!target || !id) {
      result.set(undefined);
      return;
    }
    const prev = untracked(result);
    const isSameTarget = prev?.repoId === id && prev.file.path === target.path && prev.comparison === mode;
    const prefetched =
      retryCount === 0 && !isSameTarget && takePrefetched
        ? takePrefetched(id, target.path, mode)
        : undefined;
    if (prefetched?.ready) {
      result.set({ repoId: id, file: target, comparison: mode, response: prefetched.result });
      return;
    }
    // 保留同仓库的代码到下一份补丁到达，让过渡容器始终有上一帧可用。
    if (prev && !isSameTarget && (prev.repoId !== id || !prev.response.ok || !hasTextPatch(prev.response.value))) {
      result.set(undefined);
    }
    let current = true;
    cleanup(() => {
      current = false;
    });
    const request = prefetched ? prefetched.promise : service.fileDiff(id, target.path, mode);
    void request.then((response) => {
      if (!current) return;
      if (
        isSameTarget &&
        fileStatusEquals(prev.file, target) &&
        diffResponseEquals(prev.response, response)
      ) {
        return;
      }
      result.set({ repoId: id, file: target, comparison: mode, response });
    });
  });
  return {
    result, comparison,
    select(mode: Comparison) {
      const target = file();
      if (target) selection.set({ path: target.path, comparison: mode });
    },
    retry: () => retry.update((n) => n + 1),
  };
}
