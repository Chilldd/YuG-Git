import type { Comparison } from "../contracts/diff";
import type { GitService } from "../contracts/git";
import type { PrefetchedDiff } from "./changes";

export function createDiffPrefetch(service: GitService, isCurrent: (id: string, ticket: number, epoch: number) => boolean) {
  let prefetchedDiff: { repoId: string; path: string; comparison: Comparison; entry: PrefetchedDiff } | undefined;
  function startPrefetchFirstDiff(id: string, path: string, ticket: number, epoch: number) {
    const promise = service.fileDiff(id, path, "headToWorktree");
    const record: { repoId: string; path: string; comparison: Comparison; entry: PrefetchedDiff } = {
      repoId: id,
      path,
      comparison: "headToWorktree",
      entry: { ready: false, promise },
    };
    prefetchedDiff = record;
    void promise.then((result) => {
      if (!isCurrent(id, ticket, epoch)) return;
      if (prefetchedDiff === record) {
        record.entry = { ready: true, result };
      }
    });
    return promise;
  }

  function peek(
    repoId: string,
    path: string,
    comparison: Comparison,
  ): PrefetchedDiff | undefined {
    const cached = prefetchedDiff;
    if (!cached || cached.repoId !== repoId || cached.path !== path || cached.comparison !== comparison) {
      return undefined;
    }
    return cached.entry;
  }

  function take(repoId: string, path: string, comparison: Comparison) {
    const entry = peek(repoId, path, comparison);
    if (entry) prefetchedDiff = undefined;
    return entry;
  }

  return { startPrefetchFirstDiff, peek, take, clear: () => { prefetchedDiff = undefined; } };
}
