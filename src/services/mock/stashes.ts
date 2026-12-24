import type { GitService, StashEntry, StashFileSource } from "../../contracts/git";
import { pathOf } from "../../contracts/diff";
import { succeeded } from "../../contracts/result";
import {
  missingRepository,
  mockError,
  notInitialized,
  reindexStashes,
  repository,
  restoreStashFiles,
  stashDetailOf,
  stashFile,
  stashList,
  toOverview,
  workspace,
  type MockStore,
} from "./store";

type StashApi = Pick<
  GitService,
  | "listStashes"
  | "stashDetail"
  | "stashFileDiff"
  | "createStash"
  | "applyStash"
  | "popStash"
  | "dropStash"
>;

export function stashApi(store: MockStore): StashApi {
  return {
    async listStashes(id) {
      if (!store.ready) return notInitialized("读取暂存列表", id);
      if (!repository(store, id)) return missingRepository("读取暂存列表", id);
      return succeeded(stashList(store, id).map((item) => ({ ...item.entry })));
    },
    async stashDetail(id, commitId) {
      if (!store.ready) return notInitialized("读取暂存详情", commitId);
      if (!repository(store, id)) return missingRepository("读取暂存详情", id);
      const found = stashList(store, id).find((item) => item.entry.commitId === commitId);
      if (!found) {
        return mockError("invalidRequest", "读取暂存详情", commitId, "暂存记录不存在", "刷新暂存箱后重试");
      }
      return succeeded(stashDetailOf(found));
    },
    async stashFileDiff(id, commitId, path, _originalPath, source, _fullContext = false) {
      if (!store.ready) return notInitialized("读取暂存文件差异", path);
      if (!repository(store, id)) return missingRepository("读取暂存文件差异", id);
      const files = stashList(store, id).find((item) => item.entry.commitId === commitId)?.files;
      const found =
        files?.find((f) => f.path === path && f.source === source) ??
        files?.find((f) => f.path === path);
      if (!found) {
        return mockError("invalidRequest", "读取暂存文件差异", path, "暂存中不存在该文件", "刷新暂存详情");
      }
      return succeeded({ kind: "text" as const, text: found.patch, truncated: false });
    },
    async createStash(id, message, includeUntracked) {
      if (!store.ready) return notInitialized("创建暂存", id);
      if (!repository(store, id)) return missingRepository("创建暂存", id);
      const w = workspace(store, id);
      const stashedFiles = includeUntracked
        ? w.files
        : w.files.filter((file) => file.status !== "A");
      if (!stashedFiles.length) {
        return mockError("invalidRequest", "创建暂存", id, "工作区干净，没有可暂存的改动", "修改文件后再暂存");
      }
      const commitId = (0xa0000000 + store.stashSeq++).toString(16).padEnd(40, "0");
      const entry: StashEntry = {
        index: 0,
        reference: "stash@{0}",
        commitId,
        branch: w.branch,
        message: message?.trim() || `WIP on ${w.branch}`,
        createdAt: Math.floor(Date.now() / 1000),
      };
      const files = stashedFiles.map((file) => {
        const source: StashFileSource = file.status === "A" ? "untracked" : "tracked";
        return stashFile({ ...file }, source);
      });
      stashList(store, id).unshift({ entry, files });
      reindexStashes(store, id);
      w.files = includeUntracked ? [] : w.files.filter((file) => file.status === "A");
      return succeeded({
        reference: "stash@{0}",
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(w),
        refreshError: null,
      });
    },
    async applyStash(id, reference, commitId) {
      if (!store.ready) return notInitialized("应用暂存", reference);
      if (!repository(store, id)) return missingRepository("应用暂存", id);
      const found = stashList(store, id).find(
        (item) => item.entry.reference === reference && item.entry.commitId === commitId,
      );
      if (!found) {
        return mockError("versionChanged", "应用暂存", reference, "暂存列表已变化", "刷新暂存箱后重试");
      }
      restoreStashFiles(store, id, found);
      return succeeded({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(workspace(store, id)),
        refreshError: null,
      });
    },
    async popStash(id, reference, commitId) {
      if (!store.ready) return notInitialized("弹出暂存", reference);
      if (!repository(store, id)) return missingRepository("弹出暂存", id);
      const list = stashList(store, id);
      const idx = list.findIndex((item) => item.entry.reference === reference && item.entry.commitId === commitId);
      if (idx < 0) {
        return mockError("versionChanged", "弹出暂存", reference, "暂存列表已变化", "刷新暂存箱后重试");
      }
      const found = list[idx]!;
      restoreStashFiles(store, id, found);
      list.splice(idx, 1);
      reindexStashes(store, id);
      return succeeded({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(workspace(store, id)),
        refreshError: null,
      });
    },
    async dropStash(id, reference, commitId) {
      if (!store.ready) return notInitialized("删除暂存", reference);
      if (!repository(store, id)) return missingRepository("删除暂存", id);
      const list = stashList(store, id);
      const idx = list.findIndex((item) => item.entry.reference === reference && item.entry.commitId === commitId);
      if (idx < 0) {
        return mockError("versionChanged", "删除暂存", reference, "暂存列表已变化", "刷新暂存箱后重试");
      }
      list.splice(idx, 1);
      reindexStashes(store, id);
      return succeeded({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(workspace(store, id)),
        refreshError: null,
      });
    },
  };
}
