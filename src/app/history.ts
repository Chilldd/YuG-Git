import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import type { GitError, GitService, HistoryScope, ServiceResult, WorkspaceOverview } from "../contracts/git";
import type { Detail, Summary } from "../contracts/history";
import { createHistoryDetail } from "./historyDetail";
import { commitRows, SEARCH_DEBOUNCE_MS } from "./historyModel";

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
  const summaries = signal<Summary[]>([]);
  const scanTruncated = signal(false);
  const pageError = signal<GitError | undefined>(undefined);
  const pending = signal(false);
  const next = signal<number | null>(null);
  const start = signal<string | null>(null);
  const headKey = computed(() => {
    const ov = overview();
    if (!ov) return "";
    return `${ov.head.kind}:${ov.head.branch ?? ""}:${ov.head.commit ?? ""}`;
  });
  let generation = 0;
  let loadedQueryKey = "";
  let lastRepo = "";
  let lastHeadKey = "";
  let lastEpoch: number | undefined;
  let lastFailedPage: {
    base: string | null;
    offset: number;
    replace: boolean;
    scope: HistoryScope;
    branch: string | null;
    query: string | null;
  } | undefined;

  let resetDetailForEpoch = () => {};
  let clearDetailCache = () => {};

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

  // 切换仓库或 HEAD 变化时重置搜索词（切换仓库同时重置范围为当前分支）；切换范围或搜索词则保留 query。
  effect(() => {
    const id = repo();
    const current = currentEpoch();
    const head = headKey();
    if (!id) return;
    const epochChanged = lastEpoch !== undefined && lastEpoch !== current;
    const repoChanged = lastRepo !== "" && lastRepo !== id;
    const headChanged = lastHeadKey !== "" && head !== "" && lastHeadKey !== head;
    if (epochChanged) {
      generation++;
      resetDetailForEpoch();
      loadedQueryKey = "";
    }
    if (repoChanged) {
      queueMicrotask(() => {
        batch(() => {
          query.set("");
          debouncedQuery.set("");
          scope.set("currentHead");
          branch.set(null);
          selectedParent.set(null);
        });
      });
    } else if (headChanged) {
      queueMicrotask(() => {
        batch(() => {
          query.set("");
          debouncedQuery.set("");
        });
      });
    }
    lastRepo = id;
    lastEpoch = current;
    if (head) lastHeadKey = head;
  });

  function setScope(nextScope: HistoryScope, nextBranch: string | null = null) {
    batch(() => {
      scope.set(nextScope);
      branch.set(nextScope === "branch" ? nextBranch : null);
    });
  }

  async function fetchPage(
    id: string,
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
    const response = await service.history(
      id,
      base,
      offset,
      50,
      reqScope,
      reqScope === "branch" ? reqBranch : null,
      reqQuery,
    );
    if (clearTimer !== undefined) clearTimeout(clearTimer);
    if (ticket !== generation) return;
    if (!response.ok) {
      lastFailedPage = { base, offset, replace, scope: reqScope, branch: reqBranch, query: reqQuery };
      if (replace) loadedQueryKey = "";
      batch(() => {
        pending.set(false);
        pageError.set(response.error);
        if (replace) {
          summaries.set([]);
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
      start.set(page.startCommit ?? null);
      next.set(page.nextOffset ?? null);
      scanTruncated.set(!!page.scanTruncated);
      if (replace) {
        sha.set("");
        path.set("");
        selectedParent.set(null);
        summaries.set(page.commits);
      } else {
        summaries.update((items) => items.concat(page.commits));
      }
    });
  }

  effect(() => {
    if (!visible()) return;
    const head = headKey();
    const id = repo();
    const current = currentEpoch();
    const currentScope = scope();
    const currentBranch = currentScope === "branch" ? branch() : null;
    const currentQuery = debouncedQuery().trim();
    if (!head || !id) return;
    const queryKey = `${id}\0${current}\0${head}\0${currentScope}\0${currentBranch ?? ""}\0${currentQuery}`;
    if (loadedQueryKey === queryKey) return;
    const ticket = ++generation;
    const hadItems = untracked(() => summaries().length > 0);
    const clearTimer = hadItems
      ? setTimeout(() => {
          if (ticket !== generation) return;
          batch(() => {
            summaries.set([]);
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
      if (ticket !== generation) return;
      if (!hadItems) {
        batch(() => {
          summaries.set([]);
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
    if (!id) return;
    const loadedCount = untracked(() => summaries().length);
    if (loadedCount === 0) {
      lastRefsSeq = seq;
      return;
    }
    lastRefsSeq = seq;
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
        if (!active || ticket !== generation || !response.ok) return;
        const page = response.value;
        const prevItems = untracked(summaries);
        if (prevItems.length > limit) {
          // 已加载超过 200 条时仅就地更新可见前缀的 branches/tags，绝不截断较旧记录或丢失选中。
          const updatedById = new Map(page.commits.map((item) => [item.id, item]));
          const merged = prevItems.map((item) => {
            const fresh = updatedById.get(item.id);
            return fresh ? { ...item, branches: fresh.branches, tags: fresh.tags } : item;
          });
          summaries.set(merged);
          return;
        }
        const currentSha = untracked(sha);
        const keepSha = currentSha && page.commits.some((item) => item.id === currentSha);
        batch(() => {
          start.set(page.startCommit ?? null);
          next.set(page.nextOffset ?? null);
          scanTruncated.set(!!page.scanTruncated);
          summaries.set(page.commits);
          if (currentSha && !keepSha) {
            sha.set("");
            path.set("");
            selectedParent.set(null);
          }
        });
      });
  });

  function more() {
    if (pending() || (next() === null && !pageError())) return;
    const id = repo();
    const current = currentEpoch();
    const head = headKey();
    const currentScope = scope();
    const currentBranch = currentScope === "branch" ? branch() : null;
    const currentQuery = debouncedQuery().trim() || null;
    const queryKey =
      id && head ? `${id}\0${current}\0${head}\0${currentScope}\0${currentBranch ?? ""}\0${currentQuery ?? ""}` : undefined;
    if (pageError() && lastFailedPage) {
      const { base, offset, replace, scope: s, branch: b, query: q } = lastFailedPage;
      void fetchPage(id, base, offset, generation, replace, undefined, queryKey, s, b, q);
      return;
    }
    void fetchPage(
      id,
      start(),
      next() ?? 0,
      generation,
      false,
      undefined,
      queryKey,
      currentScope,
      currentBranch,
      currentQuery,
    );
  }

  const commits = computed(() => commitRows(summaries()));
  const current = computed(() => commits().find((item) => item.fullSha === sha()) ?? commits()[0]);
  const selectedId = computed(() => current()?.fullSha);
  const summaryById = computed(() => new Map(summaries().map((item) => [item.id, item])));
  const currentSummary = computed(() => {
    const id = selectedId();
    return id ? summaryById().get(id) : undefined;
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
    activeParent,
    pending,
    path,
  });
  resetDetailForEpoch = detailState.resetForEpoch;
  clearDetailCache = detailState.clearDetailCache;

  const headCommitRow = computed(() => {
    const headId = overview()?.head.commit;
    if (!headId || start() !== headId) return undefined;
    return commits().find((item) => item.fullSha === headId);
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
    headCommitRow,
    ...detailState,
    pending,
    start,
    next,
    scanTruncated,
    pageError,
    more,
  };
}
