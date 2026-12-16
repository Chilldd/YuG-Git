export type HeadKind = "branch" | "unborn" | "detached";

export interface AheadBehind {
  ahead: number;
  behind: number;
}

export interface UpstreamTracking {
  name: string;
  aheadBehind: AheadBehind | null;
}

export interface HeadInfo {
  kind: HeadKind;
  branch: string | null;
  commit: string | null;
  upstream: UpstreamTracking | null;
}

export interface LocalBranch {
  name: string;
  commit: string;
  isCurrent: boolean;
  upstream: UpstreamTracking | null;
}

export type StatusCode =
  | "unchanged"
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "typeChanged"
  | "unmerged"
  | "untracked";

export type FileStateKind = "changed" | "untracked" | "unmerged";

export interface FileState {
  kind: FileStateKind;
  index: StatusCode | null;
  worktree: StatusCode | null;
}

export type FileKind = "regular" | "submodule" | "directory";

export type CommitBlockReason =
  | "unresolvedConflict"
  | "ongoingOperation"
  | "detachedHead"
  | "overlappingPath"
  | "submodule"
  | "untrackedDirectory"
  | "typeChanged"
  | "twoLayerChanges"
  | "copied"
  | "unsupportedState";

export interface FileEligibility {
  allowed: boolean;
  blockReason: CommitBlockReason | null;
  reasonMessage: string | null;
}

export interface FileStatus {
  path: string;
  originalPath: string | null;
  state: FileState;
  kind: FileKind;
  eligibility: FileEligibility;
}

export type OngoingOperation = "merge" | "rebase" | "cherryPick" | "revert";

export interface WorkspaceOverview {
  head: HeadInfo;
  branches: LocalBranch[];
  operation: OngoingOperation | null;
  files: FileStatus[];
  isClean: boolean;
}

/** 从规范化路径取得展示用仓库名（仅用于展示，定位一律使用仓库 ID）。 */
export function repoName(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized || path;
}

/** 将 Git 原始相对路径拆分为展示用目录与文件名；提交和读取仍保留原始 path。 */
export function splitGitPath(rawPath: string): { dir: string; name: string } {
  const trimmed = rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  const index = trimmed.lastIndexOf("/");
  if (index < 0) return { dir: "", name: rawPath };
  return { dir: trimmed.slice(0, index), name: rawPath.slice(index + 1) };
}
