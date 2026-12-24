import type { GitService } from "../../contracts/git";
import { pathOf } from "../../contracts/diff";
import { succeeded } from "../../contracts/result";
import {
  mockError,
  mockGitVersion,
  missingRepository,
  normalizePath,
  notInitialized,
  repository,
  toOverview,
  workspace,
  worktreeInfo,
  type MockStore,
} from "./store";

type RepositoryApi = Pick<
  GitService,
  | "initialize"
  | "gitVersion"
  | "repositories"
  | "pickFolder"
  | "openFolder"
  | "activateRepository"
  | "setPinned"
  | "removeRepository"
  | "relocateRepository"
  | "overview"
  | "fileDiff"
  | "discardFile"
>;

export function repositoryApi(store: MockStore): RepositoryApi {
  return {
    async initialize() {
      store.ready = true;
      return succeeded(undefined);
    },
    async gitVersion() {
      return succeeded(mockGitVersion);
    },
    async repositories() {
      if (!store.ready) return notInitialized("读取仓库列表", "Git 服务");
      const sorted = [
        ...store.repositories.filter((repo) => repo.pinned),
        ...store.repositories.filter((repo) => !repo.pinned),
      ];
      return succeeded(sorted.map((repo) => ({ ...repo })));
    },
    async pickFolder() {
      return succeeded(null);
    },
    async openFolder(folder) {
      if (!store.ready) return notInitialized("打开工作树", folder);
      const target = folder.trim();
      if (!target) {
        return mockError("invalidRequest", "打开工作树", folder, "未指定仓库目录", "选择一个 Git 工作树目录");
      }
      const existing = store.repositories.find(
        (repo) => normalizePath(repo.path) === normalizePath(target),
      );
      if (existing) return succeeded(worktreeInfo(existing));
      const base =
        target
          .replaceAll("\\", "/")
          .replace(/\/+$/, "")
          .split("/")
          .pop() || "repo";
      let id = base;
      for (let suffix = 2; repository(store, id); suffix++) id = base + "-" + suffix;
      const entry = { id, path: target, pinned: false };
      store.repositories.push(entry);
      return succeeded(worktreeInfo(entry));
    },
    async activateRepository(id) {
      if (!store.ready) return notInitialized("切换仓库", id);
      const entry = repository(store, id);
      if (!entry) return missingRepository("切换仓库", id);
      return succeeded(worktreeInfo(entry));
    },
    async setPinned(id, pinned) {
      if (!store.ready) return notInitialized("更新仓库置顶", id);
      const entry = repository(store, id);
      if (!entry) return missingRepository("更新仓库置顶", id);
      entry.pinned = pinned;
      return succeeded(undefined);
    },
    async removeRepository(id) {
      if (!store.ready) return notInitialized("从列表移除仓库", id);
      const position = store.repositories.findIndex((repo) => repo.id === id);
      if (position < 0) return missingRepository("从列表移除仓库", id);
      store.repositories.splice(position, 1);
      store.workspaces.delete(id);
      store.drafts.delete(id);
      store.previews.delete(id);
      store.worktreesByRepo.delete(id);
      store.stashesByRepo.delete(id);
      return succeeded(undefined);
    },
    async relocateRepository(id, folder) {
      if (!store.ready) return notInitialized("重新定位仓库", id);
      const entry = repository(store, id);
      if (!entry) return missingRepository("重新定位仓库", id);
      const target = folder.trim();
      if (!target) {
        return mockError("invalidRequest", "重新定位仓库", id, "未指定仓库目录", "选择一个 Git 工作树目录");
      }
      const occupied = store.repositories.find(
        (repo) => repo.id !== id && normalizePath(repo.path) === normalizePath(target),
      );
      if (occupied) {
        return mockError(
          "repositoryPathConflict",
          "重新定位仓库",
          target,
          "该目录已是仓库 " + occupied.id + " 的工作树",
          "先移除列表中的另一个条目，或选择其他目录",
        );
      }
      entry.path = target;
      return succeeded(worktreeInfo(entry));
    },
    async overview(id) {
      if (!store.ready) return notInitialized("刷新工作树概览", id);
      if (!repository(store, id)) return missingRepository("刷新工作树概览", id);
      return succeeded(toOverview(workspace(store, id)));
    },
    async fileDiff(id, path, _comparison, fullContext = false) {
      if (!store.ready) return notInitialized("读取差异", path);
      if (!repository(store, id)) return missingRepository("读取差异", id);
      const file = workspace(store, id).files.find((f) => pathOf(f) === path);
      if (!file) return mockError("invalidRequest", "读取差异", path, "文件不存在", "刷新列表");
      return succeeded({
        kind: "text" as const,
        text: fullContext && file.expandedPatch ? file.expandedPatch : file.patch,
        truncated: false,
      });
    },
    async discardFile(id, path) {
      if (!store.ready) return notInitialized("撤销文件改动", path);
      if (!repository(store, id)) return missingRepository("撤销文件改动", id);
      const current = workspace(store, id);
      if (!current.files.some((f) => pathOf(f) === path)) {
        return mockError("invalidRequest", "撤销文件改动", path, "当前工作树状态中没有该文件", "刷新文件列表后重试");
      }
      const next = { ...current, files: current.files.filter((f) => pathOf(f) !== path) };
      store.workspaces.set(id, next);
      return succeeded({ path, overview: toOverview(next), refreshError: null });
    },
  };
}
