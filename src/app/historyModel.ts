import { splitGitPath, type Change } from "../contracts/git";
import type { Commit, Detail, Summary } from "../contracts/history";
import { formatLocalDate, formatLocalDateTime } from "../contracts/history";

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function advanceLane(lanes: (string | undefined)[], item: Summary): number {
  let lane = lanes.indexOf(item.id);
  if (lane < 0) lane = lanes.length;
  lanes[lane] = undefined;
  for (const parent of item.parentIds) {
    if (lanes.includes(parent)) continue;
    const free = lanes[lane] ? lanes.indexOf(undefined) : lane;
    lanes[free < 0 ? lanes.length : free] = parent;
  }
  return lane;
}

function toCommitRow(item: Summary, lane: number): Commit {
  return {
    fullSha: item.id,
    sha: item.id.slice(0, 7),
    parents: item.parentIds,
    lane,
    author: item.authorName,
    subject: item.message.split("\n")[0],
    refs: [...item.branches, ...item.tags],
    time: formatLocalDate(item.authorTime),
    date: formatLocalDateTime(item.authorTime),
    current: true,
    files: [],
  };
}

// 保留尚未遇到的父提交所在列，翻页后沿用已绘制的分支位置。
export function commitRows(commits: Summary[]): Commit[] {
  const lanes: (string | undefined)[] = [];
  return commits.map((item) => toCommitRow(item, advanceLane(lanes, item)));
}

/**
 * 增量提交行与摘要索引存储：
 * 翻页追加时仅对新页执行泳道推进、日期格式化与索引写入，避免从 0 到 N-1 全量重建行对象与 Map。
 */
export class CommitRowStore {
  private openLanes: (string | undefined)[] = [];
  private rows: Commit[] = [];
  private readonly rowById = new Map<string, Commit>();
  private readonly summaryById = new Map<string, Summary>();

  get length(): number {
    return this.rows.length;
  }

  getRow(id: string): Commit | undefined {
    return this.rowById.get(id);
  }

  getSummary(id: string): Summary | undefined {
    return this.summaryById.get(id);
  }

  clear(): Commit[] {
    this.openLanes = [];
    this.rows = [];
    this.rowById.clear();
    this.summaryById.clear();
    return this.rows;
  }

  replace(items: readonly Summary[]): Commit[] {
    this.openLanes = [];
    this.rowById.clear();
    this.summaryById.clear();
    const nextRows = new Array<Commit>(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const row = toCommitRow(item, advanceLane(this.openLanes, item));
      nextRows[i] = row;
      this.rowById.set(item.id, row);
      this.summaryById.set(item.id, item);
    }
    this.rows = nextRows;
    return this.rows;
  }

  append(items: readonly Summary[]): Commit[] {
    if (items.length === 0) return this.rows;
    const added = new Array<Commit>(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const row = toCommitRow(item, advanceLane(this.openLanes, item));
      added[i] = row;
      this.rowById.set(item.id, row);
      this.summaryById.set(item.id, item);
    }
    this.rows = this.rows.concat(added);
    return this.rows;
  }

  updateRefsPrefix(freshItems: readonly Summary[]): Commit[] {
    if (freshItems.length === 0 || this.rows.length === 0) return this.rows;
    const updatedById = new Map<string, Summary>();
    for (const item of freshItems) {
      updatedById.set(item.id, item);
    }
    let changed = false;
    const nextRows = this.rows.slice();
    for (let i = 0; i < nextRows.length; i++) {
      const existingRow = nextRows[i]!;
      const fresh = updatedById.get(existingRow.fullSha);
      if (!fresh) continue;
      const existingSummary = this.summaryById.get(existingRow.fullSha);
      if (
        existingSummary &&
        sameStringArray(existingSummary.branches, fresh.branches) &&
        sameStringArray(existingSummary.tags, fresh.tags)
      ) {
        continue;
      }
      changed = true;
      const mergedSummary: Summary = existingSummary
        ? { ...existingSummary, branches: fresh.branches, tags: fresh.tags }
        : fresh;
      const nextRow: Commit = {
        ...existingRow,
        refs: [...fresh.branches, ...fresh.tags],
      };
      nextRows[i] = nextRow;
      this.rowById.set(existingRow.fullSha, nextRow);
      this.summaryById.set(existingRow.fullSha, mergedSummary);
    }
    if (!changed) return this.rows;
    this.rows = nextRows;
    return this.rows;
  }
}

export function historyFileRow(file: Detail["files"][number]): Change {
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

export const COMMIT_DETAIL_CACHE_MAX = 64;
export const COMMIT_DIFF_CACHE_MAX = 64;
export const SEARCH_DEBOUNCE_MS = 220;

export class BoundedLru<V> {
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
