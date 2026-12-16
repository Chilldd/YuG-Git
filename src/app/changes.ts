import { cleanup, computed, effect, signal } from "nsh";
import type { FileStatus, GitService, ServiceResult } from "../contracts/git";
import type { Comparison, DiffContent } from "../contracts/diff";

export function createPatchReader(service: GitService, repo: () => string, file: () => FileStatus | undefined) {
  const selection = signal<{ file: FileStatus; comparison: Comparison }>();
  const comparison = computed(() => {
    const selected = selection();
    return selected && selected.file === file() ? selected.comparison : "headToWorktree";
  });
  const result = signal<ServiceResult<DiffContent>>();
  const retry = signal(0);
  effect(() => {
    const target = file();
    const id = repo();
    const mode = comparison();
    retry();
    result.set(undefined);
    if (!target) return;
    let current = true;
    cleanup(() => { current = false; });
    void service.fileDiff(id, target.path, mode).then((response) => {
      if (current) result.set(response);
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
