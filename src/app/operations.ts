import type { GitError, ServiceResult } from "../contracts/git";

export type OperationKind =
  | "commit"
  | "amend"
  | "push"
  | "pull"
  | "fetch"
  | "switch"
  | "create"
  | "merge"
  | "update"
  | "abortMerge"
  | "delete"
  | "discard"
  | "openRepo"
  | "relocate"
  | "pin"
  | "remove"
  | "worktree"
  | "stash";

export interface WriteCoordinator {
  activeOperation: () => ActiveOperation | undefined;
  runWrite<T>(
    kind: OperationKind,
    label: string,
    execute: (id: string) => Promise<ServiceResult<T>>,
    detail?: string,
  ): Promise<ServiceResult<T> | undefined>;
}

export interface ActiveOperation {
  id: number;
  kind: OperationKind;
  label: string;
  detail?: string;
  repoId?: string;
  blocksRepoSwitch: boolean;
  blocksBranchOps: boolean;
  blocksCommit: boolean;
  showBanner: boolean;
}

export type ReportTone = "success" | "info" | "warn" | "danger";

export interface OperationReport {
  tone: ReportTone;
  title: string;
  details?: string;
  refresh?: boolean;
  retry?: { label: string; run: () => void };
}

export interface NoticeRetry {
  label: string;
  run: () => void;
}

export interface RepositoryOperationOptions<T> {
  kind: OperationKind;
  label: string;
  detail?: string;
  requireOverview?: boolean;
  prepare?: () => void;
  execute: (id: string) => Promise<ServiceResult<T>>;
  onError: (error: GitError, id: string) => void;
  onSuccess: (value: T, id: string) => void;
}

export type RepositoryOperationRunner = <T>(options: RepositoryOperationOptions<T>) => Promise<boolean>;

const BRANCH_OPS = new Set<OperationKind>(["switch", "create", "merge", "update", "abortMerge", "delete"]);

export function isBranchOperation(kind?: OperationKind): boolean {
  return !!kind && BRANCH_OPS.has(kind);
}

let nextOperationId = 1;

export function createOperation(
  kind: OperationKind,
  label: string,
  options?: { detail?: string; repoId?: string },
): ActiveOperation {
  const id = nextOperationId++;
  if (kind === "pin") {
    return {
      id,
      kind,
      label,
      detail: options?.detail,
      repoId: options?.repoId,
      blocksRepoSwitch: false,
      blocksBranchOps: false,
      blocksCommit: false,
      showBanner: false,
    };
  }
  if (kind === "openRepo") {
    return {
      id,
      kind,
      label,
      detail: options?.detail,
      repoId: options?.repoId,
      blocksRepoSwitch: false,
      blocksBranchOps: true,
      blocksCommit: true,
      showBanner: true,
    };
  }
  return {
    id,
    kind,
    label,
    detail: options?.detail,
    repoId: options?.repoId,
    blocksRepoSwitch: true,
    blocksBranchOps: true,
    blocksCommit: true,
    showBanner: true,
  };
}
