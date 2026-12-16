import type { GitClient, GitError as NativeGitError } from "yug-git-native";
import type { GitService } from "../../contracts/git";
import type { RepositoryEntry, WorktreeInfo } from "../../contracts/repository";
import {
  failed,
  succeeded,
  type GitError,
  type ServiceResult,
} from "../../contracts/result";
import type { Action, Workspace } from "../../contracts/workspace";

export type NativeGitClient = Pick<
  GitClient,
  | "initialize"
  | "gitVersion"
  | "repositories"
  | "openFolder"
  | "activateRepository"
  | "setPinned"
  | "removeRepository"
  | "relocateRepository"
>;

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

function unsupported(operation: string, target: string): GitError {
  return {
    kind: "unsupported",
    operation,
    target,
    reason: "本机 Git 工作区读取尚未接入",
    nextStep: "当前可使用仓库列表；工作区读取功能可用后再打开该仓库",
    diagnostics: null,
    affectedPaths: [],
  };
}

function mapError(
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

function exceptionReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function callVoid(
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

async function call<TResult extends { ok: boolean; error?: NativeGitError | null }, T>(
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

export function createNativeService(client: NativeGitClient): GitService {
  return {
    initialize() {
      return callVoid("初始化本机设置", "应用数据目录", () => client.initialize());
    },
    gitVersion() {
      return call(
        "读取 Git 版本",
        "Git 服务",
        () => client.gitVersion(),
        (result) => result.version ?? undefined,
      );
    },
    repositories() {
      return call<Awaited<ReturnType<NativeGitClient["repositories"]>>, RepositoryEntry[]>(
        "读取仓库列表",
        "Git 服务",
        () => client.repositories(),
        (result) => result.repositories.map((repo) => ({ ...repo })),
      );
    },
    openFolder(folder) {
      return callWorktree("打开工作树", folder, () => client.openFolder(folder));
    },
    activateRepository(id) {
      return callWorktree("切换仓库", id, () => client.activateRepository(id));
    },
    setPinned(id, pinned) {
      return callVoid("更新仓库置顶", id, () => client.setPinned(id, pinned));
    },
    removeRepository(id) {
      return callVoid("从列表移除仓库", id, () => client.removeRepository(id));
    },
    relocateRepository(id, folder) {
      return callWorktree("重新定位仓库", id, () => client.relocateRepository(id, folder));
    },
    async read(id) {
      return failed(unsupported("读取工作区", id));
    },
    async execute(id, _action: Action) {
      return failed<Workspace>(unsupported("执行工作区操作", id));
    },
  };
}

function callWorktree(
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
