import { computed, signal } from "nsh";
import type { Comparison, DiffContent } from "../contracts/diff";
import type { FileStatus, GitService, WatchEvent } from "../contracts/git";
import { shouldRefreshDiffForWatch } from "./refresh";

export type ReviewStatus = "reviewed" | "stale" | "unreviewed";

export function canReviewPatch(file: FileStatus | undefined, comparison: Comparison, diff: DiffContent | undefined): boolean {
  if (!file || file.kind !== "regular" || file.state.kind === "unmerged" ||
      comparison !== "headToWorktree" || !diff || diff.kind !== "text" || diff.truncated) return false;
  const { state } = file;
  return state.kind === "untracked" || state.index === "unchanged" || state.worktree === "unchanged";
}

export function sameReviewPatch(a: DiffContent, b: DiffContent): boolean {
  return a.kind === "text" && b.kind === "text" && !a.truncated && !b.truncated && a.text === b.text;
}

export function affectsReview(event: WatchEvent | undefined, file: FileStatus): boolean {
  return !event || !!event.degradedReason ||
    (event.worktreeChanged && !event.touchedPaths.length) || shouldRefreshDiffForWatch(event, file);
}

export function nextReviewPath(paths: readonly string[], current: string, status: (path: string) => ReviewStatus): string | undefined {
  const start = paths.indexOf(current);
  for (let offset = 1; offset <= paths.length; offset++) {
    const path = paths[(start + offset) % paths.length]!;
    if (path !== current && status(path) !== "reviewed") return path;
  }
  return undefined;
}

type ReviewEntry = { file: FileStatus; status: "reviewed" | "stale" };
type Candidate = { id: string; file: FileStatus; comparison: Comparison; fullContext: boolean; large: boolean; diff: DiffContent };

export function createReviewState(deps: {
  service: GitService;
  scope: () => string;
  enabled: () => boolean;
  setStatus: (message: string) => void;
}) {
  const books = signal<ReadonlyMap<string, ReadonlyMap<string, ReviewEntry>>>(new Map());
  const pending = signal(false);
  let revision = 0;
  const entries = computed(() => books().get(deps.scope()));
  function status(path: string): ReviewStatus {
    return entries()?.get(path)?.status ?? "unreviewed";
  }
  function save(scope: string, entries: ReadonlyMap<string, ReviewEntry>) {
    const next = new Map(books());
    // 有界会话记录，避免长时间切换仓库积累无限元数据。
    next.delete(scope);
    if (entries.size) next.set(scope, entries);
    while (next.size > 16) next.delete(next.keys().next().value!);
    books.set(next);
  }
  function clear() {
    // 切换工作树会停止原监听；保留标记作为待复核提醒，绝不沿用已审阅结论。
    invalidate();
  }
  function invalidate(event?: WatchEvent) {
    revision++;
    const scope = deps.scope();
    const saved = books().get(scope);
    if (!saved) return;
    let next: Map<string, ReviewEntry> | undefined;
    for (const [path, entry] of saved) {
      if (entry.status === "reviewed" && affectsReview(event, entry.file)) {
        next ??= new Map(saved);
        next.set(path, { ...entry, status: "stale" });
      }
    }
    if (next) save(scope, next);
  }
  function write(file: FileStatus, value: ReviewEntry["status"] | undefined) {
    const scope = deps.scope();
    const next = new Map(entries());
    if (value) next.set(file.path, { file, status: value });
    else next.delete(file.path);
    save(scope, next);
  }
  async function toggle(candidate: Candidate, stillDisplayed: () => boolean) {
    if (pending() || !deps.enabled() || !stillDisplayed() ||
        !canReviewPatch(candidate.file, candidate.comparison, candidate.diff)) return;
    if (status(candidate.file.path) === "reviewed") {
      write(candidate.file, undefined);
      return;
    }
    const scope = deps.scope();
    const ticket = revision;
    const current = () => revision === ticket && scope === deps.scope() && deps.enabled() && stillDisplayed();
    pending.set(true);
    try {
      // 不使用预取缓存：只有当前显示的完整补丁与最新 Git 差异完全一致才记录审阅。
      const result = await (deps.service.fileDiffForPreview
        ? deps.service.fileDiffForPreview(candidate.id, candidate.file.path, candidate.comparison, candidate.fullContext, candidate.large)
        : deps.service.fileDiff(candidate.id, candidate.file.path, candidate.comparison, candidate.fullContext));
      if (!current()) return;
      if (!result.ok || !sameReviewPatch(candidate.diff, result.value)) {
        write(candidate.file, "stale");
        deps.setStatus("差异已变化或无法复核，请重新读取后审阅");
        return;
      }
      write(candidate.file, "reviewed");
    } catch {
      if (current()) {
        write(candidate.file, "stale");
        deps.setStatus("无法复核当前差异");
      }
    } finally {
      pending.set(false);
    }
  }
  return { status, pending, toggle, invalidate, clear };
}
