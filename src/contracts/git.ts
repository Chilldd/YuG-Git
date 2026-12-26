import type { Draft, Preview, Receipt } from "./commit";
import type { HistoryPage, HistoryScope, Detail } from "./history";
import type { Comparison, DiffContent } from "./diff";
import type { HeadInfo, WorkspaceOverview } from "./overview";
import type { RepositoryEntry, WorktreeInfo } from "./repository";
import type { GitError, ServiceResult } from "./result";
import type {
  StashActionResult,
  StashDetail,
  StashEntry,
  StashFileChange,
  StashFileSource,
} from "./stash";
import type { WatchEvent, WatchMode } from "./watch";
import type { LinkedWorktree, RemoveWorktreeResult } from "./worktree";

export interface DiscardResult {
  path: string;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface PullResult {
  branch: string;
  upstream: string;
  beforeHead: string;
  afterHead: string;
  updated: boolean;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface PushResult {
  branch: string;
  remote: string;
  remoteBranch: string;
  published: boolean;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface FetchResult {
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface SwitchBranchResult {
  branch: string;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface MergeBranchResult {
  targetBranch: string;
  currentBranch: string;
  conflicted: boolean;
  conflictedPaths: string[];
  alreadyUpToDate: boolean;
  fastForward: boolean;
  updatedTarget: boolean;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface AbortMergeResult {
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export interface DeleteBranchResult {
  branch: string;
  forced: boolean;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}

export { pathOf } from "./diff";
export type { Change } from "./diff";
export { splitCommitMessage } from "./history";
export type { Commit, HistoryScope } from "./history";
export type { Mode } from "./commit";
export { repoName, splitGitPath } from "./overview";
export type {
  AheadBehind,
  CommitBlockReason,
  FileEligibility,
  FileKind,
  FileState,
  FileStateKind,
  FileStatus,
  HeadInfo,
  HeadKind,
  LocalBranch,
  OngoingOperation,
  StatusCode,
  UpstreamTracking,
  WorkspaceOverview,
} from "./overview";

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "";
}

export function formatHeadSummary(
  head: HeadInfo | undefined,
  hasRepo: boolean,
  loading: boolean,
  failed: boolean,
): string {
  if (!hasRepo) return "未打开";
  if (loading) return "…";
  if (failed || !head) return "读取失败";
  if (head.kind === "unborn") return `${head.branch ?? "main"} · 尚无提交`;
  if (head.kind === "detached") return `分离 HEAD · ${shortSha(head.commit)}`;
  return head.branch ?? "…";
}
export type { RepositoryEntry, WorktreeInfo } from "./repository";
export type { GitError, GitErrorKind, ServiceResult } from "./result";
export { MAX_WATCH_TOUCHED_PATHS, mergeWatchEvents } from "./watch";
export type { WatchEvent, WatchMode } from "./watch";
export type { LinkedWorktree, RemoveWorktreeResult } from "./worktree";
export { stashFileKey } from "./stash";
export type {
  StashActionResult,
  StashDetail,
  StashEntry,
  StashFileChange,
  StashFileSource,
} from "./stash";

export interface GitCapabilities {
  branchWrite: boolean;
  remoteSync: boolean;
  discard: boolean;
  commit: boolean;
  history: boolean;
  fileWatch: boolean;
  worktreeManage: boolean;
  stash: boolean;
  historyFilter: boolean;
  diffContextExpand: boolean;
}

export interface GitService {
  readonly capabilities: GitCapabilities;
  initialize(): Promise<ServiceResult<void>>;
  gitVersion(): Promise<ServiceResult<string>>;
  repositories(): Promise<ServiceResult<RepositoryEntry[]>>;
  cloneRepository?(remote: string, destination: string): Promise<ServiceResult<void>>;
  revertCommit?(id: string, branch: string, head: string, commit: string): Promise<ServiceResult<void>>;
  launchExternalTool?(id: string, targetRoot: string | null, relative: string | null, program: string, kind: string, line: number | null): Promise<ServiceResult<void>>;
  pickFolder(): Promise<ServiceResult<string | null>>;
  openFolder(folder: string): Promise<ServiceResult<WorktreeInfo>>;
  activateRepository(id: string): Promise<ServiceResult<WorktreeInfo>>;
  setPinned(id: string, pinned: boolean): Promise<ServiceResult<void>>;
  removeRepository(id: string): Promise<ServiceResult<void>>;
  relocateRepository(id: string, folder: string): Promise<ServiceResult<WorktreeInfo>>;
  overview(id: string): Promise<ServiceResult<WorkspaceOverview>>;
  fileDiff(
    id: string,
    path: string,
    comparison: Comparison,
    fullContext?: boolean,
  ): Promise<ServiceResult<DiffContent>>;
  fileDiffForPreview?(id: string, path: string, comparison: Comparison, fullContext: boolean, large: boolean): Promise<ServiceResult<DiffContent>>;
  history(
    id: string,
    start: string | null,
    offset: number,
    limit: number,
    scope?: HistoryScope,
    branch?: string | null,
    query?: string | null,
  ): Promise<ServiceResult<HistoryPage>>;
  commitDetail(id: string, commit: string, parent?: string | null): Promise<ServiceResult<Detail>>;
  commitFileDiff(
    id: string,
    commit: string,
    parent: string | null,
    path: string,
    fullContext?: boolean,
  ): Promise<ServiceResult<DiffContent>>;
  commitFileDiffLarge?(id: string, commit: string, parent: string | null, path: string, fullContext: boolean): Promise<ServiceResult<DiffContent>>;
  loadDraft(id: string): Promise<ServiceResult<Draft | null>>;
  saveDraft(id: string, draft: Draft): Promise<ServiceResult<void>>;
  clearDraft(id: string): Promise<ServiceResult<void>>;
  commit(id: string, token: string): Promise<ServiceResult<Receipt>>;
  previewCommit(id: string, draft: Draft, amend?: boolean): Promise<ServiceResult<Preview>>;
  cancelPreview(): void;
  discardFile(id: string, path: string): Promise<ServiceResult<DiscardResult>>;
  discardHunk?(id: string, path: string, branch: string, head: string, expected: string, index: number, large: boolean): Promise<ServiceResult<DiscardResult>>;
  pull(id: string): Promise<ServiceResult<PullResult>>;
  push(id: string): Promise<ServiceResult<PushResult>>;
  fetch(id: string): Promise<ServiceResult<FetchResult>>;
  switchBranch(id: string, branch: string): Promise<ServiceResult<SwitchBranchResult>>;
  createBranch(id: string, name: string): Promise<ServiceResult<SwitchBranchResult>>;
  mergeBranch(id: string, branch: string): Promise<ServiceResult<MergeBranchResult>>;
  updateAndMergeBranch(id: string, branch: string): Promise<ServiceResult<MergeBranchResult>>;
  abortMerge(id: string): Promise<ServiceResult<AbortMergeResult>>;
  deleteBranch(id: string, branch: string, force: boolean): Promise<ServiceResult<DeleteBranchResult>>;
  listWorktrees(id: string): Promise<ServiceResult<LinkedWorktree[]>>;
  createWorktree(
    id: string,
    branchName: string,
    baseRef: string,
    targetPath: string,
  ): Promise<ServiceResult<LinkedWorktree>>;
  removeWorktree(
    id: string,
    path: string,
    force: boolean,
    deleteBranch: boolean,
  ): Promise<ServiceResult<RemoveWorktreeResult>>;
  listStashes(id: string): Promise<ServiceResult<StashEntry[]>>;
  stashDetail(id: string, commitId: string): Promise<ServiceResult<StashDetail>>;
  stashFileDiff(
    id: string,
    commitId: string,
    path: string,
    originalPath: string | null,
    source: StashFileSource,
    fullContext?: boolean,
  ): Promise<ServiceResult<DiffContent>>;
  createStash(
    id: string,
    message: string | null,
    includeUntracked: boolean,
  ): Promise<ServiceResult<StashActionResult>>;
  applyStash(id: string, reference: string, commitId: string): Promise<ServiceResult<StashActionResult>>;
  popStash(id: string, reference: string, commitId: string): Promise<ServiceResult<StashActionResult>>;
  dropStash(id: string, reference: string, commitId: string): Promise<ServiceResult<StashActionResult>>;
  startWatch(
    id: string,
    mode: WatchMode,
    onEvent: (event: WatchEvent) => void,
  ): Promise<ServiceResult<void>>;
  setWatchMode(id: string, mode: WatchMode): void;
  stopWatch(): void;
  stopWatchAndWait(): Promise<void>;
}
