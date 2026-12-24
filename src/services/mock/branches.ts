import type { GitService } from "../../contracts/git";
import type { Commit } from "../../contracts/history";
import { succeeded } from "../../contracts/result";
import {
  missingRepository,
  mockError,
  notInitialized,
  repository,
  toOverview,
  workspace,
  type MockStore,
} from "./store";

type BranchApi = Pick<
  GitService,
  | "pull"
  | "push"
  | "fetch"
  | "switchBranch"
  | "createBranch"
  | "mergeBranch"
  | "updateAndMergeBranch"
  | "abortMerge"
  | "deleteBranch"
>;

function mergeMockBranch(store: MockStore, id: string, branch: string, updateFirst: boolean) {
  if (!store.ready) return notInitialized(updateFirst ? "更新并合入" : "合并分支", branch);
  if (!repository(store, id)) return missingRepository(updateFirst ? "更新并合入" : "合并分支", id);
  const w = workspace(store, id);
  if (!w.branches.includes(branch)) {
    return mockError("invalidRequest", updateFirst ? "更新并合入" : "合并分支", branch, "本地不存在该分支", "刷新分支列表后重试");
  }
  const alreadyUpToDate = branch === w.branch;
  const updatedTarget = updateFirst && !alreadyUpToDate;
  if (!alreadyUpToDate) {
    const previous = w.commits[0];
    const target = w.commits.find((commit) => commit.refs.includes(branch));
    const sha = (0xc120000 + ++store.sequence).toString(16);
    const fullSha = sha.repeat(6).slice(0, 40);
    const parents = previous ? [previous.sha] : [];
    if (target && previous && target.sha !== previous.sha) parents.push(target.sha);
    const mergeCommit: Commit = {
      sha,
      fullSha,
      subject: "合并 " + branch + " 到 " + w.branch,
      author: "我",
      date: "刚刚",
      time: "刚刚",
      current: true,
      refs: [w.branch],
      lane: 0,
      parents,
      files: [],
    };
    w.commits = [mergeCommit, ...w.commits];
    w.ahead += 1;
  }
  return succeeded({
    targetBranch: branch,
    currentBranch: w.branch,
    conflicted: false,
    conflictedPaths: [],
    alreadyUpToDate,
    fastForward: false,
    updatedTarget,
    overview: toOverview(w),
    refreshError: null,
  });
}

export function branchApi(store: MockStore): BranchApi {
  return {
    async pull(id) {
      if (!store.ready) return notInitialized("拉取更新", id);
      if (!repository(store, id)) return missingRepository("拉取更新", id);
      if (id === "legacy-sync") {
        return mockError(
          "gitCommandFailed",
          "拉取更新",
          id,
          "远程连接超时，模拟仓库 legacy-sync 当前离线",
          "检查网络连接后重试",
        );
      }
      const w = workspace(store, id);
      const beforeHead = toOverview(w).head.commit ?? "";
      const updated = w.behind > 0;
      w.behind = 0;
      const overview = toOverview(w);
      return succeeded({
        branch: w.branch,
        upstream: "origin/" + w.branch,
        beforeHead,
        afterHead: overview.head.commit ?? beforeHead,
        updated,
        overview,
        refreshError: null,
      });
    },
    async push(id) {
      if (!store.ready) return notInitialized("推送提交", id);
      if (!repository(store, id)) return missingRepository("推送提交", id);
      if (id === "legacy-sync") {
        return mockError(
          "gitCommandFailed",
          "推送提交",
          id,
          "远程连接超时，模拟仓库 legacy-sync 当前离线",
          "检查网络连接后重试",
        );
      }
      const w = workspace(store, id);
      w.ahead = 0;
      return succeeded({
        branch: w.branch,
        remote: "origin",
        remoteBranch: "origin/" + w.branch,
        published: false,
        overview: toOverview(w),
        refreshError: null,
      });
    },
    async fetch(id) {
      if (!store.ready) return notInitialized("获取远端状态", id);
      if (!repository(store, id)) return missingRepository("获取远端状态", id);
      return succeeded({ overview: toOverview(workspace(store, id)), refreshError: null });
    },
    async switchBranch(id, branch) {
      if (!store.ready) return notInitialized("切换分支", branch);
      if (!repository(store, id)) return missingRepository("切换分支", id);
      const w = workspace(store, id);
      if (!w.branches.includes(branch)) {
        return mockError("invalidRequest", "切换分支", branch, "本地不存在该分支", "刷新分支列表后重新选择");
      }
      w.branch = branch;
      return succeeded({ branch, overview: toOverview(w), refreshError: null });
    },
    async createBranch(id, name) {
      if (!store.ready) return notInitialized("新建分支", name);
      if (!repository(store, id)) return missingRepository("新建分支", id);
      const w = workspace(store, id);
      const trimmed = name.trim();
      if (!trimmed || /\s/.test(trimmed) || w.branches.includes(trimmed)) {
        return mockError(
          "invalidRequest",
          "新建分支",
          name,
          "分支名为空、重复或包含空白字符",
          "修改分支名称后重试",
        );
      }
      w.branches = [trimmed, ...w.branches];
      w.branch = trimmed;
      return succeeded({ branch: trimmed, overview: toOverview(w), refreshError: null });
    },
    async mergeBranch(id, branch) {
      return mergeMockBranch(store, id, branch, false);
    },
    async updateAndMergeBranch(id, branch) {
      return mergeMockBranch(store, id, branch, true);
    },
    async abortMerge(id) {
      if (!store.ready) return notInitialized("中止合并", id);
      if (!repository(store, id)) return missingRepository("中止合并", id);
      const w = workspace(store, id);
      if (w.operation !== "merge") {
        return mockError(
          "invalidRequest",
          "中止合并",
          id,
          "当前工作树没有进行中的合并操作",
          "刷新状态后重试",
        );
      }
      w.operation = null;
      return succeeded({ overview: toOverview(w), refreshError: null });
    },
    async deleteBranch(id, branch, force) {
      if (!store.ready) return notInitialized("删除分支", branch);
      if (!repository(store, id)) return missingRepository("删除分支", id);
      const w = workspace(store, id);
      if (branch === w.branch) {
        return mockError("invalidRequest", "删除分支", branch, "不能删除当前分支", "切换到其他分支后再删除");
      }
      if (!w.branches.includes(branch)) {
        return mockError("invalidRequest", "删除分支", branch, "本地不存在该分支", "刷新分支列表后重试");
      }
      w.branches = w.branches.filter((name) => name !== branch);
      w.commits = w.commits.map((commit) => ({
        ...commit,
        refs: commit.refs.filter((ref) => ref !== branch),
      }));
      return succeeded({
        branch,
        forced: force,
        overview: toOverview(w),
        refreshError: null,
      });
    },
  };
}
