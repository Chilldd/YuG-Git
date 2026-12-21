import type {
  GitError as NativeGitError,
  LinkedWorktreeDto,
  StashActionOutcome,
  StashDetailDto,
  StashEntryDto,
  UpstreamTrackingDto,
  WorkspaceOverviewDto,
} from "yug-git-native";
import type {
  LinkedWorktree,
  StashActionResult,
  StashDetail,
  StashEntry,
} from "../../contracts/git";
import type { UpstreamTracking, WorkspaceOverview } from "../../contracts/overview";
import type { WorktreeInfo } from "../../contracts/repository";
import { failed, succeeded, type GitError, type ServiceResult } from "../../contracts/result";

type RefreshCarrier = {
  overview?: WorkspaceOverviewDto | null;
  refreshError?: NativeGitError | null;
};

type BranchOutcomeCarrier = RefreshCarrier & {
  branch?: string | null;
};

type MergeOutcomeCarrier = RefreshCarrier & {
  targetBranch?: string | null;
  currentBranch?: string | null;
  conflicted: boolean;
  conflictedPaths: string[];
  alreadyUpToDate: boolean;
  fastForward: boolean;
  updatedTarget: boolean;
};

function communicationError(operation: string, target: string, reason: string): GitError {
  return {
    kind: "communication",
    operation,
    target,
    reason,
    nextStep: "确认本机桥接可用后重试；若仍然失败，请重新初始化 Git 服务",
    diagnostics: null,
    affectedPaths: [],
  };
}

export function mapError(
  error: NativeGitError | null | undefined,
  operation: string,
  target: string,
): GitError {
  if (!error) return communicationError(operation, target, "本机桥接未返回错误详情");
  return {
    kind: error.kind,
    operation: error.operation,
    target: error.target,
    reason: error.reason,
    nextStep: error.nextStep,
    diagnostics: error.diagnostics ?? null,
    affectedPaths: [...error.affectedPaths],
  };
}

function mapUpstream(upstream: UpstreamTrackingDto | null | undefined): UpstreamTracking | null {
  if (!upstream) return null;
  return {
    name: upstream.name,
    aheadBehind: upstream.aheadBehind
      ? { ahead: upstream.aheadBehind.ahead, behind: upstream.aheadBehind.behind }
      : null,
  };
}

export function mapOverview(dto: WorkspaceOverviewDto): WorkspaceOverview {
  return {
    head: {
      kind: dto.head.kind,
      branch: dto.head.branch ?? null,
      commit: dto.head.commit ?? null,
      upstream: mapUpstream(dto.head.upstream),
    },
    branches: dto.branches.map((branch) => ({
      name: branch.name,
      commit: branch.commit,
      isCurrent: branch.isCurrent,
      upstream: mapUpstream(branch.upstream),
    })),
    operation: dto.operation ?? null,
    files: dto.files.map((file) => ({
      path: file.path,
      originalPath: file.originalPath ?? null,
      state: {
        kind: file.state.kind,
        index: file.state.index ?? null,
        worktree: file.state.worktree ?? null,
      },
      kind: file.kind,
      eligibility: {
        allowed: file.eligibility.allowed,
        blockReason: file.eligibility.blockReason ?? null,
        reasonMessage: file.eligibility.reasonMessage ?? null,
      },
    })),
    isClean: dto.isClean,
  };
}

export function mapLinkedWorktree(dto: LinkedWorktreeDto): LinkedWorktree {
  return {
    path: dto.path,
    isMain: dto.isMain,
    isCurrent: dto.isCurrent,
    headCommit: dto.headCommit ?? null,
    branch: dto.branch ?? null,
    detached: dto.detached,
    locked: dto.locked,
    lockReason: dto.lockReason ?? null,
    prunable: dto.prunable,
    prunableReason: dto.prunableReason ?? null,
    dirty: dto.dirty ?? null,
    mergedIntoBase: dto.mergedIntoBase ?? null,
  };
}

export function mapStashEntry(dto: StashEntryDto): StashEntry {
  return {
    index: dto.index,
    reference: dto.reference,
    commitId: dto.commitId,
    branch: dto.branch ?? null,
    message: dto.message,
    createdAt: dto.createdAt,
  };
}

export function mapStashDetail(dto: StashDetailDto): StashDetail {
  return {
    entry: mapStashEntry(dto.entry),
    files: dto.files.map((file) => ({
      path: file.path,
      originalPath: file.originalPath ?? null,
      status: file.status,
      source: file.source,
    })),
  };
}

export function mapStashAction(
  result: StashActionOutcome,
  id: string,
): StashActionResult | undefined {
  if (result.reference === null || result.reference === undefined) return undefined;
  return {
    reference: result.reference,
    conflicted: result.conflicted,
    conflictedPaths: [...result.conflictedPaths],
    partialWarning: result.partialWarning ?? null,
    ...mapRefresh(result, id),
  };
}

function exceptionReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function callVoid(
  operation: string,
  target: string,
  invoke: () => Promise<{ ok: boolean; error?: NativeGitError | null }>,
): Promise<ServiceResult<void>> {
  try {
    const result = await invoke();
    if (!result.ok) return failed(mapError(result.error, operation, target));
    return succeeded(undefined);
  } catch (error) {
    return failed(communicationError(operation, target, exceptionReason(error)));
  }
}

export async function call<TResult extends { ok: boolean; error?: NativeGitError | null }, T>(
  operation: string,
  target: string,
  invoke: () => Promise<TResult>,
  pick: (result: TResult) => T | undefined,
): Promise<ServiceResult<T>> {
  try {
    const result = await invoke();
    if (!result.ok) return failed(mapError(result.error, operation, target));
    const value = pick(result);
    if (value === undefined) {
      return failed(communicationError(operation, target, "本机桥接返回的成功结果缺少数据"));
    }
    return succeeded(value);
  } catch (error) {
    return failed(communicationError(operation, target, exceptionReason(error)));
  }
}

export function mapRefresh(
  result: RefreshCarrier,
  id: string,
  operation = "刷新工作树概览",
): { overview: WorkspaceOverview | null; refreshError: GitError | null } {
  return {
    overview: result.overview ? mapOverview(result.overview) : null,
    refreshError: result.refreshError ? mapError(result.refreshError, operation, id) : null,
  };
}

export function mapBranchOutcome(
  result: BranchOutcomeCarrier,
  id: string,
): { branch: string; overview: WorkspaceOverview | null; refreshError: GitError | null } | undefined {
  if (!result.branch) return undefined;
  return { branch: result.branch, ...mapRefresh(result, id) };
}

export function mapMergeOutcome(result: MergeOutcomeCarrier, id: string) {
  if (!result.targetBranch || !result.currentBranch) return undefined;
  return {
    targetBranch: result.targetBranch,
    currentBranch: result.currentBranch,
    conflicted: result.conflicted,
    conflictedPaths: [...result.conflictedPaths],
    alreadyUpToDate: result.alreadyUpToDate,
    fastForward: result.fastForward,
    updatedTarget: result.updatedTarget,
    ...mapRefresh(result, id),
  };
}

export function callWorktree(
  operation: string,
  target: string,
  invoke: () => Promise<{
    ok: boolean;
    worktree?: WorktreeInfo | null;
    error?: NativeGitError | null;
  }>,
): Promise<ServiceResult<WorktreeInfo>> {
  return call(operation, target, invoke, (result) =>
    result.worktree ? { id: result.worktree.id, root: result.worktree.root } : undefined,
  );
}
