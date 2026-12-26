import type { WatchEventDto } from "yug-git-native";
import type {
  GitCapabilities,
  GitService,
  WatchEvent,
  WatchMode,
} from "../../contracts/git";
import type { RepositoryEntry } from "../../contracts/repository";
import {
  call,
  callVoid,
  callWorktree,
  mapBranchOutcome,
  mapError,
  mapLinkedWorktree,
  mapMergeOutcome,
  mapOverview,
  mapRefresh,
  mapStashAction,
  mapStashDetail,
  mapStashEntry,
} from "./mapping";
import type { NativeGitClient } from "./types";

export type { NativeGitClient } from "./types";

const nativeCapabilities: GitCapabilities = {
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
    cloneRepository: client.cloneRepository ? (remote, destination) =>
      callVoid("克隆仓库", destination, () => client.cloneRepository!(remote, destination)) : undefined,
    revertCommit: client.revertCommit ? (id, branch, head, commit) =>
      callVoid("回退提交", commit, () => client.revertCommit!(id, branch, head, commit)) : undefined,
    launchExternalTool: client.launchExternalTool ? (id, root, relative, program, kind, line) =>
      callVoid("打开外部工具", id, () => client.launchExternalTool!(id, root, relative, program, kind, line)) : undefined,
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
    fileDiffForPreview: client.fileDiffForPreview ? (id, path, comparison, fullContext, large) =>
      call("读取完整差异", path, () => client.fileDiffForPreview!(id, path, comparison, fullContext, large),
        (result) => result.content ?? undefined) : undefined,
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
    commitFileDiffLarge: client.commitFileDiffLarge ? (id, commit, parent, path, fullContext) =>
      call("读取完整历史差异", path, () => client.commitFileDiffLarge!(id, commit, parent, path, fullContext),
        (result) => result.content ?? undefined) : undefined,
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
        ...mapRefresh(c, id, "刷新工作树"),
        verificationError: c.verificationError ? mapError(c.verificationError, "核对提交", id) : null,
      } : undefined);
    },
    previewCommit(id, draft, amend = false) {
      return call("预览提交", id, () => client.previewCommit(id, draft.message, draft.selectedPaths, amend),
        (r) => r.preview ?? undefined);
    },
    cancelPreview() {
      try {
        client.cancelPreview();
      } catch {
        // 客户端销毁或取消失败时静默忽略，下次预览会重新创建槽位。
      }
    },
    discardFile(id, path) {
      return call(
        "撤销文件改动",
        path,
        () => client.discardFile(id, path),
        (result) =>
          result.path
            ? { path: result.path, ...mapRefresh(result, id) }
            : undefined,
      );
    },
    discardHunk: client.discardHunk ? (id, path, branch, head, expected, index, large) =>
      call("撤销代码块", path, () => client.discardHunk!(id, path, branch, head, expected, index, large),
        (result) => result.path ? { path: result.path, ...mapRefresh(result, id) } : undefined) : undefined,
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
                ...mapRefresh(result, id),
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
                ...mapRefresh(result, id),
              }
            : undefined,
      );
    },
    fetch(id) {
      return call(
        "获取远端状态",
        id,
        () => client.fetch(id),
        (result) => mapRefresh(result, id),
      );
    },
    switchBranch(id, branch) {
      return call(
        "切换分支",
        branch,
        () => client.switchBranch(id, branch),
        (result) => mapBranchOutcome(result, id),
      );
    },
    createBranch(id, name) {
      return call(
        "新建分支",
        name,
        () => client.createBranch(id, name),
        (result) => mapBranchOutcome(result, id),
      );
    },
    mergeBranch(id, branch) {
      return call(
        "合并分支",
        branch,
        () => client.mergeBranch(id, branch),
        (result) => mapMergeOutcome(result, id),
      );
    },
    updateAndMergeBranch(id, branch) {
      return call(
        "更新并合入分支",
        branch,
        () => client.updateAndMergeBranch(id, branch),
        (result) => mapMergeOutcome(result, id),
      );
    },
    abortMerge(id) {
      return call(
        "中止合并",
        id,
        () => client.abortMerge(id),
        (result) => mapRefresh(result, id),
      );
    },
    deleteBranch(id, branch, force) {
      return call(
        "删除分支",
        branch,
        () => client.deleteBranch(id, branch, force),
        (result) =>
          result.branch
            ? { branch: result.branch, forced: result.forced, ...mapRefresh(result, id) }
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
  };
}
