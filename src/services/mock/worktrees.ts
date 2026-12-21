import type { GitService, LinkedWorktree } from "../../contracts/git";
import { succeeded } from "../../contracts/result";
import {
  missingRepository,
  mockError,
  normalizePath,
  notInitialized,
  repository,
  workspace,
  worktreeList,
  type MockStore,
} from "./store";

type WorktreeApi = Pick<GitService, "listWorktrees" | "createWorktree" | "removeWorktree">;

export function worktreeApi(store: MockStore): WorktreeApi {
  return {
    async listWorktrees(id) {
      if (!store.ready) return notInitialized("读取关联工作树", id);
      if (!repository(store, id)) return missingRepository("读取关联工作树", id);
      return succeeded(worktreeList(store, id).map((item) => ({ ...item })));
    },
    async createWorktree(id, branchName, _baseRef, targetPath) {
      if (!store.ready) return notInitialized("新建关联工作树", targetPath);
      if (!repository(store, id)) return missingRepository("新建关联工作树", id);
      const name = branchName.trim();
      const target = targetPath.trim();
      if (!name || !target) {
        return mockError("invalidRequest", "新建关联工作树", target, "分支名或目标目录不能为空", "补全信息后重试");
      }
      const created: LinkedWorktree = {
        path: target,
        isMain: false,
        isCurrent: false,
        headCommit:
          workspace(store, id).commits[0]?.fullSha ?? "a7f3c918e2b40c9d1a5f8e6023a19c7b4e1120af",
        branch: name,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        dirty: false,
        mergedIntoBase: false,
      };
      worktreeList(store, id).push(created);
      const w = workspace(store, id);
      if (!w.branches.includes(name)) w.branches = [name, ...w.branches];
      return succeeded({ ...created });
    },
    async removeWorktree(id, path, force, deleteBranch) {
      if (!store.ready) return notInitialized("清理关联工作树", path);
      if (!repository(store, id)) return missingRepository("清理关联工作树", id);
      const list = worktreeList(store, id);
      const idx = list.findIndex((item) => normalizePath(item.path) === normalizePath(path));
      if (idx < 0) {
        return mockError("invalidRequest", "清理关联工作树", path, "未找到目标工作树", "刷新工作树列表后重试");
      }
      const target = list[idx]!;
      if (target.isMain || target.isCurrent) {
        return mockError("invalidRequest", "清理关联工作树", path, "不能移除主工作树或当前工作树", "先切换到其他工作树");
      }
      if (target.locked) {
        return mockError("worktreeLocked", "清理关联工作树", path, target.lockReason ?? "工作树已锁定", "先在命令行解锁后再清理");
      }
      if (target.dirty && !force) {
        return mockError("worktreeDirty", "清理关联工作树", path, "该工作树存在未提交改动", "确认后可强制清理");
      }
      list.splice(idx, 1);
      const removedRepoIds: string[] = [];
      const repoIdx = store.repositories.findIndex((r) => normalizePath(r.path) === normalizePath(path));
      if (repoIdx >= 0) {
        removedRepoIds.push(store.repositories[repoIdx]!.id);
        store.repositories.splice(repoIdx, 1);
      }
      return succeeded({
        path: target.path,
        removedBranch: deleteBranch ? target.branch : null,
        branchDeleteSkippedReason: null,
        pruned: target.prunable,
        removedRepositoryIds: removedRepoIds,
      });
    },
  };
}
