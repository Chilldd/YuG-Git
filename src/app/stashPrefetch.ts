import type { GitService, ServiceResult, StashEntry } from "../contracts/git";

export function createStashPrefetch(service: GitService, lastScope: () => string) {
  let listPrefetch:
    | { repoId: string; epoch: number; promise: Promise<ServiceResult<StashEntry[]>> }
    | undefined;

  // 仓库加载时与概览并行预取暂存列表，供当前作用域首次刷新直接复用。
  function prefetchList(id: string, epoch: number) {
    if (!id || !service.capabilities.stash) {
      listPrefetch = undefined;
      return;
    }
    // 同一 repo+epoch 再次加载时 stash effect 不会重跑，避免滞留陈旧快照被后续显式刷新误消费。
    if (`${id}:${epoch}` === lastScope()) {
      listPrefetch = undefined;
      return;
    }
    const promise = service.listStashes(id);
    listPrefetch = { repoId: id, epoch, promise };
    void promise.catch(() => undefined);
  }

  function clearListPrefetch() {
    listPrefetch = undefined;
  }

  function takeListPrefetch(id: string, epoch: number): Promise<ServiceResult<StashEntry[]>> | undefined {
    const record = listPrefetch;
    listPrefetch = undefined;
    if (!record || record.repoId !== id || record.epoch !== epoch) return undefined;
    return record.promise;
  }

  return { prefetchList, clearListPrefetch, takeListPrefetch };
}
