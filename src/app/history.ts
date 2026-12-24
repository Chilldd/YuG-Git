import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import type { GitError, GitService, HistoryScope, ServiceResult, WorkspaceOverview } from "../contracts/git";
import type { Commit, HistoryPage, Summary } from "../contracts/history";
import { createHistoryDetail } from "./historyDetail";
import { CommitRowStore, SEARCH_DEBOUNCE_MS, commitRows } from "./historyModel";

const PAGE_SIZE = 50;

export function createHistory(
  service: GitService,
  repo: () => string,
  overview: () => WorkspaceOverview | undefined,
  visible: () => boolean,
  refsRefreshSeq?: () => number,
  epoch?: () => number,
) {
  const currentEpoch = epoch ?? (() => 0);
  const query = signal("");
  const debouncedQuery = signal("");
  const scope = signal<HistoryScope>("currentHead");
  const branch = signal<string | null>(null);
  const all = computed(() => scope() === "allBranches");
  const sha = signal("");
  const path = signal("");
  const selectedParent = signal<string | null>(null);
  const rowStore = new CommitRowStore();
  const commitList = signal<Commit[]>([]);
  const summariesRepo = signal("");
  const summariesEpoch = signal(-1);
  const scanTruncated = signal(false);
  const pageError = signal<GitError | undefined>(undefined);
  const errorOwner = signal<{ repoId: string; epoch: number } | undefined>(undefined);
  const pending = signal(false);
  const next = signal<number | null>(null);
  const start = signal<string | null>(null);
  const headKey = computed(() => {
    const ov = overview();
    if (!ov) return "";
    return `${ov.head.kind}:${ov.head.branch ?? ""}:${ov.head.commit ?? ""}`;
  });
  let generation = 0;
  let switchSeq = 0;
  let loadedQueryKey = "";
  let lastRepo = "";
  let lastHeadKey = "";
  let lastEpoch: number | undefined;
  let lastFailedPage: {
    repoId: string;
    epoch: number;
    base: string | null;
    offset: number;
    replace: boolean;
    scope: HistoryScope;
    branch: string | null;
    query: string | null;
  } | undefined;

  let resetDetailForEpoch: (clearCache?: boolean) => void = () => {};
  let clearDetailCache = () => {};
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
    const limit = visible() ? PAGE_SIZE : 1;
    const promise = service.history(id, null, 0, limit, "currentHead", null, null);
    const record: NonNullable<typeof headPrefetch> = { repoId: id, epoch, limit, promise };
    headPrefetch = record;
    void promise.then(
      (page) => {
        if (headPrefetch === record) record.result = page;
      },
      () => undefined,
    );
    if (limit === PAGE_SIZE) {
      return promise.then((page) => {
        if (headPrefetch === record) record.result = page;
        const first = page.ok && page.value.commits[0];
        if (headPrefetch === record && visible() && first) {
          return detailState.prefetchPreview(id, epoch, first.id);
        }
      });
    }
  }

  // 在同一次切仓 batch() 内同步落盘已预读的历史首页、首条提交详情与首份差异，避免拆建闪烁。
  function commitPrefetched(
    id: string,
    reqEpoch: number,
    head: string,
    headCommit: string | null = null,
  ): boolean {
    if (!visible() || !id || !head) return false;
    const record = headPrefetch;
    if (
      !record ||
      record.repoId !== id ||
      record.epoch !== reqEpoch ||
      record.limit < PAGE_SIZE ||
      !record.result?.ok
    ) {
      return false;
    }
    const page = record.result.value;
    const expectedHead = headCommit ?? "";
    const prefetchedFirst = page.commits[0]?.id ?? "";
    if (prefetchedFirst !== expectedHead) {
      headPrefetch = undefined;
      detailState.clearPreview();
      return false;
    }
    headPrefetch = undefined;
    const queryKey = `${id}\0${reqEpoch}\0${head}\0currentHead\0\0`;
    switchSeq++;
    generation++;
    lastRepo = id;
    lastEpoch = reqEpoch;
    lastHeadKey = head;
    loadedQueryKey = queryKey;
    lastFailedPage = undefined;
    if (refsRefreshSeq) lastRefsSeq = untracked(refsRefreshSeq);

    pending.set(false);
    pageError.set(undefined);
    errorOwner.set(undefined);
    query.set("");
    debouncedQuery.set("");
    scope.set("currentHead");
    branch.set(null);
    start.set(page.startCommit ?? null);
    next.set(page.nextOffset ?? null);
    scanTruncated.set(!!page.scanTruncated);
    summariesRepo.set(id);
    summariesEpoch.set(reqEpoch);
    sha.set("");
    path.set("");
    selectedParent.set(null);
    commitList.set(rowStore.replace(page.commits));
    const firstSha = page.commits[0]?.id ?? "";
    lastSelectedCommit = firstSha;
    detailState.commitPrefetchedDetail(id, reqEpoch, firstSha);
    return true;
  }

  function discardHeadPrefetch(id: string, epoch: number) {
    if (headPrefetch && headPrefetch.repoId === id && headPrefetch.epoch === epoch) headPrefetch = undefined;
  }

  function clearHeadPrefetch() {
    headPrefetch = undefined;
    detailState.clearPreview();
  }

  const listOwned = computed(() => {
    const id = repo();
    return !!id && summariesRepo() === id && summariesEpoch() === currentEpoch();
  });
  const activePageError = computed(() => {
    const owner = errorOwner();
    const id = repo();
    return owner && !!id && owner.repoId === id && owner.epoch === currentEpoch()
      ? pageError()
      : undefined;
  });
  const activeScanTruncated = computed(() => (listOwned() ? scanTruncated() : false));
  const activeStart = computed(() => (listOwned() ? start() : null));
  const activeNext = computed(() => (listOwned() ? next() : null));

  // 220ms 搜索防抖；清空输入时通过微任务立即生效。
  effect(() => {
    const raw = query();
    const trimmed = raw.trim();
    if (!trimmed) {
      let active = true;
      cleanup(() => {
        active = false;
      });
      queueMicrotask(() => {
        if (active && untracked(debouncedQuery) !== "") debouncedQuery.set("");
      });
      return;
    }
    const timer = setTimeout(() => {
      debouncedQuery.set(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    cleanup(() => clearTimeout(timer));
  });

  function scheduleStateClear(resetFilters: boolean, clearCache = true) {
    generation++;
    loadedQueryKey = "";
    lastFailedPage = undefined;
    resetDetailForEpoch(clearCache);
    const seq = ++switchSeq;
    queueMicrotask(() => {
      if (seq !== switchSeq) return;
      batch(() => {
        commitList.set(rowStore.clear());
        summariesRepo.set("");
        summariesEpoch.set(-1);
        scanTruncated.set(false);
        pageError.set(undefined);
        errorOwner.set(undefined);
        pending.set(false);
        start.set(null);
        next.set(null);
        sha.set("");
        path.set("");
        selectedParent.set(null);
        if (resetFilters) {
          query.set("");
          debouncedQuery.set("");
          scope.set("currentHead");
          branch.set(null);
        }
      });
    });
  }

  function syncRepoEpoch(id: string, current: number, head: string) {
    if (!id) {
      if (lastRepo !== "") {
        lastRepo = "";
        lastEpoch = undefined;
        lastHeadKey = "";
        scheduleStateClear(true);
      }
      return;
    }
    const repoChanged = lastRepo !== "" && lastRepo !== id;
    const epochChanged = lastEpoch !== undefined && lastEpoch !== current;
    const headChanged =
      !repoChanged && !epochChanged && lastHeadKey !== "" && head !== "" && lastHeadKey !== head;
    lastRepo = id;
    lastEpoch = current;
    if (repoChanged || epochChanged) {
      lastHeadKey = head;
      scheduleStateClear(repoChanged, epochChanged);
      return;
    }
    if (headChanged) {
      lastHeadKey = head;
      queueMicrotask(() => {
        batch(() => {
          query.set("");
          debouncedQuery.set("");
        });
      });
    } else if (head) {
      lastHeadKey = head;
    }
  }

  // 切换仓库或绑定代际变化时，无论历史页是否可见都立即隔离列表、选中、详情与失败页状态；
  // 同仓库 HEAD 变化仅重置搜索词，保留同仓 480ms 防闪烁窗口。
  effect(() => {
    syncRepoEpoch(repo(), currentEpoch(), headKey());
  });

  function setScope(nextScope: HistoryScope, nextBranch: string | null = null) {
    batch(() => {
      scope.set(nextScope);
      branch.set(nextScope === "branch" ? nextBranch : null);
    });
  }

  async function fetchPage(
    id: string,
    reqEpoch: number,
    base: string | null,
    offset: number,
    ticket: number,
    replace = false,
    clearTimer?: ReturnType<typeof setTimeout>,
    queryKey?: string,
    reqScope: HistoryScope = untracked(scope),
    reqBranch: string | null = untracked(branch),
    reqQuery: string | null = untracked(debouncedQuery).trim() || null,
  ) {
    pending.set(true);
    pageError.set(undefined);
    errorOwner.set(undefined);
    // 切仓时预读的是当前分支未筛选的首页，翻页和搜索不能复用。
    const firstPage = takeHeadPrefetch(id, reqEpoch, PAGE_SIZE);
    const prefetched = base === null && offset === 0 && reqScope === "currentHead" && !reqQuery
      ? firstPage
      : undefined;
    const response = await (prefetched ?? service.history(
      id, base, offset, PAGE_SIZE, reqScope, reqScope === "branch" ? reqBranch : null, reqQuery,
    ));
    if (clearTimer !== undefined) clearTimeout(clearTimer);
    if (ticket !== generation || untracked(repo) !== id || untracked(currentEpoch) !== reqEpoch) {
      return;
    }
    if (!response.ok) {
      lastFailedPage = {
        repoId: id,
        epoch: reqEpoch,
        base,
        offset,
        replace,
        scope: reqScope,
        branch: reqBranch,
        query: reqQuery,
      };
      if (replace) loadedQueryKey = "";
      batch(() => {
        pending.set(false);
        pageError.set(response.error);
        errorOwner.set({ repoId: id, epoch: reqEpoch });
        if (replace) {
          commitList.set(rowStore.clear());
          summariesRepo.set("");
          summariesEpoch.set(-1);
          scanTruncated.set(false);
          start.set(null);
          next.set(null);
          sha.set("");
          path.set("");
          selectedParent.set(null);
        }
      });
      return;
    }
    const page = response.value;
    lastFailedPage = undefined;
    if (replace && queryKey) {
      loadedQueryKey = queryKey;
      if (refsRefreshSeq) lastRefsSeq = untracked(refsRefreshSeq);
    }
    batch(() => {
      pending.set(false);
      pageError.set(undefined);
      errorOwner.set(undefined);
      start.set(page.startCommit ?? null);
      next.set(page.nextOffset ?? null);
      scanTruncated.set(!!page.scanTruncated);
      summariesRepo.set(id);
      summariesEpoch.set(reqEpoch);
      if (replace) {
        sha.set("");
        path.set("");
        selectedParent.set(null);
        commitList.set(rowStore.replace(page.commits));
      } else {
        commitList.set(rowStore.append(page.commits));
      }
    });
  }

  effect(() => {
    if (!visible()) return;
    const head = headKey();
    const id = repo();
    const current = currentEpoch();
    syncRepoEpoch(id, current, head);
    const currentScope = scope();
    const currentBranch = currentScope === "branch" ? branch() : null;
    const currentQuery = debouncedQuery().trim();
    if (!head || !id) return;
    const queryKey = `${id}\0${current}\0${head}\0${currentScope}\0${currentBranch ?? ""}\0${currentQuery}`;
    if (loadedQueryKey === queryKey) return;
    const ticket = ++generation;
    const hadSameRepoItems = untracked(
      () => commitList().length > 0 && summariesRepo() === id && summariesEpoch() === current,
    );
    const clearTimer = hadSameRepoItems
      ? setTimeout(() => {
          if (ticket !== generation) return;
          batch(() => {
            commitList.set(rowStore.clear());
            summariesRepo.set("");
            summariesEpoch.set(-1);
            scanTruncated.set(false);
            start.set(null);
            next.set(null);
            sha.set("");
            path.set("");
            selectedParent.set(null);
          });
        }, 480)
      : undefined;
    cleanup(() => {
      generation++;
      if (clearTimer !== undefined) clearTimeout(clearTimer);
      queueMicrotask(() => {
        if (untracked(pending)) pending.set(false);
      });
    });
    queueMicrotask(() => {
      if (
        ticket !== generation ||
        untracked(repo) !== id ||
        untracked(currentEpoch) !== current ||
        untracked(scope) !== currentScope ||
        (currentScope === "branch" ? untracked(branch) : null) !== currentBranch ||
        untracked(debouncedQuery).trim() !== currentQuery
      ) {
        return;
      }
      if (!hadSameRepoItems) {
        batch(() => {
          commitList.set(rowStore.clear());
          summariesRepo.set("");
          summariesEpoch.set(-1);
          scanTruncated.set(false);
          start.set(null);
          next.set(null);
          sha.set("");
          path.set("");
          selectedParent.set(null);
        });
      }
      void fetchPage(
        id,
        current,
        null,
        0,
        ticket,
        true,
        clearTimer,
        queryKey,
        currentScope,
        currentBranch,
        currentQuery || null,
      );
    });
  });

  // HEAD 未变但分支/标签/远端引用变化时，清理提交详情中的旧 refs 缓存并温和刷新列表。
  let lastRefsSeq = 0;
  effect(() => {
    const seq = refsRefreshSeq ? refsRefreshSeq() : 0;
    const isPending = pending();
    if (seq === 0 || seq === lastRefsSeq) return;
    clearDetailCache();
    if (!visible() || !headKey()) return;
    if (isPending) return;
    const id = repo();
    const current = currentEpoch();
    if (!id) return;
    const loadedCount = untracked(() =>
      summariesRepo() === id && summariesEpoch() === current ? commitList().length : 0,
    );
    if (loadedCount === 0) {
      lastRefsSeq = seq;
      return;
    }
    const ticket = generation;
    const limit = Math.min(200, Math.max(50, loadedCount));
    const currentScope = untracked(scope);
    const currentBranch = currentScope === "branch" ? untracked(branch) : null;
    const currentQuery = untracked(debouncedQuery).trim() || null;
    let active = true;
    cleanup(() => {
      active = false;
    });
    void service
      .history(id, null, 0, limit, currentScope, currentBranch, currentQuery)
      .then((response) => {
        if (
          !active ||
          ticket !== generation ||
          untracked(repo) !== id ||
          untracked(currentEpoch) !== current ||
          !response.ok
        ) {
          return;
        }
        lastRefsSeq = seq;
        const page = response.value;
        if (rowStore.length > limit) {
          // 已加载超过 200 条时仅就地更新可见前缀的 branches/tags，绝不截断较旧记录或丢失选中。
          commitList.set(rowStore.updateRefsPrefix(page.commits));
          return;
        }
        const currentSha = untracked(sha);
        const keepSha = currentSha && page.commits.some((item) => item.id === currentSha);
        batch(() => {
          start.set(page.startCommit ?? null);
          next.set(page.nextOffset ?? null);
          scanTruncated.set(!!page.scanTruncated);
          summariesRepo.set(id);
          summariesEpoch.set(current);
          commitList.set(rowStore.replace(page.commits));
          if (currentSha && !keepSha) {
            sha.set("");
            path.set("");
            selectedParent.set(null);
          }
        });
      });
  });

  function more() {
    const currentErr = activePageError();
    if (pending() || (activeNext() === null && !currentErr)) return;
    const id = repo();
    const current = currentEpoch();
    const head = headKey();
    if (!id || !head) return;
    const currentScope = scope();
    const currentBranch = currentScope === "branch" ? branch() : null;
    const currentQuery = debouncedQuery().trim() || null;
    const queryKey = `${id}\0${current}\0${head}\0${currentScope}\0${currentBranch ?? ""}\0${currentQuery ?? ""}`;
    if (
      currentErr &&
      lastFailedPage &&
      lastFailedPage.repoId === id &&
      lastFailedPage.epoch === current
    ) {
      const { base, offset, replace, scope: s, branch: b, query: q } = lastFailedPage;
      void fetchPage(id, current, base, offset, generation, replace, undefined, queryKey, s, b, q);
      return;
    }
    if (currentErr) return;
    void fetchPage(
      id,
      current,
      activeStart(),
      activeNext() ?? 0,
      generation,
      false,
      undefined,
      queryKey,
      currentScope,
      currentBranch,
      currentQuery,
    );
  }

  const commits = computed(() => (listOwned() ? commitList() : []));
  const current = computed(() => {
    const list = commits();
    if (!list.length) return undefined;
    const id = sha();
    return (id ? rowStore.getRow(id) : undefined) ?? list[0];
  });
  const selectedId = computed(() => current()?.fullSha);
  const currentSummary = computed(() => {
    const list = commits();
    if (!list.length) return undefined;
    const id = selectedId();
    return id ? rowStore.getSummary(id) : undefined;
  });

  // 切换提交时重置所选父提交。
  let lastSelectedCommit = "";
  effect(() => {
    const id = selectedId() ?? "";
    if (id !== lastSelectedCommit) {
      lastSelectedCommit = id;
      queueMicrotask(() => {
        if ((untracked(selectedId) ?? "") === id && untracked(selectedParent) !== null) {
          selectedParent.set(null);
        }
      });
    }
  });

  const activeParent = computed(() => {
    const commit = current();
    const picked = selectedParent();
    if (!commit || !picked) return null;
    return commit.parents.includes(picked) ? picked : null;
  });

  const detailState = createHistoryDetail({
    service,
    repo,
    headKey,
    visible,
    currentEpoch,
    selectedId,
    currentSummary,
    activeParent,
    pending,
    path,
  });
  resetDetailForEpoch = detailState.resetForEpoch;
  clearDetailCache = detailState.clearDetailCache;

  const headSummaryFetched = signal<
    { repoId: string; epoch: number; commit: string; summary: Summary } | undefined
  >(undefined);
  const headCommitRow = computed(() => {
    const headId = overview()?.head.commit;
    if (!headId) return undefined;
    const list = commits();
    if (list.length) {
      const row = rowStore.getRow(headId);
      if (row) return row;
    }
    const id = repo();
    const current = currentEpoch();
    const fetched = headSummaryFetched();
    if (fetched && fetched.repoId === id && fetched.epoch === current && fetched.commit === headId) {
      return commitRows([fetched.summary])[0];
    }
    return undefined;
  });

  let headSummarySeq = 0;
  // 干净工作区在改动页也要展示最近提交摘要，无需先打开历史页；切到历史页后由列表加载接管。
  effect(() => {
    const isVisible = visible();
    const ov = overview();
    const id = repo();
    const current = currentEpoch();
    const head = ov?.head.commit ?? "";
    const clean = !!ov && ov.isClean && ov.files.length === 0;
    if (isVisible && headPrefetch?.limit === PAGE_SIZE) return;
    if (isVisible || !id || !head || !clean || !service.capabilities.history) {
      if (id) untracked(() => discardHeadPrefetch(id, current));
      return;
    }
    const cached = untracked(() => {
      const fetched = headSummaryFetched();
      return !!fetched && fetched.repoId === id && fetched.epoch === current && fetched.commit === head;
    });
    if (cached || untracked(() => commits().length > 0 && !!rowStore.getRow(head))) {
      untracked(() => discardHeadPrefetch(id, current));
      return;
    }
    const seq = ++headSummarySeq;
    let active = true;
    cleanup(() => {
      active = false;
    });
    const applyResponse = (response: ServiceResult<HistoryPage>) => {
      if (!active || seq !== headSummarySeq) return;
      if (untracked(repo) !== id || untracked(currentEpoch) !== current) return;
      if (!response.ok) return;
      const item = response.value.commits[0];
      if (!item || item.id !== head) return;
      headSummaryFetched.set({ repoId: id, epoch: current, commit: head, summary: item });
    };
    const prefetched = untracked(() => takeHeadPrefetch(id, current));
    if (prefetched) {
      void prefetched.then((response) => {
        if (!active || seq !== headSummarySeq) return;
        if (untracked(repo) !== id || untracked(currentEpoch) !== current) return;
        if (response.ok) {
          const item = response.value.commits[0];
          if (item && item.id === head) {
            headSummaryFetched.set({ repoId: id, epoch: current, commit: head, summary: item });
            return;
          }
          if (!item) return;
        }
        // 预取期间 HEAD 已变化时补读一次，保持与按概览 HEAD 查询一致的语义。
        void service.history(id, null, 0, 1, "currentHead", null, null).then(applyResponse);
      });
    } else {
      void service.history(id, null, 0, 1, "currentHead", null, null).then(applyResponse);
    }
  });

  return {
    query,
    scope,
    branch,
    setScope,
    all,
    sha,
    path,
    selectedParent,
    selectParent: (parentId: string | null) => selectedParent.set(parentId),
    commits,
    current,
    currentSummary,
    commitSummary: (id: string) => rowStore.getSummary(id),
    headCommitRow,
    ...detailState,
    pending,
    start: activeStart,
    next: activeNext,
    scanTruncated: activeScanTruncated,
    pageError: activePageError,
    more,
    prefetchHead,
    commitPrefetched,
    clearHeadPrefetch,
  };
}
