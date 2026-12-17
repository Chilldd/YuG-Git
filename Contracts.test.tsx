import { expect, open, test } from "nsh/test";
import { GitClient } from "yug-git-native";
import type { GitService } from "./src/contracts/git";
import contractSamples from "./src/contracts/samples.json";
import { mockService } from "./src/services/mock/service";
import { createNativeService, type NativeGitClient } from "./src/services/native/service";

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
    fileDiff: unexpected,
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
  expect(mock.capabilities.demoControls).toBe(true);

  const native = createNativeService(fakeClient(samples));
  expect(native.capabilities.demoControls).toBe(false);
  expect(native.capabilities.commit).toBe(true);
  expect(native.capabilities.discard).toBe(true);
  expect(native.capabilities.remoteSync).toBe(true);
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
    loadDraft: unexpected, saveDraft: unexpected, clearDraft: unexpected,
    commit: unexpected, previewCommit: unexpected, cancelPreview() {},
    discardFile: () => Promise.reject(new Error("桥接断开")),
    pull: () => Promise.reject(new Error("桥接断开")),
    push: () => Promise.reject(new Error("桥接断开")),
    fetch: () => Promise.reject(new Error("桥接断开")),
    fileDiff: unexpected,
    overview: () => Promise.reject(new Error("桥接断开")),
  } as NativeGitClient;
  const service = createNativeService(broken);
  const result = await service.gitVersion();
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.kind).toBe("communication");
    expect(result.error.operation).toBe("读取 Git 版本");
    expect(result.error.reason).toBe("桥接断开");
  }
});

test("生产入口使用真实服务，不显示模拟数据和演示控件", async () => {
  const app = await open("./App.tsx", {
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
