export interface LinkedWorktree {
  path: string;
  isMain: boolean;
  isCurrent: boolean;
  headCommit: string | null;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  lockReason: string | null;
  prunable: boolean;
  prunableReason: string | null;
  dirty: boolean | null;
  mergedIntoBase: boolean | null;
}

export interface RemoveWorktreeResult {
  path: string;
  removedBranch: string | null;
  branchDeleteSkippedReason: string | null;
  pruned: boolean;
  removedRepositoryIds: string[];
}
