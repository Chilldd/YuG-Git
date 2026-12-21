import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import { pathOf, splitGitPath, type Change, type GitError, type GitService, type ServiceResult, type WorkspaceOverview } from "../contracts/git";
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
      fullSha: item.id, sha: item.id.slice(0, 7), parents: item.parentIds, lane,
      author: item.authorName, subject: item.message.split("\n")[0],
      refs: [...item.branches, ...item.tags], time: local.slice(0, 10),
      date: local.slice(0, 16).replace("T", " "), current: true, files: [],
    };
  });
}

function fileRow(file: Detail["files"][number]): Change {
  const code = file.status;
  return {
    ...splitGitPath(file.path), path: file.path, originalPath: file.originalPath,
    status: code === "A" || code === "D" || code === "R" || code === "C" || code === "T" ? code : "M",
    checked: false, patch: "",
  };
}

const COMMIT_DETAIL_CACHE_MAX = 64;
const COMMIT_DIFF_CACHE_MAX = 64;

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
) {
  const demo = service.capabilities.demoControls;
  const query = signal(""), all = signal(false), sha = signal(""), path = signal("");
  const summaries = signal<Summary[]>([]);
  const pageError = signal<GitError | undefined>(undefined), pending = signal(false), next = signal<number | null>(null);
  const start = signal<string | null>(null);
  const headKey = computed(() => {
    const ov = overview();
    if (!ov) return "";
    return `${ov.head.kind}:${ov.head.branch ?? ""}:${ov.head.commit ?? ""}`;
  });
  const detailCache = new BoundedLru<Detail>(COMMIT_DETAIL_CACHE_MAX);
  const diffCache = new BoundedLru<DiffContent>(COMMIT_DIFF_CACHE_MAX);
  let generation = 0;
  let loadedScope = "";
  let lastFailedPage: { base: string | null; offset: number; replace: boolean } | undefined;

  async function fetchPage(
    id: string,
    base: string | null,
    offset: number,
    ticket: number,
    replace = false,
    clearTimer?: ReturnType<typeof setTimeout>,
    scope?: string,
  ) {
    pending.set(true);
    pageError.set(undefined);
    const response = await service.history(id, base, offset, 50);
    if (clearTimer !== undefined) clearTimeout(clearTimer);
    if (ticket !== generation) return;
    if (!response.ok) {
      lastFailedPage = { base, offset, replace };
      if (replace) loadedScope = "";
      batch(() => {
        pending.set(false);
        pageError.set(response.error);
        if (replace) {
          summaries.set([]);
          start.set(null);
          next.set(null);
          sha.set("");
          path.set("");
          query.set("");
        }
      });
      return;
    }
    const page = response.value;
    lastFailedPage = undefined;
    if (replace && scope) loadedScope = scope;
    batch(() => {
      pending.set(false);
      start.set(page.startCommit ?? null);
      next.set(page.nextOffset ?? null);
      if (replace) {
        sha.set("");
        path.set("");
        query.set("");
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
    if (!head || !id) return;
    const scope = `${id}\0${head}`;
    if (loadedScope === scope) return;
    const ticket = ++generation;
    const hadItems = untracked(() => summaries().length > 0);
    const clearTimer = hadItems
      ? setTimeout(() => {
          if (ticket !== generation) return;
          batch(() => {
            summaries.set([]);
            start.set(null);
            next.set(null);
            sha.set("");
            path.set("");
            query.set("");
          });
        }, 480)
      : undefined;
    cleanup(() => {
      generation++;
      if (clearTimer !== undefined) clearTimeout(clearTimer);
      if (untracked(pending)) pending.set(false);
    });
    if (!hadItems) {
      batch(() => {
        summaries.set([]);
        start.set(null);
        next.set(null);
        sha.set("");
        path.set("");
        query.set("");
      });
    }
    void fetchPage(id, null, 0, ticket, true, clearTimer, scope);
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
    let active = true;
    cleanup(() => {
      active = false;
    });
    void service.history(id, null, 0, limit).then((response) => {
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
        summaries.set(page.commits);
        if (currentSha && !keepSha) {
          sha.set("");
          path.set("");
        }
      });
    });
  });

  function more() {
    if (pending() || (next() === null && !pageError())) return;
    const id = repo();
    const head = headKey();
    const scope = id && head ? `${id}\0${head}` : undefined;
    if (pageError() && lastFailedPage) {
      const { base, offset, replace } = lastFailedPage;
      void fetchPage(id, base, offset, generation, replace, undefined, scope);
      return;
    }
    void fetchPage(id, start(), next() ?? 0, generation, false, undefined, scope);
  }

  const list = computed(() => {
    if (!demo) return rows(summaries());
    const items = mockRows();
    const ids = new Map(items.map((item) => [item.sha, item.fullSha]));
    return items.map((item) => ({ ...item, parents: item.parents.map((id) => ids.get(id) ?? id) }));
  });
  const commits = computed(() => {
    const term = query().trim().toLowerCase();
    const source = summaries();
    return list().filter((c, index) => (all() || c.current) &&
      [source[index]?.message ?? c.subject, c.fullSha, c.author, ...c.refs].some((v) => v.toLowerCase().includes(term)));
  });
  const current = computed(() => commits().find((item) => item.fullSha === sha()) ?? commits()[0]);
  const selectedId = computed(() => current()?.fullSha);
  const summaryById = computed(() => new Map(summaries().map((item) => [item.id, item])));
  const currentSummary = computed(() => {
    const id = selectedId();
    return id ? summaryById().get(id) : undefined;
  });
  const detail = signal<ServiceResult<Detail>>();
  const detailRepo = signal("");
  const detailCommit = signal("");
  const retryDetail = signal(0), retryPatch = signal(0);
  let hasDetail = false;
  let lastDetailRetry = 0;
  effect(() => {
    if (demo) return;
    const commit = selectedId(), id = repo();
    const retryCount = retryDetail();
    if (!visible()) return;
    if (!headKey() || !commit) {
      hasDetail = false;
      batch(() => {
        path.set("");
        detail.set(undefined);
        detailRepo.set("");
        detailCommit.set("");
      });
      return;
    }
    const isRetry = retryCount !== lastDetailRetry;
    lastDetailRetry = retryCount;
    const alreadyLoaded = untracked(
      () => detailRepo() === id && detailCommit() === commit && detail()?.ok === true,
    );
    if (alreadyLoaded && !isRetry) return;

    const cacheKey = `${id}\0${commit}`;
    if (!isRetry) {
      const cached = detailCache.get(cacheKey);
      if (cached) {
        const sameSelection = untracked(() => detailRepo() === id && detailCommit() === commit);
        hasDetail = true;
        batch(() => {
          if (!sameSelection) path.set("");
          detailRepo.set(id);
          detailCommit.set(commit);
          detail.set({ ok: true, value: cached });
        });
        return;
      }
    }

    const sameRepo = untracked(() => detailRepo() === id);
    if (!sameRepo) {
      hasDetail = false;
      batch(() => {
        path.set("");
        detail.set(undefined);
        detailRepo.set("");
        detailCommit.set("");
      });
    }
    let active = true;
    const clearTimer =
      hasDetail && sameRepo
        ? setTimeout(() => {
            if (active) {
              hasDetail = false;
              batch(() => {
                path.set("");
                detail.set(undefined);
                detailCommit.set("");
              });
            }
          }, 120)
        : undefined;
    cleanup(() => {
      active = false;
      if (clearTimer !== undefined) clearTimeout(clearTimer);
    });
    void service.commitDetail(id, commit).then((result) => {
      if (clearTimer !== undefined) clearTimeout(clearTimer);
      if (active) {
        if (result.ok) detailCache.set(cacheKey, result.value);
        hasDetail = result.ok;
        batch(() => {
          path.set("");
          detailRepo.set(id);
          detailCommit.set(commit);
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
  const files = computed(() => demo ? current()?.files ?? [] : info()?.files.map(fileRow) ?? []);
  const file = computed(() => files().find((f) => pathOf(f) === path()) ?? files()[0]);
  const patch = signal<{ commitId: string; file: Change; response: ServiceResult<DiffContent> }>();
  let lastPatchRetry = 0;
  effect(() => {
    if (demo) return;
    const target = info(), entry = file(), id = repo();
    const retryCount = retryPatch();
    if (!visible()) return;
    if (!target || !entry) {
      patch.set(undefined);
      return;
    }
    const isRetry = retryCount !== lastPatchRetry;
    lastPatchRetry = retryCount;
    const entryPath = pathOf(entry);
    const prev = untracked(patch);
    if (
      !isRetry &&
      prev &&
      prev.commitId === target.commit.id &&
      pathOf(prev.file) === entryPath &&
      prev.response.ok
    ) {
      return;
    }
    const cacheKey = `${id}\0${target.commit.id}\0${target.parentId ?? ""}\0${entryPath}`;
    if (!isRetry) {
      const cached = diffCache.get(cacheKey);
      if (cached) {
        patch.set({ commitId: target.commit.id, file: entry, response: { ok: true, value: cached } });
        return;
      }
    }
    if (prev && (prev.commitId !== target.commit.id || !prev.response.ok || !hasTextPatch(prev.response.value))) {
      patch.set(undefined);
    }
    let active = true;
    cleanup(() => {
      active = false;
    });
    void service.commitFileDiff(id, target.commit.id, target.parentId ?? null, entryPath).then((result) => {
      if (active) {
        if (result.ok) diffCache.set(cacheKey, result.value);
        patch.set({ commitId: target.commit.id, file: entry, response: result });
      }
    });
  });
  const headCommitRow = computed(() => {
    const headId = overview()?.head.commit;
    if (!headId || start() !== headId) return undefined;
    return list().find((item) => item.fullSha === headId);
  });
  return { query, all, sha, path, commits, current, currentSummary, headCommitRow, files, file, info, detail, detailError, detailLoading, patch,
    pending, start, next, pageError, more,
    retryDetail: () => retryDetail.update((n) => n + 1),
    retryPatch: () => retryPatch.update((n) => n + 1) };
}
