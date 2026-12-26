import { computed, signal } from "nsh";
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
  | "clone"
  | "revert"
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

export function createOperationCoordinator(ctx: {
  repo: () => string;
  canWrite: () => boolean;
  hasOverview: () => boolean;
  cancelPreview: () => void;
  setStatus: (label: string) => void;
  disposed: () => boolean;
  beginRequest: (id: string) => () => boolean;
  onBegin?: (op: ActiveOperation) => void;
}) {
  const activeOperation = signal<ActiveOperation | undefined>(undefined);
  const busy = computed(() => activeOperation()?.kind ?? "");
  const operationReports = signal(new Map<string, OperationReport>());
  const operationReport = computed(() => operationReports().get(ctx.repo()));
  function setOperationReport(id: string, value?: OperationReport) {
    const next = new Map(operationReports());
    if (value) next.set(id, value);
    else next.delete(id);
    operationReports.set(next);
  }
  function dismissOperationReport() {
    setOperationReport(ctx.repo());
  }
  function beginOperation(
    kind: OperationKind,
    label: string,
    options?: { detail?: string; repoId?: string },
  ): ActiveOperation | undefined {
    if (activeOperation()) return undefined;
    const op = createOperation(kind, label, options);
    activeOperation.set(op);
    ctx.onBegin?.(op);
    return op;
  }
  function endOperation(op: ActiveOperation | undefined) {
    if (!op) return;
    if (activeOperation()?.id === op.id) activeOperation.set(undefined);
  }
  async function runWrite<T>(
    kind: OperationKind,
    label: string,
    execute: (id: string) => Promise<ServiceResult<T>>,
    detail?: string,
  ): Promise<ServiceResult<T> | undefined> {
    const id = ctx.repo();
    if (!id || !ctx.canWrite()) {
      return undefined;
    }
    const op = beginOperation(kind, label, { repoId: id, detail });
    if (!op) return undefined;
    const current = ctx.beginRequest(id);
    ctx.cancelPreview();
    ctx.setStatus(label);
    let result: ServiceResult<T>;
    try {
      result = await execute(id);
    } finally {
      if (!ctx.disposed()) endOperation(op);
    }
    if (!current()) return undefined;
    return result;
  }
  async function runRepoOperation<T>(options: RepositoryOperationOptions<T>): Promise<boolean> {
    const id = ctx.repo();
    if (!id || (options.requireOverview !== false && !ctx.hasOverview())) return false;
    const op = beginOperation(options.kind, options.label, { repoId: id, detail: options.detail });
    if (!op) return false;
    const current = ctx.beginRequest(id);
    options.prepare?.();
    setOperationReport(id);
    ctx.setStatus(options.label);
    let result: ServiceResult<T>;
    try {
      result = await options.execute(id);
    } finally {
      if (!ctx.disposed()) endOperation(op);
    }
    if (!current()) return false;
    if (!result.ok) {
      options.onError(result.error, id);
      return false;
    }
    options.onSuccess(result.value, id);
    return true;
  }
  return {
    activeOperation, busy, operationReport, setOperationReport, dismissOperationReport,
    beginOperation, endOperation, runWrite, runRepoOperation,
  };
}
