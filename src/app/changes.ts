import { cleanup, computed, effect, signal } from "nsh";
import type { FileStatus, GitService, ServiceResult } from "../contracts/git";
import type { Comparison, DiffContent } from "../contracts/diff";

export type PrefetchedDiff =
  | { ready: true; result: ServiceResult<DiffContent> }
  | { ready: false; promise: Promise<ServiceResult<DiffContent>> };

export type TakePrefetchedDiff = (
  repoId: string,
  path: string,
  comparison: Comparison,
) => PrefetchedDiff | undefined;

export function createPatchReader(
  service: GitService,
  repo: () => string,
  file: () => FileStatus | undefined,
  takePrefetched?: TakePrefetchedDiff,
) {
  const selection = signal<{ file: FileStatus; comparison: Comparison }>();
  const comparison = computed(() => {
    const selected = selection();
    return selected && selected.file === file() ? selected.comparison : "headToWorktree";
  });
  // 等待下一份差异时，文件、比较方式和正文必须来自同一次读取。
  const result = signal<{ file: FileStatus; comparison: Comparison; response: ServiceResult<DiffContent> }>();
  const retry = signal(0);
  let hasResult = false;
  effect(() => {
    const target = file();
    const id = repo();
    const mode = comparison();
    const retryCount = retry();
    if (!target || !id) {
      hasResult = false;
      result.set(undefined);
      return;
    }
    const prefetched = retryCount === 0 && takePrefetched ? takePrefetched(id, target.path, mode) : undefined;
    if (prefetched?.ready) {
      hasResult = true;
      result.set({ file: target, comparison: mode, response: prefetched.result });
      return;
    }
    let current = true;
    const timer = hasResult
      ? setTimeout(() => {
          if (current) {
            hasResult = false;
            result.set(undefined);
          }
        }, 120)
      : undefined;
    cleanup(() => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    });
    const request = prefetched ? prefetched.promise : service.fileDiff(id, target.path, mode);
    void request.then((response) => {
      if (timer !== undefined) clearTimeout(timer);
      if (current) {
        hasResult = true;
        result.set({ file: target, comparison: mode, response });
      }
    });
  });
  return {
    result, comparison,
    select(mode: Comparison) {
      const target = file();
      if (target) selection.set({ file: target, comparison: mode });
    },
    retry: () => retry.update((n) => n + 1),
  };
}
