export type WatchMode = "active" | "inactive";

export const MAX_WATCH_TOUCHED_PATHS = 16;

export interface WatchEvent {
  worktreeId: string;
  worktreeChanged: boolean;
  gitStateChanged: boolean;
  gitRefsChanged: boolean;
  rescan: boolean;
  pathsOverflow: boolean;
  hasDirEvent: boolean;
  touchedPaths: string[];
  degradedReason: string | null;
}

export function mergeWatchEvents(base: WatchEvent, next: WatchEvent): WatchEvent {
  const overflow = base.pathsOverflow || next.pathsOverflow;
  let pathsOverflow = overflow;
  let touchedPaths: string[] = [];
  if (!overflow) {
    const merged = [...base.touchedPaths];
    for (const path of next.touchedPaths) {
      if (!path || merged.includes(path)) continue;
      if (merged.length >= MAX_WATCH_TOUCHED_PATHS) {
        pathsOverflow = true;
        merged.length = 0;
        break;
      }
      merged.push(path);
    }
    touchedPaths = merged;
  }
  return {
    worktreeId: base.worktreeId,
    worktreeChanged: base.worktreeChanged || next.worktreeChanged,
    gitStateChanged: base.gitStateChanged || next.gitStateChanged,
    gitRefsChanged: base.gitRefsChanged || next.gitRefsChanged,
    rescan: base.rescan || next.rescan,
    pathsOverflow,
    hasDirEvent: base.hasDirEvent || next.hasDirEvent,
    touchedPaths,
    degradedReason: base.degradedReason ?? next.degradedReason,
  };
}
