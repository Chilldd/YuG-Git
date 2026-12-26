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
  const book = signal<{ scope: string; entries: ReadonlyMap<string, ReviewEntry> }>({ scope: "", entries: new Map() });
  const pending = signal(false);
  let revision = 0;
  const entries = computed(() => {
    const saved = book();
    return saved.scope === deps.scope() ? saved.entries : undefined;
  });
  function status(path: string): ReviewStatus {
    return entries()?.get(path)?.status ?? "unreviewed";
  }
  function clear() {
    revision++;
    book.set({ scope: "", entries: new Map() });
  }
  function invalidate(event?: WatchEvent) {
    revision++;
    const saved = book();
    let next: Map<string, ReviewEntry> | undefined;
    for (const [path, entry] of saved.entries) {
      if (entry.status === "reviewed" && affectsReview(event, entry.file)) {
        next ??= new Map(saved.entries);
        next.set(path, { ...entry, status: "stale" });
      }
    }
    if (next) book.set({ scope: saved.scope, entries: next });
  }
  function write(file: FileStatus, value: ReviewEntry["status"] | undefined) {
    const scope = deps.scope();
    const next = new Map(entries());
    if (value) next.set(file.path, { file, status: value });
    else next.delete(file.path);
    book.set({ scope, entries: next });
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
