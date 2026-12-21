export type GitErrorKind =
  | "gitUnavailable"
  | "repositoryUnavailable"
  | "bareRepositoryUnsupported"
  | "repositoryNotRegistered"
  | "repositoryPathConflict"
  | "invalidRequest"
  | "gitCommandFailed"
  | "invalidGitOutput"
  | "versionChanged"
  | "commitInProgress"
  | "gitLocked"
  | "hookRejected"
  | "missingIdentity"
  | "commitResultUnknown"
  | "settingsReadFailed"
  | "settingsWriteFailed"
  | "branchNotMerged"
  | "worktreeDirty"
  | "worktreeLocked"
  | "localChangesBlocked"
  | "notInitialized"
  | "communication"
  | "unsupported"
  | "unknown";

export interface GitError {
  kind: GitErrorKind;
  operation: string;
  target: string;
  reason: string;
  nextStep: string;
  diagnostics: string | null;
  affectedPaths: string[];
}

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: GitError };

export function succeeded<T>(value: T): ServiceResult<T> {
  return { ok: true, value };
}

export function failed<T = never>(error: GitError): ServiceResult<T> {
  return { ok: false, error };
}

export function errorMessage(error: GitError): string {
  return error.reason || error.operation;
}
