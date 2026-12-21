import type {
  GitClient,
  GitError as NativeGitError,
  LinkedWorktreeDto,
  StashActionOutcome,
  StashDetailDto,
  StashEntryDto,
  UpstreamTrackingDto,
  WatchEventDto,
  WorkspaceOverviewDto,
} from "yug-git-native";
import type {
  GitCapabilities,
  GitService,
  LinkedWorktree,
  StashActionResult,
  StashDetail,
  StashEntry,
  WatchEvent,
  WatchMode,
} from "../../contracts/git";
import type { UpstreamTracking, WorkspaceOverview } from "../../contracts/overview";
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
  | "commit" | "loadDraft" | "saveDraft" | "clearDraft" | "previewCommit" | "cancelPreview"
  | "discardFile" | "pull" | "push" | "fetch"
  | "switchBranch" | "createBranch" | "mergeBranch" | "updateAndMergeBranch" | "deleteBranch"
  | "listWorktrees" | "createWorktree" | "removeWorktree"
  | "listStashes" | "stashDetail" | "stashFileDiff"
  | "createStash" | "applyStash" | "popStash" | "dropStash"
  | "initialize"
  | "gitVersion"
  | "repositories"
  | "pickFolder"
  | "openFolder"
  | "activateRepository"
  | "setPinned"
  | "removeRepository"
  | "relocateRepository"
  | "history"
  | "commitDetail"
  | "commitFileDiff"
  | "fileDiff"
  | "overview"
  | "startWatch"
  | "setWatchMode"
  | "stopWatch"
  | "stopWatchAndWait"
>;

const nativeCapabilities: GitCapabilities = {
  demoControls: false,
  branchWrite: true,
  remoteSync: true,
  discard: true,
  commit: true,
  history: true,
  fileWatch: true,
  worktreeManage: true,
  stash: true,
  historyFilter: true,
  diffContextExpand: true,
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

function unsupported(operation: string, target: string): GitError {
  return {
    kind: "unsupported",
    operation,
    target,
    reason: "暂不支持该操作",
    nextStep: "请使用其他 Git 工具完成该操作",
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

function mapUpstream(upstream: UpstreamTrackingDto | null | undefined): UpstreamTracking | null {
  if (!upstream) return null;
  return {
    name: upstream.name,
    aheadBehind: upstream.aheadBehind
      ? { ahead: upstream.aheadBehind.ahead, behind: upstream.aheadBehind.behind }
      : null,
  };
}

function mapOverview(dto: WorkspaceOverviewDto): WorkspaceOverview {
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

function mapLinkedWorktree(dto: LinkedWorktreeDto): LinkedWorktree {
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

function mapStashEntry(dto: StashEntryDto): StashEntry {
  return {
    index: dto.index,
    reference: dto.reference,
    commitId: dto.commitId,
    branch: dto.branch ?? null,
    message: dto.message,
    createdAt: dto.createdAt,
  };
}

function mapStashDetail(dto: StashDetailDto): StashDetail {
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

function mapStashAction(
  result: StashActionOutcome,
  id: string,
): StashActionResult | undefined {
  if (result.reference === null || result.reference === undefined) return undefined;
  return {
    reference: result.reference,
    conflicted: result.conflicted,
    conflictedPaths: [...result.conflictedPaths],
    partialWarning: result.partialWarning ?? null,
    overview: result.overview ? mapOverview(result.overview) : null,
    refreshError: result.refreshError
      ? mapError(result.refreshError, "刷新工作树概览", id)
      : null,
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
    capabilities: nativeCapabilities,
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
    pickFolder() {
      return call(
        "选择仓库目录",
        "系统目录选择框",
        () => client.pickFolder(),
        (result) => result.folder ?? null,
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
    overview(id) {
      return call(
        "刷新工作树概览",
        id,
        () => client.overview(id),
        (result) => (result.overview ? mapOverview(result.overview) : undefined),
      );
    },
    fileDiff(id, path, comparison, fullContext = false) {
      return call("读取文件差异", path, () => client.fileDiff(id, path, comparison, fullContext),
        (result) => result.content ?? undefined);
    },
    history(id, start, offset, limit, scope, branch, query) {
      return call(
        "读取历史",
        id,
        () => client.history(id, start, offset, limit, scope ?? null, branch ?? null, query ?? null),
        (result) => result.page ?? undefined,
      );
    },
    commitDetail(id, commit, parent = null) {
      return call("读取提交详情", commit, () => client.commitDetail(id, commit, parent),
        (result) => result.detail ?? undefined);
    },
    commitFileDiff(id, commit, parent, path, fullContext = false) {
      return call(
        "读取历史差异",
        path,
        () => client.commitFileDiff(id, commit, parent, path, fullContext),
        (result) => result.content ?? undefined,
      );
    },
    loadDraft(id) {
      return call("读取提交草稿", id, () => client.loadDraft(id), (r) => r.draft ?? null);
    },
    saveDraft(id, draft) {
      return callVoid("保存提交草稿", id, () => client.saveDraft(id, draft.message, draft.selectedPaths));
    },
    clearDraft(id) {
      return callVoid("清除提交草稿", id, () => client.clearDraft(id));
    },
    commit(id, token) {
      return call("提交", id, () => client.commit(id, token), ({ committed: c }) => c ? {
        ...c,
        overview: c.overview ? mapOverview(c.overview) : null,
        refreshError: c.refreshError ? mapError(c.refreshError, "刷新工作树", id) : null,
        verificationError: c.verificationError ? mapError(c.verificationError, "核对提交", id) : null,
      } : undefined);
    },
    previewCommit(id, draft, amend = false) {
      return call("预览提交", id, () => client.previewCommit(id, draft.message, draft.selectedPaths, amend),
        (r) => r.preview ?? undefined);
    },
    cancelPreview: () => client.cancelPreview(),
    discardFile(id, path) {
      return call(
        "撤销文件改动",
        path,
        () => client.discardFile(id, path),
        (result) =>
          result.path
            ? {
                path: result.path,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    pull(id) {
      return call(
        "拉取更新",
        id,
        () => client.pull(id),
        (result) =>
          result.branch && result.upstream && result.beforeHead && result.afterHead
            ? {
                branch: result.branch,
                upstream: result.upstream,
                beforeHead: result.beforeHead,
                afterHead: result.afterHead,
                updated: result.updated,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    push(id) {
      return call(
        "推送提交",
        id,
        () => client.push(id),
        (result) =>
          result.branch && result.remoteBranch
            ? {
                branch: result.branch,
                remote: result.remote ?? "",
                remoteBranch: result.remoteBranch,
                published: result.published,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    fetch(id) {
      return call(
        "获取远端状态",
        id,
        () => client.fetch(id),
        (result) => ({
          overview: result.overview ? mapOverview(result.overview) : null,
          refreshError: result.refreshError
            ? mapError(result.refreshError, "刷新工作树概览", id)
            : null,
        }),
      );
    },
    switchBranch(id, branch) {
      return call(
        "切换分支",
        branch,
        () => client.switchBranch(id, branch),
        (result) =>
          result.branch
            ? {
                branch: result.branch,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    createBranch(id, name) {
      return call(
        "新建分支",
        name,
        () => client.createBranch(id, name),
        (result) =>
          result.branch
            ? {
                branch: result.branch,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    mergeBranch(id, branch) {
      return call(
        "合并分支",
        branch,
        () => client.mergeBranch(id, branch),
        (result) =>
          result.targetBranch && result.currentBranch
            ? {
                targetBranch: result.targetBranch,
                currentBranch: result.currentBranch,
                conflicted: result.conflicted,
                conflictedPaths: [...result.conflictedPaths],
                alreadyUpToDate: result.alreadyUpToDate,
                fastForward: result.fastForward,
                updatedTarget: result.updatedTarget,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    updateAndMergeBranch(id, branch) {
      return call(
        "更新并合入分支",
        branch,
        () => client.updateAndMergeBranch(id, branch),
        (result) =>
          result.targetBranch && result.currentBranch
            ? {
                targetBranch: result.targetBranch,
                currentBranch: result.currentBranch,
                conflicted: result.conflicted,
                conflictedPaths: [...result.conflictedPaths],
                alreadyUpToDate: result.alreadyUpToDate,
                fastForward: result.fastForward,
                updatedTarget: result.updatedTarget,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    deleteBranch(id, branch, force) {
      return call(
        "删除分支",
        branch,
        () => client.deleteBranch(id, branch, force),
        (result) =>
          result.branch
            ? {
                branch: result.branch,
                forced: result.forced,
                overview: result.overview ? mapOverview(result.overview) : null,
                refreshError: result.refreshError
                  ? mapError(result.refreshError, "刷新工作树概览", id)
                  : null,
              }
            : undefined,
      );
    },
    listWorktrees(id) {
      return call(
        "读取关联工作树",
        id,
        () => client.listWorktrees(id),
        (result) => result.worktrees.map(mapLinkedWorktree),
      );
    },
    createWorktree(id, branchName, baseRef, targetPath) {
      return call(
        "新建关联工作树",
        targetPath,
        () => client.createWorktree(id, branchName, baseRef, targetPath),
        (result) => (result.worktree ? mapLinkedWorktree(result.worktree) : undefined),
      );
    },
    removeWorktree(id, path, force, deleteBranch) {
      return call(
        "清理关联工作树",
        path,
        () => client.removeWorktree(id, path, force, deleteBranch),
        (result) =>
          result.path
            ? {
                path: result.path,
                removedBranch: result.removedBranch ?? null,
                branchDeleteSkippedReason: result.branchDeleteSkippedReason ?? null,
                pruned: result.pruned,
                removedRepositoryIds: [...result.removedRepositoryIds],
              }
            : undefined,
      );
    },
    listStashes(id) {
      return call(
        "读取暂存列表",
        id,
        () => client.listStashes(id),
        (result) => result.stashes.map(mapStashEntry),
      );
    },
    stashDetail(id, commitId) {
      return call(
        "读取暂存详情",
        commitId,
        () => client.stashDetail(id, commitId),
        (result) => (result.detail ? mapStashDetail(result.detail) : undefined),
      );
    },
    stashFileDiff(id, commitId, path, originalPath, source, fullContext = false) {
      return call(
        "读取暂存文件差异",
        path,
        () => client.stashFileDiff(id, commitId, path, originalPath, source, fullContext),
        (result) => result.content ?? undefined,
      );
    },
    createStash(id, message, includeUntracked) {
      return call(
        "创建暂存",
        id,
        () => client.createStash(id, message, includeUntracked),
        (result) => mapStashAction(result, id),
      );
    },
    applyStash(id, reference, commitId) {
      return call(
        "应用暂存",
        reference,
        () => client.applyStash(id, reference, commitId),
        (result) => mapStashAction(result, id),
      );
    },
    popStash(id, reference, commitId) {
      return call(
        "弹出暂存",
        reference,
        () => client.popStash(id, reference, commitId),
        (result) => mapStashAction(result, id),
      );
    },
    dropStash(id, reference, commitId) {
      return call(
        "删除暂存",
        reference,
        () => client.dropStash(id, reference, commitId),
        (result) => mapStashAction(result, id),
      );
    },
    startWatch(id: string, mode: WatchMode, onEvent: (event: WatchEvent) => void) {
      return callVoid("启动文件系统监听", id, () =>
        client.startWatch(id, mode, (dto: WatchEventDto) => {
          onEvent({
            worktreeId: dto.worktreeId,
            worktreeChanged: dto.worktreeChanged,
            gitStateChanged: dto.gitStateChanged,
            gitRefsChanged: dto.gitRefsChanged,
            rescan: dto.rescan,
            pathsOverflow: dto.pathsOverflow,
            hasDirEvent: dto.hasDirEvent,
            touchedPaths: [...dto.touchedPaths],
            degradedReason: dto.degradedReason ?? null,
          });
        }),
      );
    },
    setWatchMode(id: string, mode: WatchMode) {
      try {
        client.setWatchMode(id, mode);
      } catch {
        // 客户端销毁或切换档位失败时静默忽略，等待下一次重启监听。
      }
    },
    stopWatch() {
      try {
        client.stopWatch();
      } catch {
        // 停止监听保持幂等。
      }
    },
    async stopWatchAndWait() {
      try {
        await client.stopWatchAndWait();
      } catch {
        // 停止监听保持幂等。
      }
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
