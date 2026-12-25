import { expect, open, test } from "nsh/test";
import { GitClient } from "yug-git-native";
import {
  mergeWatchEvents,
  type GitService,
  type WatchEvent,
} from "../src/contracts/git";
import { shouldRefreshDiffForWatch } from "../src/app/refresh";
import contractSamples from "../src/contracts/samples.json";
import { mockService } from "../src/services/mock/service";
import { createNativeService, type NativeGitClient } from "../src/services/native/service";

interface ContractSamples {
  gitVersionPrefix: string;
  repositoriesBeforeInitialize: {
    ok: false;
    error: {
      kind: string;
      operation: string;
      target: string;
      reason: string;
      nextStep: string;
      diagnostics: string | null;
      affectedPaths: string[];
    };
  };
  repositories: { id: string; path: string; pinned: boolean }[];
}

const samples = contractSamples as ContractSamples;

function unexpected(): Promise<never> {
  return Promise.reject(new Error("unexpected bridge call"));
}

function fakeClient(samples: ContractSamples): NativeGitClient {
  let ready = false;
  return {
    async initialize() {
      ready = true;
      return { ok: true, error: null };
    },
    async gitVersion() {
      return { ok: true, version: samples.gitVersionPrefix + "2.55.0", error: null };
    },
    async repositories() {
      if (!ready) {
        return {
          ok: false,
          repositories: [],
          error: samples.repositoriesBeforeInitialize.error as never,
        };
      }
      return { ok: true, repositories: samples.repositories, error: null };
    },
    async pickFolder() {
      return { ok: true, folder: null, error: null };
    },
    openFolder: unexpected,
    activateRepository: unexpected,
    setPinned: unexpected,
    removeRepository: unexpected,
    relocateRepository: unexpected,
    history: unexpected,
    commitDetail: unexpected,
    commitFileDiff: unexpected,
    listWorktrees: unexpected,
    createWorktree: unexpected,
    removeWorktree: unexpected,
    listStashes: unexpected,
    stashDetail: unexpected,
    stashFileDiff: unexpected,
    createStash: unexpected,
    applyStash: unexpected,
    popStash: unexpected,
    dropStash: unexpected,
    loadDraft: unexpected, saveDraft: unexpected, clearDraft: unexpected,
    commit: unexpected, previewCommit: unexpected, cancelPreview() {},
    async discardFile(_id, path) {
      return {
        ok: true,
        path,
        overview: {
          head: {
            kind: "branch",
            branch: "main",
            commit: "1".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "1".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 0 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async pull() {
      return {
        ok: true,
        branch: "main",
        upstream: "origin/main",
        beforeHead: "1".repeat(40),
        afterHead: "2".repeat(40),
        updated: true,
        overview: {
          head: {
            kind: "branch",
            branch: "main",
            commit: "2".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "2".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async push() {
      return {
        ok: true,
        branch: "main",
        remote: "origin",
        remoteBranch: "origin/main",
        published: true,
        overview: {
          head: {
            kind: "branch",
            branch: "main",
            commit: "2".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "2".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async fetch() {
      return {
        ok: true,
        overview: {
          head: {
            kind: "branch",
            branch: "main",
            commit: "2".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 1 } },
          },
          branches: [
            {
              name: "main",
              commit: "2".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 1 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async switchBranch(_id, branch) {
      return {
        ok: true,
        branch,
        overview: {
          head: { kind: "branch", branch, commit: "2".repeat(40), upstream: null },
          branches: [{ name: branch, commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async createBranch(_id, name) {
      return {
        ok: true,
        branch: name,
        overview: {
          head: { kind: "branch", branch: name, commit: "2".repeat(40), upstream: null },
          branches: [{ name, commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async mergeBranch(_id, branch) {
      return {
        ok: true,
        targetBranch: branch,
        currentBranch: "main",
        conflicted: true,
        conflictedPaths: ["conflict.txt"],
        alreadyUpToDate: false,
        fastForward: false,
        updatedTarget: false,
        overview: {
          head: { kind: "branch", branch: "main", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: "merge",
          files: [
            {
              path: "conflict.txt",
              originalPath: null,
              state: { kind: "unmerged", index: "unmerged", worktree: "unmerged" },
              kind: "regular",
              eligibility: { allowed: false, blockReason: "unresolvedConflict", reasonMessage: "存在未解决冲突" },
            },
          ],
          isClean: false,
        },
        refreshError: null,
        error: null,
      };
    },
    async updateAndMergeBranch(_id, branch) {
      return {
        ok: true,
        targetBranch: branch,
        currentBranch: "feature",
        conflicted: false,
        conflictedPaths: [],
        alreadyUpToDate: false,
        fastForward: false,
        updatedTarget: true,
        overview: {
          head: { kind: "branch", branch: "feature", commit: "3".repeat(40), upstream: null },
          branches: [{ name: "feature", commit: "3".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async abortMerge() {
      return {
        ok: true,
        overview: {
          head: { kind: "branch", branch: "main", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    async deleteBranch(_id, branch, force) {
      if (!force) {
        return {
          ok: false,
          branch: null,
          forced: false,
          overview: null,
          refreshError: null,
          error: {
            kind: "branchNotMerged",
            operation: "删除分支",
            target: branch,
            reason: `分支 ${branch} 包含尚未合并的提交`,
            nextStep: "确认后可强制删除",
            diagnostics: "error: the branch is not fully merged",
            affectedPaths: [],
          },
        };
      }
      return {
        ok: true,
        branch,
        forced: true,
        overview: {
          head: { kind: "branch", branch: "main", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        },
        refreshError: null,
        error: null,
      };
    },
    fileDiff: unexpected,
    async startWatch() {
      return { ok: true, error: null };
    },
    setWatchMode() {},
    stopWatch() {},
    async stopWatchAndWait() {},
    async overview() {
      return {
        ok: true,
        overview: {
          head: {
            kind: "branch",
            branch: "main",
            commit: "1".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "1".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 0 } },
            },
          ],
          operation: null,
          files: [
            {
              path: "src/new name.ts",
              originalPath: "src/old name.ts",
              state: { kind: "changed", index: "renamed", worktree: "unchanged" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        },
        error: null,
      };
    },
  } as NativeGitClient;
}

test("真实桥接读取 Git 版本并在无数据目录时返回结构化错误", async () => {
  const client = new GitClient();
  const version = await client.gitVersion();
  expect(version.ok).toBe(true);
  expect(version.version?.startsWith(samples.gitVersionPrefix)).toBe(true);
  const before = await client.repositories();
  expect(before.ok).toBe(false);
  expect(before.error).toEqual(samples.repositoriesBeforeInitialize.error);
  const initialized = await client.initialize();
  expect(initialized.ok).toBe(false);
  expect(initialized.error?.kind).toBe("settingsReadFailed");
  expect(initialized.error?.operation).toBe("初始化本机设置");
  expect(initialized.error?.reason).toBe("当前运行环境没有可用的应用数据目录");
});

test("真实服务适配器与 Mock 共用仓库列表、概览和结构化错误样例", async () => {
  const mock: GitService = mockService();
  expect(await mock.repositories()).toEqual(samples.repositoriesBeforeInitialize);
  expect((await mock.initialize()).ok).toBe(true);
  expect(await mock.repositories()).toEqual({ ok: true, value: samples.repositories });

  const native = createNativeService(fakeClient(samples));
  expect(native.capabilities.commit).toBe(true);
  expect(native.capabilities.discard).toBe(true);
  expect(native.capabilities.remoteSync).toBe(true);
  expect(native.capabilities.branchWrite).toBe(true);
  expect(native.capabilities.fileWatch).toBe(true);
  expect(mock.capabilities.fileWatch).toBe(false);
  expect(await native.repositories()).toEqual(samples.repositoriesBeforeInitialize);
  expect((await native.initialize()).ok).toBe(true);
  expect(await native.repositories()).toEqual({ ok: true, value: samples.repositories });
  expect(await native.gitVersion()).toEqual({ ok: true, value: samples.gitVersionPrefix + "2.55.0" });
  expect(await native.pickFolder()).toEqual({ ok: true, value: null });
  const ov = await native.overview("yug-git");
  expect(ov.ok).toBe(true);
  if (ov.ok) {
    expect(ov.value.head.branch).toBe("main");
    expect(ov.value.files[0].path).toBe("src/new name.ts");
    expect(ov.value.files[0].originalPath).toBe("src/old name.ts");
    expect(ov.value.files[0].eligibility.allowed).toBe(true);
  }
  const discarded = await native.discardFile("yug-git", "src/new name.ts");
  expect(discarded.ok).toBe(true);
  if (discarded.ok) {
    expect(discarded.value.path).toBe("src/new name.ts");
    expect(discarded.value.overview?.isClean).toBe(true);
    expect(discarded.value.refreshError).toBeNull();
  }
  const pulled = await native.pull("yug-git");
  expect(pulled.ok).toBe(true);
  if (pulled.ok) {
    expect(pulled.value.updated).toBe(true);
    expect(pulled.value.upstream).toBe("origin/main");
  }
  const pushed = await native.push("yug-git");
  expect(pushed.ok).toBe(true);
  if (pushed.ok) {
    expect(pushed.value.published).toBe(true);
    expect(pushed.value.remoteBranch).toBe("origin/main");
  }
  const fetched = await native.fetch("yug-git");
  expect(fetched.ok).toBe(true);
  if (fetched.ok) {
    expect(fetched.value.overview?.head.upstream?.aheadBehind?.behind).toBe(1);
  }
  const switched = await native.switchBranch("yug-git", "dev");
  expect(switched.ok).toBe(true);
  if (switched.ok) expect(switched.value.branch).toBe("dev");
  const created = await native.createBranch("yug-git", "feat/new");
  expect(created.ok).toBe(true);
  if (created.ok) expect(created.value.branch).toBe("feat/new");
  const merged = await native.mergeBranch("yug-git", "dev");
  expect(merged.ok).toBe(true);
  if (merged.ok) {
    expect(merged.value.conflicted).toBe(true);
    expect(merged.value.conflictedPaths).toEqual(["conflict.txt"]);
    expect(merged.value.overview?.operation).toBe("merge");
  }
  const updated = await native.updateAndMergeBranch("yug-git", "main");
  expect(updated.ok).toBe(true);
  if (updated.ok) {
    expect(updated.value.updatedTarget).toBe(true);
    expect(updated.value.currentBranch).toBe("feature");
  }
  const unmergedDel = await native.deleteBranch("yug-git", "wip", false);
  expect(unmergedDel.ok).toBe(false);
  if (!unmergedDel.ok) expect(unmergedDel.error.kind).toBe("branchNotMerged");
  const forcedDel = await native.deleteBranch("yug-git", "wip", true);
  expect(forcedDel.ok).toBe(true);
  if (forcedDel.ok) expect(forcedDel.value.forced).toBe(true);
});

test("模拟服务覆盖生产写操作契约且跨仓库隔离", async () => {
  const mock: GitService = mockService();
  expect((await mock.initialize()).ok).toBe(true);
  const beforeOther = await mock.overview("yug-admin");
  expect(beforeOther.ok).toBe(true);
  if (beforeOther.ok) expect(beforeOther.value.files).toHaveLength(6);

  const preview = await mock.previewCommit("yug-tender", {
    message: "模拟提交",
    selectedPaths: ["src/WebApi/Controllers/BidController.cs"],
  });
  expect(preview.ok).toBe(true);
  if (!preview.ok) throw new Error("预览失败");
  expect(preview.value.files).toHaveLength(1);
  const receipt = await mock.commit("yug-tender", preview.value.token);
  expect(receipt.ok).toBe(true);
  if (receipt.ok) {
    expect(receipt.value.verification).toBe("matched");
    expect(receipt.value.overview?.files).toHaveLength(5);
  }
  const afterOther = await mock.overview("yug-admin");
  expect(afterOther.ok).toBe(true);
  if (afterOther.ok) expect(afterOther.value.files).toHaveLength(6);

  const pulled = await mock.pull("yug-tender");
  expect(pulled.ok).toBe(true);
  if (pulled.ok) expect(pulled.value.updated).toBe(true);
  const pushed = await mock.push("yug-tender");
  expect(pushed.ok).toBe(true);
  if (pushed.ok) expect(pushed.value.remoteBranch).toBe("origin/Tender_2");
  const fetched = await mock.fetch("yug-tender");
  expect(fetched.ok).toBe(true);
  const switched = await mock.switchBranch("yug-tender", "master");
  expect(switched.ok).toBe(true);
  if (switched.ok) expect(switched.value.branch).toBe("master");
  const created = await mock.createBranch("yug-tender", "feat/mock");
  expect(created.ok).toBe(true);
  if (created.ok) expect(created.value.branch).toBe("feat/mock");
  const merged = await mock.mergeBranch("yug-tender", "master");
  expect(merged.ok).toBe(true);
  if (merged.ok) expect(merged.value.conflicted).toBe(false);
  const updated = await mock.updateAndMergeBranch("yug-tender", "master");
  expect(updated.ok).toBe(true);
  const deleted = await mock.deleteBranch("yug-tender", "master", false);
  expect(deleted.ok).toBe(true);
  if (deleted.ok) expect(deleted.value.branch).toBe("master");
  const statusBranch = await mock.createBranch("yug-git", "feature/status");
  expect(statusBranch.ok).toBe(true);
  if (statusBranch.ok) expect(statusBranch.value.branch).toBe("feature/status");
});

test("模拟服务校验工作树与暂存仓库注册并还原暂存文件", async () => {
  const mock = mockService();
  expect((await mock.initialize()).ok).toBe(true);
  const calls = [
    () => mock.listWorktrees("missing"),
    () => mock.createWorktree("missing", "feat/x", "main", "D:/Repos/x"),
    () => mock.removeWorktree("missing", "D:/Repos/x", false, false),
    () => mock.listStashes("missing"),
    () => mock.stashDetail("missing", "any"),
    () => mock.stashFileDiff("missing", "any", "a.txt", null, "tracked"),
    () => mock.createStash("missing", "msg", false),
    () => mock.applyStash("missing", "stash@{0}", "any"),
    () => mock.popStash("missing", "stash@{0}", "any"),
    () => mock.dropStash("missing", "stash@{0}", "any"),
  ];
  for (const call of calls) {
    const result = await call();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("repositoryNotRegistered");
  }

  // 模拟服务遵守 includeUntracked=false：仅暂存已跟踪改动，保留未跟踪新增文件。
  const createdTracked = await mock.createStash("yug-admin", "仅暂存已跟踪", false);
  expect(createdTracked.ok).toBe(true);
  if (!createdTracked.ok) return;
  expect(createdTracked.value.overview?.files).toHaveLength(1);
  // 再用 includeUntracked=true 暂存剩余未跟踪文件，工作区变干净。
  const createdAll = await mock.createStash("yug-admin", "暂存未跟踪", true);
  expect(createdAll.ok).toBe(true);
  if (!createdAll.ok) return;
  expect(createdAll.value.overview?.files).toHaveLength(0);

  const listed = await mock.listStashes("yug-admin");
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  const trackedTarget = listed.value.find((entry) => entry.message === "仅暂存已跟踪");
  expect(trackedTarget).toBeTruthy();
  if (!trackedTarget) return;
  const applied = await mock.applyStash("yug-admin", trackedTarget.reference, trackedTarget.commitId);
  expect(applied.ok).toBe(true);
  if (applied.ok) expect(applied.value.overview?.files).toHaveLength(5);
  const popped = await mock.popStash("yug-admin", trackedTarget.reference, trackedTarget.commitId);
  expect(popped.ok).toBe(true);
  if (popped.ok) expect(popped.value.overview?.files).toHaveLength(5);
  const remaining = await mock.listStashes("yug-admin");
  expect(remaining.ok).toBe(true);
  if (remaining.ok) expect(remaining.value).toHaveLength(2);
});

test("模拟服务校验历史与差异初始化/注册边界并返回完整父哈希与有效时间戳", async () => {
  const uninit = mockService();
  expect((await uninit.history("yug-git", null, 0, 10, "currentHead", null, null)).ok).toBe(false);
  expect((await uninit.fileDiff("yug-git", "src/a.ts", "headToWorktree")).ok).toBe(false);
  expect((await uninit.initialize()).ok).toBe(true);
  const missingHist = await uninit.history("missing", null, 0, 10, "currentHead", null, null);
  expect(missingHist.ok).toBe(false);
  if (!missingHist.ok) expect(missingHist.error.kind).toBe("repositoryNotRegistered");
  const missingDiff = await uninit.fileDiff("missing", "src/a.ts", "headToWorktree");
  expect(missingDiff.ok).toBe(false);
  if (!missingDiff.ok) expect(missingDiff.error.kind).toBe("repositoryNotRegistered");

  // abortMerge 在无合并进行中时应拒绝而非静默成功
  const abortNoMerge = await uninit.abortMerge("yug-git");
  expect(abortNoMerge.ok).toBe(false);
  if (!abortNoMerge.ok) expect(abortNoMerge.error.kind).toBe("invalidRequest");

  const page = await uninit.history("yug-git", null, 0, 10, "allBranches", null, null);
  expect(page.ok).toBe(true);
  if (!page.ok) return;
  for (const commit of page.value.commits) {
    expect(commit.id).toHaveLength(40);
    expect(commit.authorTime).toBeGreaterThan(1_000_000_000);
    for (const parentId of commit.parentIds) {
      expect(parentId).toHaveLength(40);
    }
  }
});

test("桥接调用异常转换为通信错误", async () => {
  const broken = {
    initialize: () => Promise.reject(new Error("桥接断开")),
    gitVersion: () => Promise.reject(new Error("桥接断开")),
    repositories: () => Promise.reject(new Error("桥接断开")),
    pickFolder: () => Promise.reject(new Error("桥接断开")),
    openFolder: () => Promise.reject(new Error("桥接断开")),
    activateRepository: () => Promise.reject(new Error("桥接断开")),
    setPinned: () => Promise.reject(new Error("桥接断开")),
    removeRepository: () => Promise.reject(new Error("桥接断开")),
    relocateRepository: () => Promise.reject(new Error("桥接断开")),
    history: unexpected,
    commitDetail: unexpected,
    commitFileDiff: unexpected,
    listWorktrees: unexpected,
    createWorktree: unexpected,
    removeWorktree: unexpected,
    listStashes: unexpected,
    stashDetail: unexpected,
    stashFileDiff: unexpected,
    createStash: unexpected,
    applyStash: unexpected,
    popStash: unexpected,
    dropStash: unexpected,
    loadDraft: unexpected, saveDraft: unexpected, clearDraft: unexpected,
    commit: unexpected, previewCommit: unexpected,
    cancelPreview() { throw new Error("桥接已销毁"); },
    discardFile: () => Promise.reject(new Error("桥接断开")),
    pull: () => Promise.reject(new Error("桥接断开")),
    push: () => Promise.reject(new Error("桥接断开")),
    fetch: () => Promise.reject(new Error("桥接断开")),
    switchBranch: () => Promise.reject(new Error("桥接断开")),
    createBranch: () => Promise.reject(new Error("桥接断开")),
    mergeBranch: () => Promise.reject(new Error("桥接断开")),
    updateAndMergeBranch: () => Promise.reject(new Error("桥接断开")),
    abortMerge: () => Promise.reject(new Error("桥接断开")),
    deleteBranch: () => Promise.reject(new Error("桥接断开")),
    fileDiff: unexpected,
    startWatch: () => Promise.reject(new Error("桥接断开")),
    setWatchMode() {},
    stopWatch() {},
    stopWatchAndWait: () => Promise.resolve(),
    overview: () => Promise.reject(new Error("桥接断开")),
  } as NativeGitClient;
  const service = createNativeService(broken);
  expect(() => service.cancelPreview()).not.toThrow();
  const result = await service.gitVersion();
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.kind).toBe("communication");
    expect(result.error.operation).toBe("读取 Git 版本");
    expect(result.error.reason).toBe("桥接断开");
  }
});

test("生产入口使用真实服务，不显示模拟数据和演示控件", async () => {
  const app = await open("../App.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
  });
  await app.waitFor("当前运行环境没有可用的应用数据目录");
  await app.waitFor("重试初始化");
  expect(app.texts()).not.toContain("TenderSubmissionService.cs");
  expect(app.texts()).not.toContain("工作区干净");
  expect(app.texts()).not.toContain("模拟受阻");
  expect(app.texts()).not.toContain("模拟冲突");
});

test("监听事件合并与保守 Diff 刷新判定规则准确", () => {
  const base: WatchEvent = {
    worktreeId: "wt-1",
    worktreeChanged: true,
    gitStateChanged: false,
    gitRefsChanged: false,
    rescan: false,
    pathsOverflow: false,
    hasDirEvent: false,
    touchedPaths: ["src/a.ts"],
    degradedReason: "句柄上限",
  };
  const next: WatchEvent = {
    worktreeId: "wt-1",
    worktreeChanged: false,
    gitStateChanged: true,
    gitRefsChanged: true,
    rescan: false,
    pathsOverflow: false,
    hasDirEvent: false,
    touchedPaths: Array.from({ length: 17 }, (_, i) => `src/f${i}.ts`),
    degradedReason: null,
  };
  const merged = mergeWatchEvents(base, next);
  expect(merged.worktreeChanged).toBe(true);
  expect(merged.gitStateChanged).toBe(true);
  expect(merged.gitRefsChanged).toBe(true);
  expect(merged.pathsOverflow).toBe(true);
  expect(merged.touchedPaths).toEqual([]);
  expect(merged.degradedReason).toBe("句柄上限");

  const activeFile = {
    path: "src/new.ts",
    originalPath: "src/old.ts",
    state: { kind: "changed" as const, index: "renamed" as const, worktree: "unchanged" as const },
    kind: "regular" as const,
    eligibility: { allowed: true, blockReason: null, reasonMessage: null },
  };
  const unrelated: WatchEvent = {
    worktreeId: "wt-1",
    worktreeChanged: true,
    gitStateChanged: false,
    gitRefsChanged: false,
    rescan: false,
    pathsOverflow: false,
    hasDirEvent: false,
    touchedPaths: ["src/other.ts"],
    degradedReason: null,
  };
  expect(shouldRefreshDiffForWatch(unrelated, activeFile)).toBe(false);
  expect(shouldRefreshDiffForWatch({ ...unrelated, touchedPaths: ["src/new.ts"] }, activeFile)).toBe(true);
  expect(shouldRefreshDiffForWatch({ ...unrelated, touchedPaths: ["src/old.ts"] }, activeFile)).toBe(true);
  expect(shouldRefreshDiffForWatch({ ...unrelated, hasDirEvent: true }, activeFile)).toBe(true);
  expect(shouldRefreshDiffForWatch({ ...unrelated, pathsOverflow: true, touchedPaths: [] }, activeFile)).toBe(true);
  expect(shouldRefreshDiffForWatch({ ...unrelated, rescan: true }, activeFile)).toBe(true);
  expect(shouldRefreshDiffForWatch({ ...unrelated, gitStateChanged: true }, activeFile)).toBe(true);
});
