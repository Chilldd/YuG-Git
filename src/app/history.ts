import { batch, cleanup, computed, effect, signal, untracked } from "nsh";
import { pathOf, splitGitPath, type Change, type GitService, type ServiceResult, type WorkspaceOverview } from "../contracts/git";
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

export function createHistory(service: GitService, repo: () => string, overview: () => WorkspaceOverview | undefined,
  visible: () => boolean, mockRows: () => Commit[]) {
  const demo = service.capabilities.demoControls;
  const query = signal(""), all = signal(false), sha = signal(""), path = signal("");
  const summaries = signal<Summary[]>([]);
  const pageError = signal(""), pending = signal(false), next = signal<number | null>(null);
  const start = signal<string | null>(null);
  const headKey = computed(() => {
    const ov = overview();
    if (!ov) return "";
    return `${ov.head.kind}:${ov.head.branch ?? ""}:${ov.head.commit ?? ""}`;
  });
  let generation = 0;

  async function fetchPage(
    id: string,
    base: string | null,
    offset: number,
    ticket: number,
    replace = false,
    clearTimer?: ReturnType<typeof setTimeout>,
  ) {
    pending.set(true);
    pageError.set("");
    const response = await service.history(id, base, offset, 50);
    if (clearTimer !== undefined) clearTimeout(clearTimer);
    if (ticket !== generation) return;
    if (!response.ok) {
      batch(() => {
        pending.set(false);
        pageError.set(response.error.reason);
      });
      return;
    }
    const page = response.value;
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
    if (demo || !visible() || !headKey()) return;
    const id = repo();
    if (!id) return;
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
    void fetchPage(id, null, 0, ticket, true, clearTimer);
  });

  function more() {
    if (pending() || (next() === null && !pageError())) return;
    void fetchPage(repo(), start(), next() ?? 0, generation);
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
  const detail = signal<ServiceResult<Detail>>();
  const detailRepo = signal("");
  const retryDetail = signal(0), retryPatch = signal(0);
  let hasDetail = false;
  effect(() => {
    if (demo) return;
    const commit = selectedId(), id = repo();
    retryDetail();
    if (!visible() || !headKey() || !commit) {
      hasDetail = false;
      batch(() => {
        path.set("");
        detail.set(undefined);
        detailRepo.set("");
      });
      return;
    }
    const sameRepo = untracked(() => detailRepo() === id);
    if (!sameRepo) {
      hasDetail = false;
      batch(() => {
        path.set("");
        detail.set(undefined);
        detailRepo.set("");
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
        hasDetail = true;
        batch(() => {
          path.set("");
          detailRepo.set(id);
          detail.set(result);
        });
      }
    });
  });
  const info = computed(() => {
    const response = detail();
    return response?.ok && detailRepo() === repo() && !!selectedId() ? response.value : undefined;
  });
  const detailLoading = computed(
    () => !demo && visible() && (pending() || (!!selectedId() && !detail())),
  );
  const files = computed(() => demo ? current()?.files ?? [] : info()?.files.map(fileRow) ?? []);
  const file = computed(() => files().find((f) => pathOf(f) === path()) ?? files()[0]);
  const patch = signal<{ commitId: string; file: Change; response: ServiceResult<DiffContent> }>();
  effect(() => {
    if (demo) return;
    const target = info(), entry = file(), id = repo();
    retryPatch();
    if (!target || !entry || !visible()) {
      patch.set(undefined);
      return;
    }
    const prev = untracked(patch);
    if (prev && (prev.commitId !== target.commit.id || !prev.response.ok || !hasTextPatch(prev.response.value))) {
      patch.set(undefined);
    }
    let active = true;
    cleanup(() => {
      active = false;
    });
    void service.commitFileDiff(id, target.commit.id, target.parentId ?? null, pathOf(entry)).then((result) => {
      if (active) {
        patch.set({ commitId: target.commit.id, file: entry, response: result });
      }
    });
  });
  return { query, all, sha, path, commits, current, files, file, info, detail, detailLoading, patch,
    pending, start, next, pageError, more,
    retryDetail: () => retryDetail.update((n) => n + 1),
    retryPatch: () => retryPatch.update((n) => n + 1) };
}
