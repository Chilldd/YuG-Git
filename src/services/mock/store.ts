import type { Draft } from "../../contracts/commit";
import type {
  LinkedWorktree,
  StashDetail,
  StashEntry,
  StashFileChange,
  StashFileSource,
} from "../../contracts/git";
import { pathOf, type Change } from "../../contracts/diff";
import type { Commit } from "../../contracts/history";
import type { FileStatus, WorkspaceOverview } from "../../contracts/overview";
import type { RepositoryEntry, WorktreeInfo } from "../../contracts/repository";
import { failed, type GitErrorKind, type ServiceResult } from "../../contracts/result";
import { repos, changes, branches, history } from "./fixtures";

export interface MockWorkspace {
  branch: string;
  branches: string[];
  files: Change[];
  commits: Commit[];
  operation: "merge" | "rebase" | "cherryPick" | "revert" | null;
  ahead: number;
  behind: number;
}

export interface MockStashFile extends StashFileChange {
  patch: string;
  change: Change;
}

export interface MockStash {
  entry: StashEntry;
  files: MockStashFile[];
}

export interface MockStore {
  repositories: RepositoryEntry[];
  drafts: Map<string, Draft>;
  workspaces: Map<string, MockWorkspace>;
  previews: Map<string, { token: string; draft: Draft; amend: boolean }>;
  worktreesByRepo: Map<string, LinkedWorktree[]>;
  stashesByRepo: Map<string, MockStash[]>;
  sequence: number;
  stashSeq: number;
  ready: boolean;
}

export const mockGitVersion = "git version 2.55.0.windows.3";

export function createMockStore(): MockStore {
  return {
    repositories: repos.map((repo) => ({ ...repo })),
    drafts: new Map(),
    workspaces: new Map(),
    previews: new Map(),
    worktreesByRepo: new Map(),
    stashesByRepo: new Map(),
    sequence: 0,
    stashSeq: 1,
    ready: false,
  };
}

const MOCK_BASE_EPOCH_SEC = 1_760_000_000;

export function summary(c: Commit, commits?: readonly Commit[], index = 0) {
  const resolveParent = (sha: string) => {
    if (sha.length >= 40) return sha;
    const found = commits?.find((item) => item.sha === sha || item.fullSha.startsWith(sha));
    return found ? found.fullSha : sha.padEnd(40, "0");
  };
  return {
    id: c.fullSha,
    parentIds: c.parents.map(resolveParent),
    branches: c.refs,
    tags: [],
    authorName: c.author,
    authorEmail: "",
    authorTime: MOCK_BASE_EPOCH_SEC - index * 3600,
    message: c.subject,
  };
}

export function toFileStatus(file: Change): FileStatus {
  const worktree = file.status === "A" ? "added" : file.status === "D" ? "deleted" : "modified";
  return {
    path: pathOf(file),
    originalPath: null,
    state:
      file.status === "A"
        ? { kind: "untracked", index: null, worktree: null }
        : { kind: "changed", index: "unchanged", worktree },
    kind: "regular",
    eligibility: { allowed: true, blockReason: null, reasonMessage: null },
  };
}

export function toOverview(w: MockWorkspace): WorkspaceOverview {
  const headCommit = w.commits[0]?.fullSha ?? null;
  const upstream = {
    name: "origin/" + w.branch,
    aheadBehind: { ahead: w.ahead, behind: w.behind },
  };
  return {
    head: {
      kind: headCommit ? "branch" : "unborn",
      branch: w.branch,
      commit: headCommit,
      upstream: headCommit ? upstream : null,
    },
    branches: w.branches.map((name) => ({
      name,
      commit: headCommit ?? "0".repeat(40),
      isCurrent: name === w.branch,
      upstream: name === w.branch ? upstream : null,
    })),
    operation: w.operation,
    files: w.files.map(toFileStatus),
    isClean: w.files.length === 0,
  };
}

export function mockError(
  kind: GitErrorKind,
  operation: string,
  target: string,
  reason: string,
  nextStep: string,
): ServiceResult<never> {
  return failed({ kind, operation, target, reason, nextStep, diagnostics: null, affectedPaths: [] });
}

export function notInitialized(operation: string, target: string) {
  return mockError(
    "notInitialized",
    operation,
    target,
    "本机 Git 服务尚未初始化",
    "先初始化 Git 服务，再重试当前操作",
  );
}

export function normalizePath(value: string) {
  return value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

export function repository(store: MockStore, id: string) {
  return store.repositories.find((repo) => repo.id === id);
}

export function missingRepository(operation: string, id: string) {
  return mockError(
    "repositoryNotRegistered",
    operation,
    id,
    "仓库列表中不存在该工作树",
    "刷新仓库列表后重新选择",
  );
}

export function workspace(store: MockStore, id: string): MockWorkspace {
  let w = store.workspaces.get(id);
  if (!w) {
    w = {
      branch: branches[0] ?? "main",
      branches: [...branches],
      files: changes.map((file) => ({ ...file })),
      commits: history.map((commit) => ({
        ...commit,
        parents: [...commit.parents],
        refs: [...commit.refs],
        files: commit.files.map((file) => ({ ...file })),
      })),
      operation: null,
      ahead: 1,
      behind: 2,
    };
    store.workspaces.set(id, w);
  }
  return w;
}

export function worktreeInfo(entry: RepositoryEntry): WorktreeInfo {
  return { id: entry.id, root: entry.path };
}

export function worktreeList(store: MockStore, id: string): LinkedWorktree[] {
  let list = store.worktreesByRepo.get(id);
  if (!list) {
    const entry = repository(store, id);
    const basePath = entry?.path ?? `D:/WorkSpace/YuG/${id}`;
    const w = workspace(store, id);
    const headSha = w.commits[0]?.fullSha ?? "a7f3c918e2b40c9d1a5f8e6023a19c7b4e1120af";
    list = [
      {
        path: basePath,
        isMain: true,
        isCurrent: true,
        headCommit: headSha,
        branch: w.branch,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        dirty: w.files.length > 0,
        mergedIntoBase: null,
      },
      {
        path: `${basePath}-export-pdf`,
        isMain: false,
        isCurrent: false,
        headCommit: "7a41e0914d3c8e72b901f654a2e8c130d97b54a2",
        branch: "feat/export-pdf",
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        dirty: false,
        mergedIntoBase: true,
      },
    ];
    store.worktreesByRepo.set(id, list);
  }
  return list;
}

export function stashFile(change: Change, source: StashFileSource): MockStashFile {
  return {
    path: pathOf(change),
    originalPath: change.originalPath ?? null,
    status: change.status,
    source,
    patch: change.patch,
    change: { ...change },
  };
}

export function stashList(store: MockStore, id: string): MockStash[] {
  let list = store.stashesByRepo.get(id);
  if (!list) {
    const seed = changes[3];
    const files = seed ? [stashFile(seed, "tracked")] : [];
    list = [
      {
        entry: {
          index: 0,
          reference: "stash@{0}",
          commitId: "f0123456789abcdef0123456789abcdef0123456",
          branch: workspace(store, id).branch,
          message: "暂存报价校验中间改动",
          createdAt: Math.floor(Date.now() / 1000) - 3600,
        },
        files,
      },
    ];
    store.stashesByRepo.set(id, list);
  }
  return list;
}

export function reindexStashes(store: MockStore, id: string) {
  const list = stashList(store, id);
  list.forEach((item, index) => {
    item.entry = { ...item.entry, index, reference: `stash@{${index}}` };
  });
}

export function restoreStashFiles(store: MockStore, id: string, record: MockStash) {
  const w = workspace(store, id);
  const byPath = new Map(w.files.map((file) => [pathOf(file), file]));
  for (const file of record.files) {
    const restored = { ...file.change };
    byPath.set(pathOf(restored), restored);
  }
  w.files = [...byPath.values()];
}

export function stashDetailOf(record: MockStash): StashDetail {
  return {
    entry: { ...record.entry },
    files: record.files.map(({ path, originalPath, status, source }) => ({
      path,
      originalPath,
      status,
      source,
    })),
  };
}
