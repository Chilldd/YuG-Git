import type { WorkspaceOverview } from "./overview";
import type { GitError } from "./result";

export type StashFileSource = "tracked" | "index" | "untracked";

export interface StashEntry {
  index: number;
  reference: string;
  commitId: string;
  branch: string | null;
  message: string;
  createdAt: number;
}

export interface StashFileChange {
  path: string;
  originalPath: string | null;
  status: string;
  source: StashFileSource;
}

export function stashFileKey(file: Pick<StashFileChange, "source" | "path">): string {
  return `${file.source}:${file.path}`;
}

export interface StashDetail {
  entry: StashEntry;
  files: StashFileChange[];
}

export interface StashActionResult {
  reference: string;
  conflicted: boolean;
  conflictedPaths: string[];
  partialWarning: string | null;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}
