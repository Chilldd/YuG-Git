import { splitGitPath, type Change } from "../contracts/git";
import type { Commit, Detail, Summary } from "../contracts/history";
import { formatLocalDate, formatLocalDateTime } from "../contracts/history";

// 保留尚未遇到的父提交所在列，翻页后沿用已绘制的分支位置。
export function commitRows(commits: Summary[]): Commit[] {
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
  });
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
