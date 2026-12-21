import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import {
  pathOf,
  splitGitPath,
  type Change,
  type GitError,
  type GitService,
  type HistoryScope,
  type ServiceResult,
  type WorkspaceOverview,
} from "../contracts/git";
import type { Commit, Detail, Summary } from "../contracts/history";
import { hasTextPatch, type DiffContent } from "../contracts/diff";

// 保留尚未遇到的父提交所在列，翻页后沿用已绘制的分支位置。
function rows(commits: Summary[]): Commit[] {
  const lanes: (string | undefined)[] = [];
  return commits.map((item) => {
    let lane = lanes.indexOf(item.id);
    if (lane < 0) lane = lanes.length;
    lanes[lane] = undefined;
    for (const parent of item.parentIds) {
      if (lanes.includes(parent)) continue;
      const free = lanes[lane] ? lanes.indexOf(undefined) : lane;
      lanes[free < 0 ? lanes.length : free] = parent;
    }
    const date = new Date(item.authorTime * 1000);
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString();
    return {
      fullSha: item.id,
      sha: item.id.slice(0, 7),
      parents: item.parentIds,
      lane,
      author: item.authorName,
      subject: item.message.split("\n")[0],
      refs: [...item.branches, ...item.tags],
      time: local.slice(0, 10),
      date: local.slice(0, 16).replace("T", " "),
      current: true,
      files: [],
    };
  });
}

function fileRow(file: Detail["files"][number]): Change {
  const code = file.status;
  return {
    ...splitGitPath(file.path),
    path: file.path,
    originalPath: file.originalPath,
    status: code === "A" || code === "D" || code === "R" || code === "C" || code === "T" ? code : "M",
    checked: false,
    patch: "",
  };
}

const COMMIT_DETAIL_CACHE_MAX = 64;
const COMMIT_DIFF_CACHE_MAX = 64;
const SEARCH_DEBOUNCE_MS = 220;

class BoundedLru<V> {
  private readonly entries = new Map<string, V>();

  constructor(private readonly maxEntries: number) {}

  get(key: string): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key)!;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, value);
  }

  clear(): void {
    this.entries.clear();
  }
}

export function createHistory(
  service: GitService,
  repo: () => string,
  overview: () => WorkspaceOverview | undefined,
  visible: () => boolean,
  mockRows: () => Commit[],
  refsRefreshSeq?: () => number,
  epoch?: () => number,
) {
  const demo = service.capabilities.demoControls;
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
  const detailCache = new BoundedLru<Detail>(COMMIT_DETAIL_CACHE_MAX);
  const diffCache = new BoundedLru<DiffContent>(COMMIT_DIFF_CACHE_MAX);
  let generation = 0;
  let loadedDetailEpoch = -1;
  let loadedPatchEpoch = -1;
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
      detailCache.clear();
      diffCache.clear();
      loadedDetailEpoch = -1;
      loadedPatchEpoch = -1;
      hasDetail = false;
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
    if (demo || !visible()) return;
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
    detailCache.clear();
    if (demo || !visible() || !headKey()) return;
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

  const list = computed(() => {
    if (!demo) return rows(summaries());
    const items = mockRows();
    const ids = new Map(items.map((item) => [item.sha, item.fullSha]));
    return items.map((item) => ({ ...item, parents: item.parents.map((id) => ids.get(id) ?? id) }));
  });
  const commits = computed(() => {
    if (!demo) return list();
    const term = query().trim().toLowerCase();
    const currentScope = scope();
    const currentBranch = branch();
    return list().filter((c) => {
      const scopeOk =
        currentScope === "allBranches"
          ? true
          : currentScope === "branch" && currentBranch
            ? c.refs.includes(currentBranch) || c.current
            : c.current;
      if (!scopeOk) return false;
      if (!term) return true;
      return [c.subject, c.fullSha, c.author, ...c.refs].some((v) => v.toLowerCase().includes(term));
    });
  });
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

  const detail = signal<ServiceResult<Detail>>();
  const detailRepo = signal("");
  const detailCommit = signal("");
  const detailParent = signal("");
  const retryDetail = signal(0);
  const retryPatch = signal(0);
  let hasDetail = false;
  let lastDetailRetry = 0;

  effect(() => {
    if (demo) return;
    const commit = selectedId();
    const parent = activeParent();
    const parentKey = parent ?? "";
    const id = repo();
    const current = currentEpoch();
    const retryCount = retryDetail();
    if (!visible()) return;
    if (!headKey() || !commit) {
      hasDetail = false;
      let active = true;
      cleanup(() => {
        active = false;
      });
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          path.set("");
          detail.set(undefined);
          detailRepo.set("");
          detailCommit.set("");
          detailParent.set("");
        });
        loadedDetailEpoch = -1;
      });
      return;
    }
    const isRetry = retryCount !== lastDetailRetry;
    lastDetailRetry = retryCount;
    const alreadyLoaded = untracked(
      () =>
        detailRepo() === id &&
        detailCommit() === commit &&
        detailParent() === parentKey &&
        detail()?.ok === true &&
        loadedDetailEpoch === current,
    );
    if (alreadyLoaded && !isRetry) return;

    const cacheKey = `${id}\0${current}\0${commit}\0${parentKey}`;
    if (!isRetry) {
      const cached = detailCache.get(cacheKey);
      if (cached) {
        const sameSelection = untracked(
          () => detailRepo() === id && detailCommit() === commit && detailParent() === parentKey,
        );
        hasDetail = true;
        let active = true;
        cleanup(() => {
          active = false;
        });
        queueMicrotask(() => {
          if (!active) return;
          batch(() => {
            if (!sameSelection) path.set("");
            detailRepo.set(id);
            detailCommit.set(commit);
            detailParent.set(parentKey);
            detail.set({ ok: true, value: cached });
          });
          loadedDetailEpoch = current;
        });
        return;
      }
    }

    const sameRepo = untracked(() => detailRepo() === id && loadedDetailEpoch === current);
    let active = true;
    if (!sameRepo) {
      hasDetail = false;
      queueMicrotask(() => {
        if (!active) return;
        batch(() => {
          path.set("");
          detail.set(undefined);
          detailRepo.set("");
          detailCommit.set("");
          detailParent.set("");
        });
        loadedDetailEpoch = -1;
      });
    }
    const clearTimer =
      hasDetail && sameRepo
        ? setTimeout(() => {
            if (active) {
              hasDetail = false;
              batch(() => {
                path.set("");
                detail.set(undefined);
                detailCommit.set("");
                detailParent.set("");
              });
              loadedDetailEpoch = -1;
            }
          }, 120)
        : undefined;
    cleanup(() => {
      active = false;
      if (clearTimer !== undefined) clearTimeout(clearTimer);
    });
    void service.commitDetail(id, commit, parent).then((result) => {
      if (clearTimer !== undefined) clearTimeout(clearTimer);
      if (active) {
        if (result.ok) detailCache.set(cacheKey, result.value);
        hasDetail = result.ok;
        loadedDetailEpoch = current;
        batch(() => {
          path.set("");
          detailRepo.set(id);
          detailCommit.set(commit);
          detailParent.set(parentKey);
          detail.set(result);
        });
      }
    });
  });

  const info = computed(() => {
    const response = detail();
    return response?.ok && detailRepo() === repo() && !!selectedId() ? response.value : undefined;
  });
  const detailError = computed(() => {
    const response = detail();
    return response && !response.ok && detailRepo() === repo() && detailCommit() === selectedId()
      ? response.error
      : undefined;
  });
  const detailLoading = computed(
    () => !demo && visible() && (pending() || (!!selectedId() && !detail())),
  );
  const files = computed(() => (demo ? (current()?.files ?? []) : (info()?.files.map(fileRow) ?? [])));
  const file = computed(() => files().find((f) => pathOf(f) === path()) ?? files()[0]);

  const fullContextSelection = signal<{
    commitId: string;
    parentId: string;
    path: string;
    full: boolean;
  }>();
  const fullContext = computed(() => {
    const target = info();
    const entry = file();
    const sel = fullContextSelection();
    if (!target || !entry || !sel) return false;
    return (
      sel.commitId === target.commit.id &&
      sel.parentId === (target.parentId ?? "") &&
      sel.path === pathOf(entry) &&
      sel.full
    );
  });

  const patch = signal<{
    commitId: string;
    parentId: string | null;
    file: Change;
    fullContext: boolean;
    response: ServiceResult<DiffContent>;
  }>();
  let lastPatchRetry = 0;

  effect(() => {
    if (demo) return;
    const target = info();
    const entry = file();
    const id = repo();
    const current = currentEpoch();
    const full = fullContext();
    const retryCount = retryPatch();
    if (!visible()) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    if (!target || !entry) {
      queueMicrotask(() => {
        if (active) {
          loadedPatchEpoch = -1;
          patch.set(undefined);
        }
      });
      return;
    }
    const isRetry = retryCount !== lastPatchRetry;
    lastPatchRetry = retryCount;
    const entryPath = pathOf(entry);
    const parentId = target.parentId ?? null;
    const prev = untracked(patch);
    if (
      !isRetry &&
      prev &&
      prev.commitId === target.commit.id &&
      prev.parentId === parentId &&
      pathOf(prev.file) === entryPath &&
      prev.fullContext === full &&
      prev.response.ok &&
      loadedPatchEpoch === current
    ) {
      return;
    }
    const cacheKey = `${id}\0${current}\0${target.commit.id}\0${parentId ?? ""}\0${entryPath}\0${full ? "1" : "0"}`;
    if (!isRetry) {
      const cached = diffCache.get(cacheKey);
      if (cached) {
        queueMicrotask(() => {
          if (!active) return;
          loadedPatchEpoch = current;
          patch.set({
            commitId: target.commit.id,
            parentId,
            file: entry,
            fullContext: full,
            response: { ok: true, value: cached },
          });
        });
        return;
      }
    }
    if (
      prev &&
      (prev.commitId !== target.commit.id ||
        prev.parentId !== parentId ||
        !prev.response.ok ||
        !hasTextPatch(prev.response.value))
    ) {
      queueMicrotask(() => {
        if (active) {
          loadedPatchEpoch = -1;
          patch.set(undefined);
        }
      });
    }
    void service
      .commitFileDiff(id, target.commit.id, parentId, entryPath, full)
      .then((result) => {
        if (active) {
          if (result.ok) diffCache.set(cacheKey, result.value);
          loadedPatchEpoch = current;
          patch.set({
            commitId: target.commit.id,
            parentId,
            file: entry,
            fullContext: full,
            response: result,
          });
        }
      });
  });

  const headCommitRow = computed(() => {
    const headId = overview()?.head.commit;
    if (!headId || start() !== headId) return undefined;
    return list().find((item) => item.fullSha === headId);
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
    files,
    file,
    info,
    detail,
    detailError,
    detailLoading,
    patch,
    fullContext,
    setFullContext(full: boolean) {
      const target = info();
      const entry = file();
      if (!target || !entry) return;
      fullContextSelection.set({
        commitId: target.commit.id,
        parentId: target.parentId ?? "",
        path: pathOf(entry),
        full,
      });
    },
    toggleFullContext() {
      const target = info();
      const entry = file();
      if (!target || !entry) return;
      fullContextSelection.set({
        commitId: target.commit.id,
        parentId: target.parentId ?? "",
        path: pathOf(entry),
        full: !fullContext(),
      });
    },
    pending,
    start,
    next,
    scanTruncated,
    pageError,
    more,
    retryDetail: () => retryDetail.update((n) => n + 1),
    retryPatch: () => retryPatch.update((n) => n + 1),
  };
}
