import type { GitService, ServiceResult } from "../contracts/git";
import type { HistoryPage } from "../contracts/history";
import type { createHistoryDetail } from "./historyDetail";

export function createHistoryPrefetch(service: GitService, visible: () => boolean,
  detail: () => ReturnType<typeof createHistoryDetail>, pageSize: number) {
  let headPrefetch:
    | {
        repoId: string;
        epoch: number;
        limit: number;
        promise: Promise<ServiceResult<HistoryPage>>;
        result?: ServiceResult<HistoryPage>;
      }
    | undefined;

  function takeHeadPrefetch(id: string, epoch: number, limit = 1): Promise<ServiceResult<HistoryPage>> | undefined {
    const record = headPrefetch;
    if (!record || record.repoId !== id || record.epoch !== epoch) return undefined;
    headPrefetch = undefined;
    return record.limit >= limit ? record.promise : undefined;
  }

  // 切仓时与概览并行读取历史首页，非历史页只取干净工作区所需的最近提交。
  function prefetchHead(id: string, epoch: number, includeHistoryPage = false) {
    if (!id || !service.capabilities.history || (visible() && !includeHistoryPage)) return;
    const limit = visible() ? pageSize : 1;
    const promise = service.history(id, null, 0, limit, "currentHead", null, null);
    const record: NonNullable<typeof headPrefetch> = { repoId: id, epoch, limit, promise };
    headPrefetch = record;
    void promise.then(
      (page) => {
        if (headPrefetch === record) record.result = page;
      },
      () => undefined,
    );
    if (limit === pageSize) {
      return promise.then((page) => {
        if (headPrefetch === record) record.result = page;
        const first = page.ok && page.value.commits[0];
        if (headPrefetch === record && visible() && first) {
          return detail().prefetchPreview(id, epoch, first.id);
        }
      });
    }
  }

  function discardHeadPrefetch(id: string, epoch: number) {
    if (headPrefetch && headPrefetch.repoId === id && headPrefetch.epoch === epoch) headPrefetch = undefined;
  }

  function clearHeadPrefetch() {
    headPrefetch = undefined;
    detail().clearPreview();
  }

  return { prefetchHead, takeHeadPrefetch, discardHeadPrefetch, clearHeadPrefetch,
    peek: () => headPrefetch, release: () => { headPrefetch = undefined; } };
}
