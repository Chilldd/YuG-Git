import { effect, mount, signal, Storage, View, type Signal } from "nsh";
import { expect, test } from "nsh/test";
import type { Draft, Preview } from "../src/contracts/commit";
import type { DiffContent } from "../src/contracts/diff";
import type {
  FileStatus,
  GitCapabilities,
  GitError,
  GitService,
  LinkedWorktree,
  RepositoryEntry,
  ServiceResult,
  StashActionResult,
  StashEntry,
  StashFileChange,
  WorkspaceOverview,
} from "../src/contracts/git";
import type { Detail, HistoryPage, Summary } from "../src/contracts/history";
import { failed, succeeded } from "../src/contracts/result";
import { createState, type State } from "../src/app/state";
import { commitRows, CommitRowStore } from "../src/app/historyModel";
import { branchesEqual, filesEqual, overviewEquals } from "../src/app/refresh";
import { createWorktrees, type WorktreeState } from "../src/app/worktrees";
import { createVisualFeedback } from "../src/app/visualFeedback";
import type { WriteCoordinator } from "../src/app/operations";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function flushMicrotasks(rounds = 8): Promise<void> {
  let chain = Promise.resolve();
  for (let i = 0; i < rounds; i++) {
    chain = chain.then(() => Promise.resolve());
  }
  return chain;
}

function makeFile(path: string, allowed = true, unmerged = false): FileStatus {
  return {
    path,
    originalPath: null,
    kind: "regular",
    state: unmerged
      ? { kind: "unmerged", index: "unmerged", worktree: "unmerged" }
      : { kind: "changed", index: "unchanged", worktree: "modified" },
    eligibility: {
      allowed,
      blockReason: allowed ? null : "unresolvedConflict",
      reasonMessage: allowed ? null : "存在冲突",
    },
  };
}

function makeOverview(
  branch: string,
  commit: string,
  files: FileStatus[],
  operation: WorkspaceOverview["operation"] = null,
): WorkspaceOverview {
  return {
    head: { kind: "branch", branch, commit, upstream: null },
    branches: [{ name: branch, commit, isCurrent: true, upstream: null }],
    operation,
    files,
    isClean: files.length === 0,
  };
}

function makeSummary(
  id: string,
  message: string,
  options?: { parentIds?: string[]; branches?: string[]; tags?: string[]; authorName?: string; authorTime?: number },
): Summary {
  return {
    id,
    parentIds: options?.parentIds ?? [],
    branches: options?.branches ?? [],
    tags: options?.tags ?? [],
    authorName: options?.authorName ?? "tester",
    authorEmail: "tester@example.com",
    authorTime: options?.authorTime ?? 1700000000,
    message,
  };
}

function makeError(operation: string, target: string, reason: string): GitError {
  return {
    kind: "gitCommandFailed",
    operation,
    target,
    reason,
    nextStep: "重试",
    diagnostics: null,
    affectedPaths: [],
  };
}

const fullCapabilities: GitCapabilities = {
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

function createTestHarness(
  repos: RepositoryEntry[],
  overrides: Partial<GitService> = {},
) {
  const defaultOverview = makeOverview("main", "1".repeat(40), [makeFile("a.txt")]);
  const baseService: GitService = {
    capabilities: fullCapabilities,
    initialize: async () => succeeded(undefined),
    gitVersion: async () => succeeded("git version 2.55.0"),
    repositories: async () => succeeded(repos),
    pickFolder: async () => succeeded(null),
    openFolder: async (folder) => succeeded({ id: "opened", root: folder }),
    activateRepository: async (id) =>
      succeeded({ id, root: repos.find((r) => r.id === id)?.path ?? `/repos/${id}` }),
    setPinned: async () => succeeded(undefined),
    removeRepository: async () => succeeded(undefined),
    relocateRepository: async (id, folder) => succeeded({ id, root: folder }),
    overview: async () => succeeded(defaultOverview),
    fileDiff: async () => succeeded<DiffContent>({ kind: "text", text: "@@ -1 +1 @@\n-a\n+b\n", truncated: false }),
    history: async () => succeeded<HistoryPage>({ startCommit: null, commits: [], nextOffset: null, scanTruncated: false }),
    commitDetail: async (_id, commit) =>
      succeeded<Detail>({
        commit: makeSummary(commit, "subject"),
        parentId: null,
        files: [],
      }),
    commitFileDiff: async () => succeeded<DiffContent>({ kind: "text", text: "", truncated: false }),
    loadDraft: async () => succeeded<Draft | null>(null),
    saveDraft: async () => succeeded(undefined),
    clearDraft: async () => succeeded(undefined),
    previewCommit: async (id, draft, amend = false) =>
      succeeded<Preview>({
        token: `tok-${id}`,
        root: `/repos/${id}`,
        branch: "main",
        message: draft.message,
        amend,
        rewritePublishedWarning: false,
        files: draft.selectedPaths.map((path) => ({ path, originalPath: null, action: "modified" })),
      }),
    cancelPreview: () => {},
    commit: async () => failed(makeError("提交", "repo", "未配置提交响应")),
    discardFile: async (_id, path) =>
      succeeded({ path, overview: defaultOverview, refreshError: null }),
    pull: async () =>
      succeeded({
        branch: "main",
        upstream: "origin/main",
        beforeHead: "1".repeat(40),
        afterHead: "1".repeat(40),
        updated: false,
        overview: defaultOverview,
        refreshError: null,
      }),
    push: async () =>
      succeeded({
        branch: "main",
        remote: "origin",
        remoteBranch: "origin/main",
        published: false,
        overview: defaultOverview,
        refreshError: null,
      }),
    fetch: async () => succeeded({ overview: defaultOverview, refreshError: null }),
    switchBranch: async (_id, branch) =>
      succeeded({ branch, overview: defaultOverview, refreshError: null }),
    createBranch: async (_id, branch) =>
      succeeded({ branch, overview: defaultOverview, refreshError: null }),
    mergeBranch: async (_id, branch) =>
      succeeded({
        targetBranch: branch,
        currentBranch: "main",
        conflicted: false,
        conflictedPaths: [],
        alreadyUpToDate: true,
        fastForward: false,
        updatedTarget: false,
        overview: defaultOverview,
        refreshError: null,
      }),
    updateAndMergeBranch: async (_id, branch) =>
      succeeded({
        targetBranch: branch,
        currentBranch: "main",
        conflicted: false,
        conflictedPaths: [],
        alreadyUpToDate: true,
        fastForward: false,
        updatedTarget: false,
        overview: defaultOverview,
        refreshError: null,
      }),
    abortMerge: async () => succeeded({ overview: defaultOverview, refreshError: null }),
    deleteBranch: async (_id, branch, forced) =>
      succeeded({ branch, forced, overview: defaultOverview, refreshError: null }),
    listWorktrees: async () => succeeded<LinkedWorktree[]>([]),
    createWorktree: async (_id, branchName, _baseRef, targetPath) =>
      succeeded<LinkedWorktree>({
        path: targetPath,
        isMain: false,
        isCurrent: false,
        headCommit: "1".repeat(40),
        branch: branchName,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        dirty: false,
        mergedIntoBase: false,
      }),
    removeWorktree: async (_id, path) =>
      succeeded({
        path,
        removedBranch: null,
        branchDeleteSkippedReason: null,
        pruned: false,
        removedRepositoryIds: [],
      }),
    listStashes: async () => succeeded<StashEntry[]>([]),
    stashDetail: async () => failed(makeError("读取暂存详情", "stash", "无")),
    stashFileDiff: async () => succeeded<DiffContent>({ kind: "text", text: "", truncated: false }),
    createStash: async () =>
      succeeded<StashActionResult>({
        reference: "stash@{0}",
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: defaultOverview,
        refreshError: null,
      }),
    applyStash: async (_id, reference) =>
      succeeded<StashActionResult>({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: defaultOverview,
        refreshError: null,
      }),
    popStash: async (_id, reference) =>
      succeeded<StashActionResult>({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: defaultOverview,
        refreshError: null,
      }),
    dropStash: async (_id, reference) =>
      succeeded<StashActionResult>({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: defaultOverview,
        refreshError: null,
      }),
    startWatch: async () => succeeded(undefined),
    setWatchMode: () => {},
    stopWatch: () => {},
    stopWatchAndWait: async () => {},
    ...overrides,
  };

  let state!: State;
  const dispose = mount(() => {
    state = createState(baseService);
    return <View />;
  });
  return { state, dispose };
}

test("切仓并行读取概览和历史，首份差异就绪即切换，迟到的预读不覆盖新仓库", async () => {
  const repos = ["a", "b", "c"].map((id) => ({ id, path: "/repos/" + id, pinned: true }));
  const reads: string[] = [];
  const slowPatch = deferred<void>();
  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) => {
      reads.push("overview:" + id);
      return succeeded(makeOverview("main", id.repeat(40), [makeFile(id + ".txt")]));
    },
    history: async (id, _start, _offset, limit) => {
      reads.push("history:" + id + ":" + limit);
      const sha = id.repeat(40);
      return succeeded({
        startCommit: sha, commits: [makeSummary(sha, id)], nextOffset: null, scanTruncated: false,
      });
    },
    commitDetail: async (id, commit) => {
      reads.push("detail:" + id);
      return succeeded<Detail>({
        commit: makeSummary(commit, id), parentId: null, files: [{ path: "same.txt", status: "M" }],
      });
    },
    commitFileDiff: async (id) => {
      reads.push("diff:" + id);
      if (id === "b") await slowPatch.promise;
      return succeeded<DiffContent>({ kind: "text", text: id, truncated: false });
    },
  });
  try {
    await flushMicrotasks();
    state.setTab("history");
    await flushMicrotasks();
    reads.length = 0;
    const first = deferred<void>();
    const last = deferred<void>();
    state.switchRepo("b", first.promise);
    await flushMicrotasks(24);
    expect(state.repo()).toBe("b");
    expect(state.settledRepo()).toBe("a");
    expect(state.loading()).toBe(true);
    expect(reads).toContain("overview:b");
    expect(reads).toContain("history:b:50");
    expect(reads).toContain("diff:b");
    expect(state.logState.patch()?.repoId).toBe("a");
    state.switchRepo("c", last.promise);
    await flushMicrotasks(24);
    expect(reads).toContain("history:c:50");
    expect(state.settledRepo()).toBe("c");
    expect(reads.filter((r) => r === "history:c:50")).toHaveLength(1);
    expect(reads.filter((r) => r === "detail:c")).toHaveLength(1);
    expect(reads.filter((r) => r === "diff:c")).toHaveLength(1);
    expect(state.logState.patch()?.repoId).toBe("c");
    last.resolve();
    first.resolve();
    slowPatch.resolve();
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("c");
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual(["c".repeat(40)]);
    expect(state.logState.patch()?.repoId).toBe("c");
  } finally {
    dispose();
  }
});

test("历史页切仓原子落盘不经历空列表，往返切回复用详情与差异缓存", async () => {
  const repos = ["a", "b"].map((id) => ({ id, path: "/repos/" + id, pinned: true }));
  const detailReads: string[] = [];
  const diffReads: string[] = [];
  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) => succeeded(makeOverview("main", id.repeat(40), [makeFile(id + ".txt")])),
    history: async (id) => {
      const sha = id.repeat(40);
      return succeeded({
        startCommit: sha,
        commits: [makeSummary(sha, "commit " + id)],
        nextOffset: null,
        scanTruncated: false,
      });
    },
    commitDetail: async (id, commit) => {
      detailReads.push(id);
      return succeeded<Detail>({
        commit: makeSummary(commit, "commit " + id),
        parentId: null,
        files: [{ path: id + ".txt", status: "M" }],
      });
    },
    commitFileDiff: async (id) => {
      diffReads.push(id);
      return succeeded<DiffContent>({ kind: "text", text: "@@ -1 +1 @@\n-old\n+" + id, truncated: false });
    },
  });
  try {
    await flushMicrotasks();
    state.setTab("history");
    await flushMicrotasks();
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual(["a".repeat(40)]);
    expect(state.logState.patch()?.repoId).toBe("a");

    const observedLengths: number[] = [];
    const unmount = mount(() => {
      effect(() => {
        observedLengths.push(state.logState.commits().length);
      });
      return <View />;
    });
    observedLengths.length = 0;

    try {
      state.switchRepo("b", new Promise(() => {}));
      await flushMicrotasks(24);
      expect(state.settledRepo()).toBe("b");
      expect(state.logState.commits().map((c) => c.fullSha)).toEqual(["b".repeat(40)]);
      expect(state.logState.info()?.commit.id).toBe("b".repeat(40));
      expect(state.logState.patch()?.repoId).toBe("b");
      // 整个切仓过程中历史列表不得出现 0 条的空态过渡帧
      expect(observedLengths).not.toContain(0);

      // 切回已访问仓库 a：复用按 repoId+epoch 隔离的详情与差异缓存，不再重复发 IPC
      const detailCountBeforeReturn = detailReads.filter((id) => id === "a").length;
      const diffCountBeforeReturn = diffReads.filter((id) => id === "a").length;
      state.switchRepo("a", new Promise(() => {}));
      await flushMicrotasks(24);
      expect(state.settledRepo()).toBe("a");
      expect(state.logState.patch()?.repoId).toBe("a");
      expect(detailReads.filter((id) => id === "a").length).toBe(detailCountBeforeReturn);
      expect(diffReads.filter((id) => id === "a").length).toBe(diffCountBeforeReturn);
      expect(observedLengths).not.toContain(0);
    } finally {
      unmount();
    }
  } finally {
    dispose();
  }
});

test("连续切仓时已就绪的同名文件差异随仓库一起更新，重复点击不重启读取", async () => {
  const repos = ["a", "b", "c"].map((id) => ({ id, path: "/repos/" + id, pinned: true }));
  const reads: string[] = [];
  const slow = deferred<void>();
  const { state, dispose } = createTestHarness(repos, {
    fileDiff: async (id) => {
      reads.push(id);
      if (id === "b") await slow.promise;
      return succeeded<DiffContent>({ kind: "text", text: id, truncated: false });
    },
  });
  const frames: string[] = [];
  state.setTab("changes");
  const unmount = mount(() => {
    const reader = state.createPatchReader();
    effect(() => {
      const response = reader.result()?.response;
      frames.push(state.settledRepo() + "/" + (response?.ok ? response.value.text : "-"));
    });
    return <View />;
  });
  try {
    await flushMicrotasks(24);
    frames.length = 0;
    const deadline = deferred<void>();
    state.switchRepo("b", deadline.promise);
    await flushMicrotasks(24);
    state.switchRepo("b", deadline.promise);
    await flushMicrotasks(24);
    state.switchRepo("c", deadline.promise);
    await flushMicrotasks(24);
    slow.resolve();
    deadline.resolve();
    await flushMicrotasks(24);
    expect(frames).toEqual(["c/c"]);
    expect(reads).toEqual(["a", "b", "c"]);
  } finally {
    unmount();
    dispose();
  }
});

test("慢仓库尚未显示就切回原仓库，文件状态相同也要显示最新预读内容", async () => {
  const repos = ["a", "b"].map((id) => ({ id, path: "/repos/" + id, pinned: true }));
  const slow = deferred<void>();
  let reads = 0;
  const { state, dispose } = createTestHarness(repos, {
    fileDiff: async (id) => {
      if (id === "b") await slow.promise;
      return succeeded<DiffContent>({ kind: "text", text: id + ++reads, truncated: false });
    },
  });
  let reader!: ReturnType<State["createPatchReader"]>;
  state.setTab("changes");
  const unmount = mount(() => {
    reader = state.createPatchReader();
    return <View />;
  });
  try {
    await flushMicrotasks(24);
    state.switchRepo("b", slow.promise);
    await flushMicrotasks(24);
    state.switchRepo("a", slow.promise);
    await flushMicrotasks(24);
    const response = reader.result()?.response;
    expect(response?.ok && response.value.text).toBe("a2");
    expect(reads).toBe(2);
  } finally {
    slow.resolve();
    unmount();
    dispose();
  }
});

test("跨仓同名文件不沿用已暂存视图，等待上限到达后复用未完成的差异请求", async () => {
  const repos = ["a", "b"].map((id) => ({ id, path: "/repos/" + id, pinned: true }));
  const file = makeFile("same.txt");
  file.state = { kind: "changed", index: "modified", worktree: "modified" };
  const slow = deferred<void>();
  const deadline = deferred<void>();
  const reads: string[] = [];
  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) => succeeded(makeOverview("main", id.repeat(40), [file])),
    fileDiff: async (id, _path, comparison) => {
      reads.push(id + ":" + comparison);
      if (id === "b") await slow.promise;
      return succeeded<DiffContent>({ kind: "text", text: "@@ -1 +1 @@\n-old\n+" + id, truncated: false });
    },
  });
  let reader!: ReturnType<State["createPatchReader"]>;
  state.setTab("changes");
  const unmount = mount(() => {
    reader = state.createPatchReader();
    return <View />;
  });
  try {
    await flushMicrotasks();
    reader.select("headToIndex");
    await flushMicrotasks();
    expect(reader.result()?.comparison).toBe("headToIndex");
    state.switchRepo("b", deadline.promise);
    await flushMicrotasks();
    expect(reader.result()?.repoId).toBe("a");
    deadline.resolve();
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("b");
    expect(reader.result()).toBeUndefined();
    slow.resolve();
    await flushMicrotasks();
    expect(reader.result()?.repoId).toBe("b");
    expect(reader.result()?.comparison).toBe("headToWorktree");
    expect(reads.filter((r) => r.startsWith("b:"))).toEqual(["b:headToWorktree"]);
  } finally {
    unmount();
    dispose();
  }
});

test("切仓期间阻止暂存与工作树写入，且暂存/工作树/推送/获取会取消预览并完整同步概览", async () => {
  const repos: RepositoryEntry[] = [
    { id: "repo-a", path: "/repos/a", pinned: true },
    { id: "repo-b", path: "/repos/b", pinned: true },
  ];
  const activateB = deferred<ServiceResult<{ id: string; root: string }>>();
  const stashEntry: StashEntry = {
    index: 0,
    reference: "stash@{0}",
    commitId: "a".repeat(40),
    branch: "main",
    message: "wip",
    createdAt: 1700000000,
  };
  const overviewA = makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")]);
  const overviewAfterApply = makeOverview(
    "main",
    "1".repeat(40),
    [makeFile("b.txt"), makeFile("conflict.txt", false, true)],
    "merge",
  );
  const overviewB = makeOverview("dev", "2".repeat(40), [makeFile("only-b.txt")]);

  const stashWriteTargets: string[] = [];
  const worktreeWriteTargets: string[] = [];
  const savedDrafts: { id: string; draft: Draft }[] = [];
  let cancelPreviewCount = 0;

  const { state, dispose } = createTestHarness(repos, {
    activateRepository: async (id) => {
      if (id === "repo-b") return activateB.promise;
      return succeeded({ id, root: "/repos/a" });
    },
    overview: async (id) => succeeded(id === "repo-a" ? overviewA : overviewB),
    push: async () =>
      succeeded({
        branch: "main",
        remote: "origin",
        remoteBranch: "origin/main",
        published: false,
        overview: overviewA,
        refreshError: null,
      }),
    fetch: async () => succeeded({ overview: overviewA, refreshError: null }),
    listStashes: async (id) => succeeded(id === "repo-a" ? [stashEntry] : []),
    saveDraft: async (id, draft) => {
      savedDrafts.push({ id, draft: { message: draft.message, selectedPaths: [...draft.selectedPaths] } });
      return succeeded(undefined);
    },
    cancelPreview: () => {
      cancelPreviewCount++;
    },
    createStash: async (id) => {
      stashWriteTargets.push(id);
      return succeeded({
        reference: "stash@{0}",
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: overviewA,
        refreshError: null,
      });
    },
    applyStash: async (id, reference) => {
      stashWriteTargets.push(id);
      return succeeded({
        reference,
        conflicted: true,
        conflictedPaths: ["conflict.txt"],
        partialWarning: null,
        overview: overviewAfterApply,
        refreshError: null,
      });
    },
    createWorktree: async (id, branchName, _baseRef, targetPath) => {
      worktreeWriteTargets.push(id);
      return succeeded({
        path: targetPath,
        isMain: false,
        isCurrent: false,
        headCommit: "1".repeat(40),
        branch: branchName,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        dirty: false,
        mergedIntoBase: false,
      });
    },
    removeWorktree: async (id, path) => {
      worktreeWriteTargets.push(id);
      return succeeded({
        path,
        removedBranch: null,
        branchDeleteSkippedReason: null,
        pruned: false,
        removedRepositoryIds: [],
      });
    },
  });

  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    expect(state.loading()).toBe(false);

    // 1. 推送与获取必须取消前端已有提交预览
    state.submission.setSelection(["a.txt", "b.txt"]);
    state.submission.setMessage("feat: ready");
    await state.submission.prepare("commit");
    expect(state.submission.preview()?.token).toBe("tok-repo-a");
    const cancelsBeforePush = cancelPreviewCount;
    await state.syncRemote("push");
    expect(state.submission.preview()).toBeUndefined();
    expect(cancelPreviewCount).toBeGreaterThan(cancelsBeforePush);

    await state.submission.prepare("commit");
    expect(state.submission.preview()?.token).toBe("tok-repo-a");
    const cancelsBeforeFetch = cancelPreviewCount;
    await state.fetchRemote();
    expect(state.submission.preview()).toBeUndefined();
    expect(cancelPreviewCount).toBeGreaterThan(cancelsBeforeFetch);

    // 2. 应用暂存会取消提交预览、持久化裁剪后的选择、清理消失的 selected 并退出 amend 模式
    state.selected.set("a.txt");
    state.setCommitMode("amend");
    expect(state.commitMode()).toBe("amend");
    await state.submission.prepare("amend");
    expect(state.submission.preview()?.token).toBe("tok-repo-a");
    savedDrafts.length = 0;

    const applied = await state.stashState.apply(stashEntry);
    expect(applied).toBe(true);
    expect(state.submission.preview()).toBeUndefined();
    expect(state.selected()).toBe("");
    expect(state.commitMode()).toBe("commit");
    expect(state.chosen()).toEqual(["b.txt"]);
    await flushMicrotasks();
    expect(savedDrafts.some((item) => item.id === "repo-a" && item.draft.selectedPaths.join(",") === "b.txt")).toBe(true);

    // 3. 切换到 repo-b 尚在进行中时，暂存和工作树写操作不得向旧仓库 repo-a 写入
    stashWriteTargets.length = 0;
    worktreeWriteTargets.length = 0;
    state.switchRepo("repo-b");
    expect(state.repo()).toBe("repo-b");
    expect(state.loading()).toBe(true);
    expect(state.settledRepo()).toBe("repo-a");

    expect(await state.stashState.create("should-block", false)).toBe(false);
    expect(await state.worktreeState.create("feat/block", "main", "/repos/wt-block")).toBe(false);
    expect(await state.worktreeState.remove("/repos/wt-old", false, true)).toBe(false);
    expect(stashWriteTargets).toEqual([]);
    expect(worktreeWriteTargets).toEqual([]);

    activateB.resolve(succeeded({ id: "repo-b", root: "/repos/b" }));
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-b");
    expect(state.loading()).toBe(false);
  } finally {
    dispose();
  }
});

test("提交后刷新失败再通过静默刷新或操作回写恢复时，不得复活已清空的文件选择", async () => {
  for (const recovery of ["silentRefresh", "applyOverview"] as const) {
    const repos: RepositoryEntry[] = [
      { id: "repo-a", path: "/repos/a", pinned: true },
      { id: "repo-b", path: "/repos/b", pinned: true },
    ];
    const beforeCommit = makeOverview("main", "1".repeat(40), [
      makeFile("a.txt"),
      makeFile("b.txt"),
    ]);
    const afterCommit = makeOverview("main", "2".repeat(40), [makeFile("b.txt")]);
    const overviewB = makeOverview("dev", "3".repeat(40), [makeFile("c.txt")]);
    let committed = false;
    const draftOps: string[] = [];

    const { state, dispose } = createTestHarness(repos, {
      overview: async (id) => {
        if (id === "repo-b") return succeeded(overviewB);
        return succeeded(committed ? afterCommit : beforeCommit);
      },
      saveDraft: async (id, draft) => {
        draftOps.push(`save:${id}:${draft.message}:${draft.selectedPaths.join(",")}`);
        return succeeded(undefined);
      },
      clearDraft: async (id) => {
        draftOps.push(`clear:${id}`);
        return succeeded(undefined);
      },
      commit: async () => {
        committed = true;
        return succeeded({
          commitId: "2".repeat(40),
          branch: "main",
          parentIds: ["1".repeat(40)],
          verification: "matched",
          differences: [],
          verificationError: null,
          overview: null,
          refreshError: makeError("刷新工作树", "repo-a", "临时刷新失败"),
        });
      },
      fetch: async () => succeeded({ overview: afterCommit, refreshError: null }),
    });

    try {
      await flushMicrotasks();
      expect(state.settledRepo()).toBe("repo-a");
      state.submission.setSelection(["a.txt", "b.txt"]);
      state.submission.setMessage("feat: partial commit");
      await state.submission.prepare("commit");
      await state.confirmCommit();
      await flushMicrotasks();

      expect(state.submission.report()?.refresh).toBe(true);
      draftOps.length = 0;

      if (recovery === "silentRefresh") {
        // 模拟静默刷新（例如唤醒/焦点恢复）补刷提交后状态
        state.onSystemWake();
        await flushMicrotasks();
      } else {
        // 模拟通过 fetchRemote -> applyWorkspaceOverview 补刷提交后状态
        await state.fetchRemote();
        await flushMicrotasks();
      }

      expect(state.submission.report()?.refresh).toBe(false);
      expect(state.chosen()).toEqual([]);
      expect(state.draft()).toBe("");
      expect(draftOps).toEqual(["clear:repo-a"]);

      // 切到 repo-b 再切回 repo-a，内存缓存也不得复活旧草稿或旧选择
      state.switchRepo("repo-b");
      await flushMicrotasks();
      expect(state.settledRepo()).toBe("repo-b");
      state.switchRepo("repo-a");
      await flushMicrotasks();
      expect(state.settledRepo()).toBe("repo-a");
      expect(state.chosen()).toEqual([]);
      expect(state.draft()).toBe("");
    } finally {
      dispose();
    }
  }
});

test("提交后刷新失败且推送失败时，重试推送失败仍保留刷新保护和错误详情", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const beforeCommit = makeOverview("main", "1".repeat(40), [makeFile("a.txt")]);
  const refreshError = makeError("刷新工作树", "repo-a", "临时刷新失败");
  let pushAttempts = 0;

  const { state, dispose } = createTestHarness(repos, {
    overview: async () => succeeded(beforeCommit),
    commit: async () =>
      succeeded({
        commitId: "2".repeat(40),
        branch: "main",
        parentIds: ["1".repeat(40)],
        verification: "matched",
        differences: [],
        verificationError: null,
        overview: null,
        refreshError,
      }),
    push: async () => {
      pushAttempts++;
      return failed(makeError("推送提交", "repo-a", "远端连接中断"));
    },
  });

  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    state.submission.setSelection(["a.txt"]);
    state.submission.setMessage("feat: push retry");
    await state.submission.prepare("push");
    await state.confirmCommit();
    await flushMicrotasks();
    expect(pushAttempts).toBe(1);
    expect(state.submission.report()?.refresh).toBe(true);
    expect(state.submission.report()?.refreshDetails).toContain("临时刷新失败");

    await state.retryPushAfterCommit();
    await flushMicrotasks();
    expect(pushAttempts).toBe(2);
    expect(state.submission.report()?.retryPush).toBe(true);
    expect(state.submission.report()?.refresh).toBe(true);
    expect(state.submission.report()?.refreshDetails).toContain("临时刷新失败");
    expect(state.submission.blocked()).toBe(true);

    // 刷新保护仍在，不能基于提交前的陈旧概览重新进入提交准备
    await state.submission.prepare("commit");
    expect(state.submission.preview()).toBeUndefined();
  } finally {
    dispose();
  }
});

test("快速失败的仓库切换（activateRepository/overview/loadDraft）不得覆盖目标仓库已缓存草稿与选择", async () => {
  for (const mode of ["activateFail", "overviewFail", "loadDraftFail"] as const) {
    const repos: RepositoryEntry[] = [
      { id: "repo-a", path: "/repos/a", pinned: true },
      { id: "repo-b", path: "/repos/b", pinned: true },
      { id: "repo-c", path: "/repos/c", pinned: true },
    ];
    const overviewA = makeOverview("main", "1".repeat(40), [makeFile("a.txt")]);
    const overviewB = makeOverview("dev", "2".repeat(40), [makeFile("b.txt")]);
    const overviewC = makeOverview("rel", "3".repeat(40), [makeFile("c.txt")]);
    let failTarget = false;
    const savedCalls: { id: string; draft: Draft }[] = [];

    const { state, dispose } = createTestHarness(repos, {
      activateRepository: async (id) => {
        if (mode === "activateFail" && id === "repo-b" && failTarget) {
          return failed(makeError("切换仓库", id, "目录暂不可用"));
        }
        return succeeded({ id, root: `/repos/${id}` });
      },
      overview: async (id) => {
        if (mode === "overviewFail" && id === "repo-b" && failTarget) {
          return failed(makeError("刷新工作树概览", id, "概览读取失败"));
        }
        if (id === "repo-a") return succeeded(overviewA);
        if (id === "repo-b") return succeeded(overviewB);
        return succeeded(overviewC);
      },
      loadDraft: async (id) => {
        if (mode === "loadDraftFail" && id === "repo-c") {
          if (failTarget) return failed(makeError("读取提交草稿", id, "草稿损坏"));
          return succeeded({ message: "disk draft C", selectedPaths: ["c.txt"] });
        }
        return succeeded(null);
      },
      saveDraft: async (id, draft) => {
        savedCalls.push({ id, draft: { message: draft.message, selectedPaths: [...draft.selectedPaths] } });
        return succeeded(undefined);
      },
    });

    try {
      await flushMicrotasks();
      expect(state.settledRepo()).toBe("repo-a");
      state.submission.setSelection(["a.txt"]);
      state.submission.setMessage("draft A");

      if (mode !== "loadDraftFail") {
        // 先正常访问 repo-b 并建立内存缓存草稿与选择
        state.switchRepo("repo-b");
        await flushMicrotasks();
        expect(state.settledRepo()).toBe("repo-b");
        state.submission.setSelection(["b.txt"]);
        state.submission.setMessage("draft B");

        // 切回 repo-a
        state.switchRepo("repo-a");
        await flushMicrotasks();
        expect(state.settledRepo()).toBe("repo-a");
        expect(state.draft()).toBe("draft A");
        expect(state.chosen()).toEqual(["a.txt"]);

        // 触发 480ms 内快速失败切回 repo-b
        failTarget = true;
        savedCalls.length = 0;
        state.switchRepo("repo-b");
        await flushMicrotasks();
        expect(state.workspaceError()?.reason).toBeTruthy();
        expect(state.overview()).toBeUndefined();
        // 快速失败后界面草稿必须恢复为 repo-b 的缓存而非保留 repo-a 的草稿
        expect(state.draft()).toBe("draft B");
        expect(state.chosen()).toEqual(["b.txt"]);
        // 错误态下禁止编辑草稿
        state.submission.setMessage("corrupted");
        expect(state.draft()).toBe("draft B");

        // 再切去 repo-c，再切回恢复正常的 repo-b，缓存草稿与选择必须完好无损
        state.switchRepo("repo-c");
        await flushMicrotasks();
        expect(state.settledRepo()).toBe("repo-c");

        failTarget = false;
        state.switchRepo("repo-b");
        await flushMicrotasks();
        expect(state.settledRepo()).toBe("repo-b");
        expect(state.draft()).toBe("draft B");
        expect(state.chosen()).toEqual(["b.txt"]);
      } else {
        // 首次切换到 repo-c 时 loadDraft 快速失败：不得泄露 repo-a 的草稿，也不得阻断后续正常加载磁盘草稿
        failTarget = true;
        state.switchRepo("repo-c");
        await flushMicrotasks();
        expect(state.workspaceError()?.reason).toContain("草稿损坏");
        expect(state.draft()).toBe("");
        expect(state.chosen()).toEqual([]);
        state.submission.setMessage("should ignore");
        expect(state.draft()).toBe("");

        // 切回 repo-a 再切回恢复正常的 repo-c，应完整读回磁盘草稿
        state.switchRepo("repo-a");
        await flushMicrotasks();
        failTarget = false;
        state.switchRepo("repo-c");
        await flushMicrotasks();
        expect(state.settledRepo()).toBe("repo-c");
        expect(state.draft()).toBe("disk draft C");
        expect(state.chosen()).toEqual(["c.txt"]);
      }
    } finally {
      dispose();
    }
  }
});

test("追加提交自动填充校验请求序号与当前 HEAD，忽略过期的 commitDetail 响应", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const commitA = "a".repeat(40);
  const commitB = "b".repeat(40);
  let currentHead = commitA;
  const detailA1 = deferred<ServiceResult<Detail>>();
  const detailA2 = deferred<ServiceResult<Detail>>();
  const detailB = deferred<ServiceResult<Detail>>();
  let aCalls = 0;

  const { state, dispose } = createTestHarness(repos, {
    overview: async () => succeeded(makeOverview("main", currentHead, [makeFile("a.txt")])),
    commitDetail: async (_id, commit) => {
      if (commit === commitA) {
        aCalls++;
        return aCalls === 1 ? detailA1.promise : detailA2.promise;
      }
      return detailB.promise;
    },
  });

  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");

    // 场景 1：在 HEAD=A 时进入 amend，刷新后 HEAD 变为 B，迟到的 commitDetail(A) 不得回填
    state.setCommitMode("amend");
    currentHead = commitB;
    await state.refresh();
    await flushMicrotasks();

    detailA1.resolve(
      succeeded({
        commit: makeSummary(commitA, "stale commit A"),
        parentId: null,
        files: [],
      }),
    );
    await flushMicrotasks();
    expect(state.draft()).toBe("");

    // 场景 2：离开 amend 再重新进入 amend，新请求(B)先返回后，旧请求不得覆盖
    currentHead = commitA;
    state.setCommitMode("commit");
    await state.refresh();
    state.setCommitMode("amend"); // 发出 detailA2
    state.setCommitMode("commit");
    currentHead = commitB;
    await state.refresh();
    state.setCommitMode("amend"); // 发出 detailB

    detailA2.resolve(
      succeeded({
        commit: makeSummary(commitA, "stale commit A2"),
        parentId: null,
        files: [],
      }),
    );
    await flushMicrotasks();
    expect(state.draft()).toBe("");

    detailB.resolve(
      succeeded({
        commit: makeSummary(commitB, "fresh commit B", { authorTime: 1700000001 }),
        parentId: null,
        files: [],
      }),
    );
    await flushMicrotasks();
    expect(state.draft()).toBe("fresh commit B");
  } finally {
    dispose();
  }
});

test("切换仓库或隐藏历史页切仓时立即清空旧提交、拒绝跨仓 commitDetail 并隔离失败页重试", async () => {
  const repos: RepositoryEntry[] = [
    { id: "repo-a", path: "/repos/a", pinned: true },
    { id: "repo-b", path: "/repos/b", pinned: true },
  ];
  const commitA = "a".repeat(40);
  const commitA2 = "c".repeat(40);
  const commitB = "b".repeat(40);
  let headA = commitA;
  let failRepoAHistory = false;
  const pendingHistoryB = deferred<ServiceResult<HistoryPage>>();
  const pendingSameRepoRefresh = deferred<ServiceResult<HistoryPage>>();
  let useDeferredB = false;
  let useDeferredSameRepo = false;

  const historyCalls: { id: string; scope?: string; branch?: string | null; query?: string | null }[] = [];
  const detailCalls: { id: string; commit: string }[] = [];

  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) =>
      succeeded(
        id === "repo-a"
          ? makeOverview("main", headA, [makeFile("a.txt")])
          : makeOverview("dev", commitB, [makeFile("b.txt")]),
      ),
    history: async (id, _start, _offset, _limit, scope, branch, query) => {
      historyCalls.push({ id, scope, branch, query });
      if (id === "repo-a") {
        if (failRepoAHistory) {
          return failed(makeError("读取历史", id, "历史页失败"));
        }
        if (useDeferredSameRepo) return pendingSameRepoRefresh.promise;
        return succeeded<HistoryPage>({
          startCommit: headA,
          commits: [makeSummary(headA, "repo A commit", { branches: ["main"], authorName: "alice" })],
          nextOffset: null,
          scanTruncated: false,
        });
      }
      if (useDeferredB) return pendingHistoryB.promise;
      return succeeded<HistoryPage>({
        startCommit: commitB,
        commits: [makeSummary(commitB, "repo B commit", { branches: ["dev"], authorName: "bob", authorTime: 1700000010 })],
        nextOffset: null,
        scanTruncated: false,
      });
    },
    commitDetail: async (id, commit) => {
      detailCalls.push({ id, commit });
      return succeeded<Detail>({
        commit: makeSummary(commit, `${id}:${commit.slice(0, 7)}`, { authorName: id === "repo-a" ? "alice" : "bob" }),
        parentId: null,
        files: [],
      });
    },
  });

  try {
    await flushMicrotasks();
    // 1. 打开历史页加载 repo-a 的提交与详情
    state.setTab("history");
    await flushMicrotasks();
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual([commitA]);
    expect(state.logState.info()?.commit.id).toBe(commitA);

    // 2. 同仓库 HEAD 刷新时，新页未返回前应保留 480ms 防闪烁窗口内的旧列表
    useDeferredSameRepo = true;
    headA = commitA2;
    await state.refresh();
    await flushMicrotasks();
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual([commitA]);
    useDeferredSameRepo = false;
    pendingSameRepoRefresh.resolve(
      succeeded<HistoryPage>({
        startCommit: commitA2,
        commits: [
          makeSummary(commitA2, "repo A commit 2", {
            parentIds: [commitA],
            branches: ["main"],
            authorName: "alice",
            authorTime: 1700000005,
          }),
        ],
        nextOffset: null,
        scanTruncated: false,
      }),
    );
    await flushMicrotasks();
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual([commitA2]);

    // 3. 在 repo-a 上制造分支筛选失败页，切到改动页隐藏历史页，再切到 repo-b
    failRepoAHistory = true;
    state.logState.setScope("branch", "feat-a");
    await flushMicrotasks();
    expect(state.logState.pageError()?.reason).toBe("历史页失败");

    // 恢复 repo-a 历史列表以便同时检验隐藏切仓后不会残留旧提交与跨仓 commitDetail
    failRepoAHistory = false;
    state.logState.more();
    await flushMicrotasks();
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual([commitA2]);

    // 再次制造失败页后隐藏历史页并切到 repo-b（挂起 repo-b 的历史请求）
    failRepoAHistory = true;
    state.logState.setScope("branch", "feat-a-2");
    await flushMicrotasks();
    expect(state.logState.pageError()?.reason).toBe("历史页失败");

    state.setTab("changes");
    await flushMicrotasks();

    historyCalls.length = 0;
    detailCalls.length = 0;
    useDeferredB = true;
    state.switchRepo("repo-b");
    await flushMicrotasks();

    // 即使历史页处于隐藏状态，repo-a 的提交、详情与错误都必须已清空
    expect(state.settledRepo()).toBe("repo-b");
    expect(state.logState.commits()).toEqual([]);
    expect(state.logState.pageError()).toBeUndefined();
    expect(state.logState.info()).toBeUndefined();

    // 在 repo-b 切回历史页：不得显示 repo-a 提交，不得拿 commitA2 查 repo-b，也不得重放 feat-a-2
    state.setTab("history");
    await flushMicrotasks();
    expect(state.logState.commits()).toEqual([]);
    expect(detailCalls.some((c) => c.id === "repo-b" && (c.commit === commitA || c.commit === commitA2))).toBe(false);
    expect(historyCalls.every((c) => c.id === "repo-b" && c.scope === "currentHead" && c.branch === null)).toBe(true);

    // 调用 more() 也不得重放 repo-a 的失败页
    state.logState.more();
    await flushMicrotasks();
    expect(historyCalls.every((c) => c.branch === null)).toBe(true);

    // 完成 repo-b 历史加载后，仅展示 repo-b 提交并查询 repo-b 的 commitDetail
    pendingHistoryB.resolve(
      succeeded<HistoryPage>({
        startCommit: commitB,
        commits: [
          makeSummary(commitB, "repo B commit", {
            branches: ["dev"],
            authorName: "bob",
            authorTime: 1700000010,
          }),
        ],
        nextOffset: null,
        scanTruncated: false,
      }),
    );
    await flushMicrotasks();
    expect(state.logState.commits().map((c) => c.fullSha)).toEqual([commitB]);
    expect(detailCalls).toEqual([{ id: "repo-b", commit: commitB }]);
  } finally {
    dispose();
  }
});

test("CommitRowStore 增量追加保持泳道一致且复用既有行引用", () => {
  const all: Summary[] = [];
  for (let i = 0; i < 120; i++) {
    const id = i.toString(16).padStart(40, "0");
    const nextId = (i + 1).toString(16).padStart(40, "0");
    const branchId = (i + 2).toString(16).padStart(40, "0");
    const parents = i === 119 ? [] : i % 10 === 0 && i + 2 < 120 ? [nextId, branchId] : [nextId];
    all.push({
      id,
      parentIds: parents,
      branches: i === 0 ? ["main"] : [],
      tags: i === 5 ? ["v1.0"] : [],
      authorName: "Tester",
      authorEmail: "tester@example.com",
      authorTime: 1700000000 - i * 60,
      message: `commit ${i}`,
    });
  }

  const store = new CommitRowStore();
  const page1 = store.replace(all.slice(0, 50));
  const firstRowRef = page1[0];
  const page2 = store.append(all.slice(50, 100));
  const page3 = store.append(all.slice(100));

  expect(page2[0]).toBe(firstRowRef);
  expect(page3[0]).toBe(firstRowRef);
  expect(page3).toEqual(commitRows(all));
  expect(store.getRow(all[75]!.id)).toBe(page3[75]);
  expect(store.getSummary(all[75]!.id)).toBe(all[75]);

  // 仅更新前缀 refs 时，未变化的行对象引用保持不变，变化行反映最新 tags。
  const untouchedRef = page3[10];
  const updated = store.updateRefsPrefix([
    { ...all[0]!, tags: ["v2.0"] },
    all[10]!,
  ]);
  expect(updated[10]).toBe(untouchedRef);
  expect(updated[0]!.refs).toEqual(["main", "v2.0"]);
  expect(store.getSummary(all[0]!.id)?.tags).toEqual(["v2.0"]);
});

test("chosenSet 与 chosen 同步更新并在批量刷新时保持顺序与集合查找一致", async () => {
  const files = Array.from({ length: 120 }, (_, i) => makeFile(`src/f${i}.ts`));
  let currentFiles = files;
  const { state, dispose } = createTestHarness([{ id: "repo-a", path: "/repos/a", pinned: false }], {
    overview: async () => succeeded(makeOverview("main", "1".repeat(40), currentFiles)),
    loadDraft: async () => succeeded(null),
  });
  try {
    await flushMicrotasks();
    const picked = files.filter((_, i) => i % 2 === 0).map((f) => f.path);
    state.submission.setSelection(picked);
    expect(state.chosenSet().size).toBe(picked.length);
    expect(state.chosenSet().has("src/f0.ts")).toBe(true);
    expect(state.chosenSet().has("src/f1.ts")).toBe(false);

    // 移除部分文件后刷新，应按概览顺序保留仍允许提交的已选文件。
    currentFiles = files.filter((_, i) => i >= 20);
    await state.refresh();
    expect(state.chosen()).toEqual(picked.filter((p) => Number(p.slice(5, -3)) >= 20));
    expect(state.chosenSet().has("src/f0.ts")).toBe(false);
    expect(state.chosenSet().has("src/f20.ts")).toBe(true);
  } finally {
    dispose();
  }
});

test("结构化比较精确识别 WorkspaceOverview、branches 与 FileStatus 差异", () => {
  const base = makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")]);
  const clone = makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")]);
  expect(overviewEquals(base, clone)).toBe(true);
  expect(branchesEqual(base.branches, clone.branches)).toBe(true);
  expect(filesEqual(base.files, clone.files)).toBe(true);

  const branchEdited = makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")]);
  branchEdited.branches[0] = {
    ...branchEdited.branches[0]!,
    upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 0 } },
  };
  expect(branchesEqual(base.branches, branchEdited.branches)).toBe(false);
  expect(overviewEquals(base, branchEdited)).toBe(false);

  const fileEdited = makeOverview("main", "1".repeat(40), [
    makeFile("a.txt"),
    makeFile("b.txt", false, true),
  ]);
  expect(filesEqual(base.files, fileEdited.files)).toBe(false);
  expect(overviewEquals(base, fileEdited)).toBe(false);

  const opEdited = makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")], "merge");
  expect(overviewEquals(base, opEdited)).toBe(false);
});

test("焦点切回在监听在线且概览未变时跳过冗余 fileDiff，监听离线或系统唤醒时保持补刷", async () => {
  const realNow = Date.now;
  let nowMs = 1_700_000_000_000;
  Date.now = () => nowMs;
  let diffCalls = 0;
  let watchAvailable = true;

  const { state, dispose } = createTestHarness([{ id: "repo-a", path: "/repos/a", pinned: false }], {
    overview: async () => succeeded(makeOverview("main", "1".repeat(40), [makeFile("a.txt")])),
    fileDiff: async () => {
      diffCalls++;
      return succeeded<DiffContent>({ kind: "text", text: "@@ -1 +1 @@\n-a\n+b\n", truncated: false });
    },
    startWatch: async () =>
      watchAvailable
        ? succeeded(undefined)
        : failed(makeError("启动监听", "repo-a", "监听不可用")),
  });

  let reader!: ReturnType<State["createPatchReader"]>;
  state.setTab("changes");
  const unmountReader = mount(() => {
    reader = state.createPatchReader();
    return <View />;
  });

  try {
    await flushMicrotasks();
    expect(reader.result()).toBeDefined();
    const callsAfterInitial = diffCalls;

    // 1. 监听健康在线且概览未变：超过冷却期后切回焦点，不应触发冗余 fileDiff。
    nowMs += 2000;
    state.refreshOnFocus();
    await flushMicrotasks();
    expect(diffCalls).toBe(callsAfterInitial);

    // 2. 系统唤醒：必须兜底刷新 Diff。
    nowMs += 2000;
    state.onSystemWake();
    await flushMicrotasks();
    expect(diffCalls).toBe(callsAfterInitial + 1);

    // 3. 监听重启失败进入降级态后切回焦点：必须保守刷新 Diff。
    watchAvailable = false;
    nowMs += 2000;
    state.onSystemWake();
    await flushMicrotasks();
    expect(state.watchDegraded()).toBeDefined();
    const callsBeforeOfflineFocus = diffCalls;
    nowMs += 2000;
    state.refreshOnFocus();
    await flushMicrotasks();
    expect(diffCalls).toBe(callsBeforeOfflineFocus + 1);
  } finally {
    Date.now = realNow;
    unmountReader();
    dispose();
  }
});

test("仓库显示名称在重名时附加父目录，未重名时只保留目录名", async () => {
  const repos: RepositoryEntry[] = [
    { id: "repo-a", path: "/work/app", pinned: true },
    { id: "repo-b", path: "/fork/app", pinned: false },
    { id: "repo-c", path: "/work/unique", pinned: false },
  ];
  const { state, dispose } = createTestHarness(repos);
  try {
    await flushMicrotasks();
    expect(state.displayName(repos[0]!)).toBe("work/app");
    expect(state.displayName(repos[1]!)).toBe("fork/app");
    expect(state.displayName(repos[2]!)).toBe("unique");
    expect(state.displayName({ id: "unknown", path: "/other/app", pinned: false })).toBe("other/app");
  } finally {
    dispose();
  }
});

test("偏好保存在连续拖拽时防抖合并、串行落盘并在清理时刷出最终宽度", async () => {
  const realSetItem = Storage.setItem;
  const writes: { payload: string; deferred: Deferred<void> }[] = [];
  let inFlight = 0;
  let maxConcurrency = 0;
  Storage.setItem = (_key: string, value: string) => {
    inFlight++;
    if (inFlight > maxConcurrency) maxConcurrency = inFlight;
    const d = deferred<void>();
    writes.push({ payload: value, deferred: d });
    return d.promise.finally(() => {
      inFlight--;
    });
  };

  const { state, dispose } = createTestHarness([{ id: "repo-a", path: "/repos/a", pinned: false }]);
  try {
    await flushMicrotasks();
    // 1. 连续高频拖拽：pref 同步更新，但 Storage.setItem 不立即风暴写入。
    for (let width = 280; width <= 340; width += 5) {
      state.save({ left: width });
      expect(state.pref().left).toBe(width);
    }
    expect(writes.length).toBe(0);

    // 等待防抖触发后仅发起 1 次写入，且携带最终宽度 340。
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(writes.length).toBe(1);
    expect(JSON.parse(writes[0]!.payload).left).toBe(340);

    // 2. 在第一次写入尚未完成时继续拖拽并触发第二次落盘，必须严格串行而非并发乱序。
    state.save({ left: 380 });
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(writes.length).toBe(1);
    expect(maxConcurrency).toBe(1);

    writes[0]!.deferred.resolve(undefined);
    await flushMicrotasks();
    expect(writes.length).toBe(2);
    expect(JSON.parse(writes[1]!.payload).left).toBe(380);
    expect(maxConcurrency).toBe(1);

    // 3. 在防抖期内卸载：cleanup 立即刷出最终值 410，不丢失最后一次拖拽结果。
    state.save({ left: 410 });
    dispose();
    writes[1]!.deferred.resolve(undefined);
    await flushMicrotasks();
    expect(writes.length).toBe(3);
    expect(JSON.parse(writes[2]!.payload).left).toBe(410);
    writes[2]!.deferred.resolve(undefined);
    await flushMicrotasks();
    expect(maxConcurrency).toBe(1);
  } finally {
    Storage.setItem = realSetItem;
  }
});

test("同 ID 重定位推进代际后工作树与暂存箱清空缓存并丢弃旧列表响应", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const before = makeOverview("main", "1".repeat(40), [makeFile("a.txt")]);
  const after = makeOverview("main", "2".repeat(40), [makeFile("b.txt")]);
  const stashEntry: StashEntry = {
    index: 0,
    reference: "stash@{0}",
    commitId: "a".repeat(40),
    branch: "main",
    message: "旧暂存",
    createdAt: 1700000000,
  };
  const staleEntry: StashEntry = { ...stashEntry, index: 1, reference: "stash@{1}", message: "过期暂存" };
  const oldWorktree: LinkedWorktree = {
    path: "/repos/old-wt",
    isMain: false,
    isCurrent: false,
    headCommit: "1".repeat(40),
    branch: "old",
    detached: false,
    locked: false,
    lockReason: null,
    prunable: false,
    prunableReason: null,
    dirty: false,
    mergedIntoBase: false,
  };
  const freshWorktree: LinkedWorktree = { ...oldWorktree, path: "/repos/fresh-wt", branch: "fresh" };

  const staleStashRefresh = deferred<ServiceResult<StashEntry[]>>();
  const oldWorktrees = deferred<ServiceResult<LinkedWorktree[]>>();
  const freshWorktrees = deferred<ServiceResult<LinkedWorktree[]>>();
  let stashCalls = 0;
  let worktreeCalls = 0;
  let relocated = false;

  const { state, dispose } = createTestHarness(repos, {
    overview: async () => succeeded(relocated ? after : before),
    activateRepository: async (id) =>
      succeeded({ id, root: relocated ? "/repos/a2" : "/repos/a" }),
    relocateRepository: async (id, folder) => {
      relocated = true;
      return succeeded({ id, root: folder });
    },
    listStashes: async () => {
      stashCalls++;
      if (stashCalls === 1) return succeeded([stashEntry]);
      if (stashCalls === 2) return staleStashRefresh.promise;
      return succeeded<StashEntry[]>([]);
    },
    stashDetail: async () => succeeded({ entry: stashEntry, files: [] }),
    stashFileDiff: async () => succeeded<DiffContent>({ kind: "text", text: "", truncated: false }),
    listWorktrees: async () => {
      worktreeCalls++;
      return (worktreeCalls === 1 ? oldWorktrees : freshWorktrees).promise;
    },
  });

  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    await flushMicrotasks();
    expect(state.stashState.entries().length).toBe(1);

    const pendingStaleList = state.stashState.refreshList();
    state.setTab("worktrees");
    await flushMicrotasks();
    expect(worktreeCalls).toBeGreaterThanOrEqual(1);

    await state.relocateRepository("repo-a", "/repos/a2");
    await flushMicrotasks();
    expect(state.stashState.entries()).toEqual([]);
    expect(state.worktreeState.items()).toEqual([]);

    oldWorktrees.resolve(succeeded([oldWorktree]));
    staleStashRefresh.resolve(succeeded([staleEntry]));
    await pendingStaleList;
    await flushMicrotasks();
    expect(state.worktreeState.items()).toEqual([]);
    expect(state.stashState.entries()).toEqual([]);

    freshWorktrees.resolve(succeeded([freshWorktree]));
    await flushMicrotasks();
    expect(state.worktreeState.items().map((item) => item.path)).toEqual([freshWorktree.path]);
  } finally {
    dispose();
  }
});

function makeLinkedWorktree(path: string, branch: string, isCurrent = false): LinkedWorktree {
  return {
    path,
    isMain: isCurrent,
    isCurrent,
    headCommit: "1".repeat(40),
    branch,
    detached: false,
    locked: false,
    lockReason: null,
    prunable: false,
    prunableReason: null,
    dirty: false,
    mergedIntoBase: false,
  };
}

function createWorktreeModule(
  serviceOverrides: Partial<GitService>,
  callbacks: {
    onOpenPath?: (path: string) => Promise<void>;
    onRemoved?: (result: {
      path: string;
      removedBranch: string | null;
      branchDeleteSkippedReason: string | null;
      pruned: boolean;
      removedRepositoryIds: string[];
    }) => Promise<void>;
  } = {},
) {
  const service = {
    capabilities: fullCapabilities,
    listWorktrees: async () => succeeded<LinkedWorktree[]>([]),
    createWorktree: async (_id: string, branchName: string, _baseRef: string, targetPath: string) =>
      succeeded<LinkedWorktree>(makeLinkedWorktree(targetPath, branchName)),
    removeWorktree: async (_id: string, path: string) =>
      succeeded({
        path,
        removedBranch: null,
        branchDeleteSkippedReason: null,
        pruned: false,
        removedRepositoryIds: [],
      }),
    ...serviceOverrides,
  } as unknown as GitService;
  let repo!: Signal<string>;
  let visible!: Signal<boolean>;
  let epoch = 0;
  let worktrees!: WorktreeState;
  const dispose = mount(() => {
    repo = signal("repo-a");
    visible = signal(true);
    const coordinator: WriteCoordinator = {
      activeOperation: () => undefined,
      runWrite: async (_kind, _label, execute) => execute(repo()),
    };
    worktrees = createWorktrees({
      service,
      repo: () => repo(),
      epoch: () => epoch,
      visible: () => visible(),
      coordinator,
      onOpenPath: callbacks.onOpenPath ?? (async () => {}),
      onRemoved: callbacks.onRemoved ?? (async () => {}),
      onStatus: () => {},
    });
    return <View />;
  });
  return {
    worktrees,
    dispose,
    setRepo(value: string) {
      repo.set(value);
    },
    setVisible(value: boolean) {
      visible.set(value);
    },
    bumpEpoch() {
      epoch += 1;
    },
  };
}

function makeStashEntry(commitId: string, index = 0): StashEntry {
  return {
    index,
    reference: `stash@{${index}}`,
    commitId,
    branch: "main",
    message: `暂存 ${index}`,
    createdAt: 1700000000 + index,
  };
}

function makeStashFile(path: string, source: StashFileChange["source"] = "tracked"): StashFileChange {
  return { path, originalPath: null, status: "M", source };
}

test("工作树创建成功切换后不再重复刷新旧列表，未切换或异常时回退刷新一次", async () => {
  const created = makeLinkedWorktree("/repos/new-wt", "feat/new");
  let listCalls = 0;
  const opened: string[] = [];
  const switched = createWorktreeModule(
    {
      listWorktrees: async () => {
        listCalls++;
        return succeeded<LinkedWorktree[]>([created]);
      },
      createWorktree: async () => succeeded(created),
    },
    {
      onOpenPath: async (path) => {
        opened.push(path);
        switched.setRepo("repo-new");
        switched.setVisible(false);
      },
    },
  );
  try {
    await flushMicrotasks();
    listCalls = 0;
    expect(await switched.worktrees.create("feat/new", "main", "/repos/new-wt")).toBe(true);
    expect(opened).toEqual(["/repos/new-wt"]);
    expect(listCalls).toBe(0);
  } finally {
    switched.dispose();
  }

  const fallbackList = deferred<ServiceResult<LinkedWorktree[]>>();
  let fallbackCalls = 0;
  const fallback = createWorktreeModule(
    {
      listWorktrees: async () => {
        fallbackCalls++;
        return fallbackCalls === 1 ? succeeded<LinkedWorktree[]>([]) : fallbackList.promise;
      },
      createWorktree: async () => succeeded(created),
    },
    { onOpenPath: async () => {} },
  );
  try {
    await flushMicrotasks();
    const initialCalls = fallbackCalls;
    const pending = fallback.worktrees.create("feat/new", "main", "/repos/new-wt");
    await flushMicrotasks();
    expect(fallbackCalls).toBe(initialCalls + 1);
    expect(fallback.worktrees.items().some((item) => item.path === "/repos/new-wt")).toBe(true);
    expect(fallback.worktrees.selectedPath()).toBe("/repos/new-wt");
    fallbackList.resolve(succeeded([created]));
    expect(await pending).toBe(true);
    expect(fallback.worktrees.items().some((item) => item.path === "/repos/new-wt")).toBe(true);
  } finally {
    fallback.dispose();
  }

  let errorListCalls = 0;
  const failing = createWorktreeModule(
    {
      listWorktrees: async () => {
        errorListCalls++;
        return succeeded<LinkedWorktree[]>([created]);
      },
      createWorktree: async () => succeeded(created),
    },
    { onOpenPath: async () => { throw new Error("打开新工作树失败"); } },
  );
  try {
    await flushMicrotasks();
    errorListCalls = 0;
    let failed = false;
    try {
      await failing.worktrees.create("feat/new", "main", "/repos/new-wt");
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(errorListCalls).toBe(1);
  } finally {
    failing.dispose();
  }
});

test("移除工作树先同步清理再并行刷新列表，任一异常不阻断另一方收敛", async () => {
  const events: string[] = [];
  let currentEpoch = 0;
  let releaseRemoved!: () => void;
  const removedGate = new Promise<void>((resolve) => { releaseRemoved = resolve; });
  let refreshEpoch = -1;
  let listCalls = 0;
  const harness = createWorktreeModule(
    {
      listWorktrees: async () => {
        listCalls++;
        events.push("refresh");
        refreshEpoch = currentEpoch;
        return succeeded<LinkedWorktree[]>([]);
      },
      removeWorktree: async (_id, path) =>
        succeeded({
          path,
          removedBranch: null,
          branchDeleteSkippedReason: null,
          pruned: false,
          removedRepositoryIds: [],
        }),
    },
    {
      onRemoved: async () => {
        harness.bumpEpoch();
        currentEpoch += 1;
        events.push("removed-sync");
        await removedGate;
        events.push("removed-done");
      },
    },
  );
  try {
    await flushMicrotasks();
    listCalls = 0;
    events.length = 0;
    const pending = harness.worktrees.remove("/repos/old", false, false);
    await flushMicrotasks();
    expect(events).toEqual(["removed-sync", "refresh"]);
    expect(listCalls).toBe(1);
    expect(refreshEpoch).toBe(1);
    releaseRemoved();
    expect(await pending).toBe(true);
    expect(events).toEqual(["removed-sync", "refresh", "removed-done"]);
  } finally {
    harness.dispose();
  }
});

test("暂存箱按标量键与 BoundedLru 缓存复用详情和差异并隔离错配请求", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const entryA = makeStashEntry("a".repeat(40), 0);
  const entryB = makeStashEntry("b".repeat(40), 1);
  const filesA = [makeStashFile("a1.txt"), makeStashFile("a2.txt")];
  const filesB = [makeStashFile("b1.txt", "untracked")];
  const filesByCommit: Record<string, StashFileChange[]> = {
    [entryA.commitId]: filesA,
    [entryB.commitId]: filesB,
  };
  let detailCalls = 0;
  let diffCalls = 0;
  const diffRequests: { commitId: string; path: string }[] = [];
  const { state, dispose } = createTestHarness(repos, {
    listStashes: async () => succeeded([{ ...entryA }, { ...entryB }]),
    stashDetail: async (_id, commitId) => {
      detailCalls++;
      return succeeded({ entry: commitId === entryB.commitId ? entryB : entryA, files: filesByCommit[commitId] ?? [] });
    },
    stashFileDiff: async (_id, commitId, path) => {
      diffCalls++;
      diffRequests.push({ commitId, path });
      return succeeded<DiffContent>({ kind: "text", text: path, truncated: false });
    },
  });
  try {
    await flushMicrotasks();
    state.stashState.openDialog();
    await flushMicrotasks();
    expect(detailCalls).toBe(1);
    expect(diffCalls).toBe(1);
    expect(diffRequests).toEqual([{ commitId: entryA.commitId, path: "a1.txt" }]);

    // 列表刷新返回新数组但选中 commitId 未变，不触发重复详情与差异读取。
    await state.stashState.refreshList(false);
    await flushMicrotasks();
    expect(detailCalls).toBe(1);
    expect(diffCalls).toBe(1);

    // 两条暂存来回切换 4 次：仅首次进入 B 新增 1 次详情与 1 次差异。
    for (const commitId of [entryB.commitId, entryA.commitId, entryB.commitId, entryA.commitId]) {
      state.stashState.selectEntry(commitId);
      await flushMicrotasks();
    }
    expect(detailCalls).toBe(2);
    expect(diffCalls).toBe(2);
    for (const request of diffRequests) {
      expect(filesByCommit[request.commitId]!.some((file) => file.path === request.path)).toBe(true);
    }

    // 同暂存两个文件往返切换 4 次：仅新增 1 次文件差异读取。
    for (const file of [filesA[1]!, filesA[0]!, filesA[1]!, filesA[0]!]) {
      state.stashState.selectFile(file);
      await flushMicrotasks();
    }
    expect(diffCalls).toBe(3);

    // 关闭后重开且列表未变：详情与差异全部命中缓存。
    state.stashState.closeDialog();
    await flushMicrotasks();
    state.stashState.openDialog();
    await flushMicrotasks();
    expect(detailCalls).toBe(2);
    expect(diffCalls).toBe(3);
  } finally {
    dispose();
  }
});

test("暂存详情读取失败不写入缓存且重新选择可重试成功", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const entryA = makeStashEntry("a".repeat(40), 0);
  const entryB = makeStashEntry("b".repeat(40), 1);
  let detailAttempts = 0;
  const { state, dispose } = createTestHarness(repos, {
    listStashes: async () => succeeded([{ ...entryA }, { ...entryB }]),
    stashDetail: async (_id, commitId) => {
      detailAttempts++;
      if (commitId === entryA.commitId && detailAttempts === 1) {
        return failed(makeError("读取暂存详情", commitId, "临时读取失败"));
      }
      return succeeded({
        entry: commitId === entryB.commitId ? entryB : entryA,
        files: [makeStashFile("retry.txt")],
      });
    },
    stashFileDiff: async () => succeeded<DiffContent>({ kind: "text", text: "ok", truncated: false }),
  });
  try {
    await flushMicrotasks();
    state.stashState.openDialog();
    await flushMicrotasks();
    expect(detailAttempts).toBe(1);
    expect(state.stashState.detail()?.ok).toBe(false);
    state.stashState.selectEntry(entryB.commitId);
    await flushMicrotasks();
    state.stashState.selectEntry(entryA.commitId);
    await flushMicrotasks();
    expect(detailAttempts).toBe(3);
    expect(state.stashState.detail()?.ok).toBe(true);
    expect(state.stashState.detailFiles().length).toBe(1);
  } finally {
    dispose();
  }
});

test("打开仓库后并行刷新仓库列表与加载目标工作区并先释放操作锁", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const newRepo: RepositoryEntry = { id: "repo-new", path: "/repos/new", pinned: false };
  const events: string[] = [];
  const reposGate = deferred<ServiceResult<RepositoryEntry[]>>();
  let repoListCalls = 0;
  let activeDuringLoad: unknown = "unset";
  const { state, dispose } = createTestHarness(repos, {
    openFolder: async (folder) => {
      events.push("openFolder");
      return succeeded({ id: "repo-new", root: folder });
    },
    repositories: async () => {
      repoListCalls++;
      if (repoListCalls === 1) return succeeded(repos);
      events.push("repositories:start");
      return reposGate.promise;
    },
    activateRepository: async (id) => {
      events.push("activate:" + id);
      return succeeded({ id, root: id === "repo-new" ? "/repos/new" : "/repos/a" });
    },
    overview: async (id) => {
      if (id === "repo-new") {
        events.push("overview:repo-new");
        activeDuringLoad = state.activeOperation();
      }
      return succeeded(makeOverview("main", "1".repeat(40), [makeFile("a.txt")]));
    },
  });
  try {
    await flushMicrotasks();
    events.length = 0;
    const opening = state.openFolder("/repos/new");
    await flushMicrotasks();
    expect(events).toContain("openFolder");
    expect(events).toContain("repositories:start");
    expect(events).toContain("overview:repo-new");
    expect(activeDuringLoad).toBeUndefined();
    reposGate.resolve(succeeded([...repos, newRepo]));
    await opening;
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-new");
  } finally {
    dispose();
  }
});

test("启动时仓库列表与首个工作区加载不被 git 版本探测阻塞", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const versionGate = deferred<ServiceResult<string>>();
  const { state, dispose } = createTestHarness(repos, {
    gitVersion: () => versionGate.promise,
  });
  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    expect(state.loading()).toBe(false);
    expect(state.gitVersion()).toBe("");

    versionGate.resolve(succeeded("git version 2.99.0"));
    await flushMicrotasks();
    expect(state.gitVersion()).toBe("git version 2.99.0");
  } finally {
    dispose();
  }
});

test("重定位当前仓库时并行刷新仓库列表与加载目标工作区并先释放操作锁", async () => {
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const after = makeOverview("main", "2".repeat(40), [makeFile("b.txt")]);
  const reposGate = deferred<ServiceResult<RepositoryEntry[]>>();
  const overviewGate = deferred<ServiceResult<WorkspaceOverview>>();
  const events: string[] = [];
  let repoListCalls = 0;
  let relocating = false;
  let activeDuringLoad: unknown = "unset";
  const { state, dispose } = createTestHarness(repos, {
    repositories: async () => {
      repoListCalls++;
      if (repoListCalls === 1) return succeeded(repos);
      events.push("repositories:start");
      return reposGate.promise;
    },
    relocateRepository: async (id, folder) => {
      relocating = true;
      return succeeded({ id, root: folder });
    },
    overview: async () => {
      if (!relocating) return succeeded(makeOverview("main", "1".repeat(40), [makeFile("a.txt")]));
      events.push("overview:relocating");
      activeDuringLoad = state.activeOperation();
      return overviewGate.promise;
    },
  });
  try {
    await flushMicrotasks();
    events.length = 0;
    const relocatingTask = state.relocateRepository("repo-a", "/repos/a2");
    await flushMicrotasks();
    expect(events).toContain("repositories:start");
    expect(events).toContain("overview:relocating");
    expect(activeDuringLoad).toBeUndefined();

    reposGate.resolve(succeeded([{ id: "repo-a", path: "/repos/a2", pinned: true }]));
    overviewGate.resolve(succeeded(after));
    await relocatingTask;
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    expect(state.loading()).toBe(false);
    expect(state.status()).toContain("已重新定位");
  } finally {
    dispose();
  }
});

test("移除当前仓库时并行刷新仓库列表与加载下一个工作区并先释放操作锁", async () => {
  const repos: RepositoryEntry[] = [
    { id: "repo-a", path: "/repos/a", pinned: true },
    { id: "repo-b", path: "/repos/b", pinned: true },
  ];
  const remaining: RepositoryEntry[] = [{ id: "repo-b", path: "/repos/b", pinned: true }];
  const reposGate = deferred<ServiceResult<RepositoryEntry[]>>();
  const overviewGate = deferred<ServiceResult<WorkspaceOverview>>();
  const events: string[] = [];
  let repoListCalls = 0;
  let removing = false;
  let activeDuringLoad: unknown = "unset";
  const { state, dispose } = createTestHarness(repos, {
    repositories: async () => {
      repoListCalls++;
      if (repoListCalls === 1) return succeeded(repos);
      events.push("repositories:start");
      return reposGate.promise;
    },
    removeRepository: async () => succeeded(undefined),
    overview: async (id) => {
      if (!removing || id !== "repo-b") {
        return succeeded(
          id === "repo-a"
            ? makeOverview("main", "1".repeat(40), [makeFile("a.txt")])
            : makeOverview("main", "2".repeat(40), [makeFile("b.txt")]),
        );
      }
      events.push("overview:repo-b");
      activeDuringLoad = state.activeOperation();
      return overviewGate.promise;
    },
  });
  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    events.length = 0;
    removing = true;
    const removingTask = state.removeRepository("repo-a");
    await flushMicrotasks();
    expect(events).toContain("repositories:start");
    expect(events).toContain("overview:repo-b");
    expect(activeDuringLoad).toBeUndefined();

    reposGate.resolve(succeeded(remaining));
    overviewGate.resolve(succeeded(makeOverview("main", "2".repeat(40), [makeFile("b.txt")])));
    await removingTask;
    await flushMicrotasks();
    expect(state.repo()).toBe("repo-b");
    expect(state.settledRepo()).toBe("repo-b");
    expect(state.loading()).toBe(false);
  } finally {
    dispose();
  }
});

test("加载干净仓库时与概览并行预取暂存列表与最近提交摘要且不重复读取", async () => {
  const head = "1".repeat(40);
  const entry = makeStashEntry("a".repeat(40));
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: true }];
  const overviewGate = deferred<ServiceResult<WorkspaceOverview>>();
  const stashGate = deferred<ServiceResult<StashEntry[]>>();
  const historyGate = deferred<ServiceResult<HistoryPage>>();
  const events: string[] = [];
  let stashCalls = 0;
  let historyCalls = 0;
  const { state, dispose } = createTestHarness(repos, {
    overview: async () => {
      events.push("overview");
      return overviewGate.promise;
    },
    listStashes: async () => {
      stashCalls++;
      events.push("listStashes");
      return stashGate.promise;
    },
    history: async (id, _start, _offset, _limit, scope, branch, query) => {
      historyCalls++;
      events.push("history:" + scope);
      return historyGate.promise;
    },
  });
  try {
    await flushMicrotasks();
    expect(events).toContain("listStashes");
    expect(events).toContain("history:currentHead");
    expect(stashCalls).toBe(1);
    expect(historyCalls).toBe(1);

    overviewGate.resolve(succeeded(makeOverview("main", head, [])));
    stashGate.resolve(succeeded([entry]));
    historyGate.resolve(
      succeeded<HistoryPage>({
        startCommit: head,
        commits: [makeSummary(head, "clean head", { branches: ["main"] })],
        nextOffset: null,
        scanTruncated: false,
      }),
    );
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");
    expect(state.stashState.entries()).toEqual([entry]);
    expect(state.logState.headCommitRow()?.fullSha).toBe(head);
    expect(stashCalls).toBe(1);
    expect(historyCalls).toBe(1);
  } finally {
    dispose();
  }
});

test("监听触发概览刷新时，未改动的当前文件不重复读取 fileDiff", async () => {
  let emitWatch: Parameters<GitService["startWatch"]>[2] | undefined;
  let files = [makeFile("a.txt")];
  let diffCalls = 0;

  const { state, dispose } = createTestHarness([{ id: "repo-a", path: "/repos/a", pinned: false }], {
    overview: async () => succeeded(makeOverview("main", "1".repeat(40), files)),
    fileDiff: async () => {
      diffCalls++;
      return succeeded<DiffContent>({ kind: "text", text: "@@ -1 +1 @@\n-a\n+b\n", truncated: false });
    },
    startWatch: async (_id, _mode, onEvent) => {
      emitWatch = onEvent;
      return succeeded(undefined);
    },
  });

  let reader!: ReturnType<State["createPatchReader"]>;
  state.setTab("changes");
  const unmountReader = mount(() => {
    reader = state.createPatchReader();
    return <View />;
  });

  try {
    await flushMicrotasks();
    expect(reader.result()?.file.path).toBe("a.txt");
    expect(diffCalls).toBe(1);
    expect(emitWatch).toBeDefined();
    const initialFileRef = state.activeOverviewFile();

    // 无关文件变化会重建概览里的文件状态对象，但当前文件未改动时不应重读差异。
    files = [makeFile("a.txt"), makeFile("b.txt")];
    emitWatch!({
      worktreeId: "repo-a",
      worktreeChanged: true,
      gitStateChanged: false,
      gitRefsChanged: false,
      rescan: false,
      pathsOverflow: false,
      hasDirEvent: false,
      touchedPaths: ["b.txt"],
      degradedReason: null,
    });
    await flushMicrotasks();
    expect(state.activeOverviewFile()?.path).toBe("a.txt");
    expect(state.activeOverviewFile()).not.toBe(initialFileRef);
    expect(diffCalls).toBe(1);

    // 事件命中当前文件时仍需刷新其差异。
    emitWatch!({
      worktreeId: "repo-a",
      worktreeChanged: true,
      gitStateChanged: false,
      gitRefsChanged: false,
      rescan: false,
      pathsOverflow: false,
      hasDirEvent: false,
      touchedPaths: ["a.txt"],
      degradedReason: null,
    });
    await flushMicrotasks();
    expect(diffCalls).toBe(2);
  } finally {
    unmountReader();
    dispose();
  }
});

test("移除最后一个仓库期间打开新仓库时，旧列表刷新不会清空新工作区", async () => {
  let repoList: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: false }];
  let listCall = 0;
  const removalRefreshGate = deferred<ServiceResult<RepositoryEntry[]>>();
  const { state, dispose } = createTestHarness(repoList, {
    repositories: async () => {
      listCall++;
      if (listCall === 2) return removalRefreshGate.promise;
      return succeeded(repoList);
    },
    removeRepository: async () => {
      repoList = [];
      return succeeded(undefined);
    },
    openFolder: async (folder) => {
      repoList = [{ id: "repo-b", path: folder, pinned: false }];
      return succeeded({ id: "repo-b", root: folder });
    },
    overview: async (id) =>
      succeeded(makeOverview("main", id === "repo-b" ? "2".repeat(40) : "1".repeat(40), [makeFile(`${id}.txt`)])),
  });
  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");

    const removePromise = state.removeRepository("repo-a");
    await flushMicrotasks();
    // 操作锁已提前释放，用户在旧刷新返回前打开新仓库。
    expect(state.busy()).toBe("");
    await state.openFolder("/repos/b");
    await flushMicrotasks();
    expect(state.repo()).toBe("repo-b");
    expect(state.settledRepo()).toBe("repo-b");

    // 旧的空列表刷新此时才返回，不得抹掉已打开的 repo-b。
    removalRefreshGate.resolve(succeeded([]));
    await removePromise;
    await flushMicrotasks();
    expect(state.repo()).toBe("repo-b");
    expect(state.settledRepo()).toBe("repo-b");
    expect(state.overview()?.files[0]?.path).toBe("repo-b.txt");
  } finally {
    dispose();
  }
});

test("移除最后一个仓库后刷新仓库列表失败仍进入空仓库状态", async () => {
  let listCall = 0;
  const { state, dispose } = createTestHarness([{ id: "repo-a", path: "/repos/a", pinned: false }], {
    repositories: async () => {
      listCall++;
      if (listCall === 1) return succeeded([{ id: "repo-a", path: "/repos/a", pinned: false }]);
      return failed(makeError("读取仓库列表", "/repos", "列表不可用"));
    },
    removeRepository: async () => succeeded(undefined),
  });
  try {
    await flushMicrotasks();
    expect(state.settledRepo()).toBe("repo-a");

    await state.removeRepository("repo-a");
    await flushMicrotasks();

    expect(state.repos()).toEqual([]);
    expect(state.overview()).toBeUndefined();
    expect(state.repo()).toBe("");
    expect(state.settledRepo()).toBe("");
    expect(state.loading()).toBe(false);
    expect(state.skeleton()).toBe(false);
    expect(state.refreshing()).toBe(false);
    expect(state.status()).toBe("尚未打开仓库");
  } finally {
    dispose();
  }
});

test("重新打开同一仓库后显式刷新暂存列表不会消费陈旧预取快照", async () => {
  const firstEntry = makeStashEntry("a".repeat(40));
  const secondEntry = makeStashEntry("b".repeat(40));
  let currentStashes: StashEntry[] = [firstEntry];
  let stashCalls = 0;
  const repos: RepositoryEntry[] = [{ id: "repo-a", path: "/repos/a", pinned: false }];
  const { state, dispose } = createTestHarness(repos, {
    openFolder: async (folder) => succeeded({ id: "repo-a", root: folder }),
    listStashes: async () => {
      stashCalls++;
      return succeeded(currentStashes);
    },
    overview: async () => succeeded(makeOverview("main", "1".repeat(40), [makeFile("a.txt")])),
  });
  try {
    await flushMicrotasks();
    expect(state.stashState.entries()).toEqual([firstEntry]);
    expect(stashCalls).toBe(1);

    // 重新打开同一仓库（同 repo+epoch），不应残留未消费的旧暂存快照。
    await state.openFolder("/repos/a");
    await flushMicrotasks();

    // 外部新增暂存条目后，显式刷新必须读取最新列表而非陈旧快照。
    currentStashes = [secondEntry, firstEntry];
    await state.stashState.refreshList(false);
    await flushMicrotasks();
    expect(state.stashState.entries()).toEqual([secondEntry, firstEntry]);
  } finally {
    dispose();
  }
});

test("监听启动期间窗口切档后启动完成会自动补发校准档位", async () => {
  const startGate = deferred<ServiceResult<void>>();
  const modeCalls: Array<{ id: string; mode: string }> = [];
  const { state, dispose } = createTestHarness(
    [{ id: "repo-a", path: "/repos/a", pinned: false }],
    {
      capabilities: {
        fileWatch: true,
        commit: true,
        discard: true,
        history: true,
        historyFilter: true,
        diffContextExpand: true,
        branchWrite: true,
        remoteSync: true,
        worktreeManage: true,
        stash: true,
      },
      startWatch: async () => startGate.promise,
      setWatchMode: (id, mode) => {
        modeCalls.push({ id, mode });
      },
      stopWatch: () => {},
      stopWatchAndWait: async () => {},
    },
  );
  try {
    await flushMicrotasks();
    // 启动尚未完成时窗口切换至 inactive
    state.setWindowMode("inactive");
    await flushMicrotasks();
    const beforeResolve = modeCalls.length;
    startGate.resolve(succeeded(undefined));
    await flushMicrotasks();
    // 启动完成后必须补发校准切档，确保原生监听不滞留在启动时的 active 档位
    expect(modeCalls.length).toBeGreaterThan(beforeResolve);
    expect(modeCalls.at(-1)).toEqual({ id: "repo-a", mode: "inactive" });
  } finally {
    dispose();
  }
});

test("后台恢复与系统唤醒在弹层阻塞期间保留强制补刷并在解除后排空", async () => {
  let overviewCalls = 0;
  let files = [makeFile("a.txt")];
  const { state, dispose } = createTestHarness(
    [{ id: "repo-a", path: "/repos/a", pinned: false }],
    {
      overview: async () => {
        overviewCalls++;
        return succeeded(makeOverview("main", "1".repeat(40), files));
      },
    },
  );
  try {
    await flushMicrotasks();
    const callsBefore = overviewCalls;
    state.setWindowMode("background");
    await flushMicrotasks();
    // 打开分支弹层制造瞬时阻塞，再切回 active 触发后台恢复补刷
    state.popup.set("branches");
    files = [makeFile("a.txt"), makeFile("b.txt")];
    state.setWindowMode("active");
    await flushMicrotasks();
    expect(overviewCalls).toBe(callsBefore);

    // 关闭弹层解除阻塞后，挂起的强制补刷必须排空并同步新文件
    state.popup.set("");
    await flushMicrotasks(20);
    expect(overviewCalls).toBeGreaterThan(callsBefore);
    expect(state.overview()?.files.map((f) => f.path)).toEqual(["a.txt", "b.txt"]);
  } finally {
    dispose();
  }
});

test("切回历史仓库同步最新标签且手动刷新同步历史引用与暂存列表", async () => {
  const repos: RepositoryEntry[] = [
    { id: "a", path: "/repos/a", pinned: true },
    { id: "b", path: "/repos/b", pinned: true },
  ];
  let tagsA: string[] = [];
  let stashReads = 0;
  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) => succeeded(makeOverview("main", id.repeat(40), [makeFile(id + ".txt")])),
    history: async (id) =>
      succeeded({
        startCommit: id.repeat(40),
        commits: [
          {
            ...makeSummary(id.repeat(40), "commit " + id),
            tags: id === "a" ? [...tagsA] : [],
          },
        ],
        nextOffset: null,
        scanTruncated: false,
      }),
    commitDetail: async (id, commit) =>
      succeeded<Detail>({
        commit: { ...makeSummary(commit, "commit " + id), tags: id === "a" ? [...tagsA] : [] },
        parentId: null,
        files: [{ path: id + ".txt", status: "M" }],
      }),
    listStashes: async () => {
      stashReads++;
      return succeeded([]);
    },
  });
  try {
    await flushMicrotasks();
    state.setTab("history");
    await flushMicrotasks(16);
    expect(state.logState.info()?.commit.tags).toEqual([]);

    // 切到仓库 b，期间仓库 a 在外部新增标签 v2.0
    state.switchRepo("b");
    await flushMicrotasks(20);
    tagsA = ["v2.0"];

    // 切回仓库 a：详情视图同步显示最新标签 v2.0
    state.switchRepo("a");
    await flushMicrotasks(20);
    expect(state.logState.info()?.commit.tags).toEqual(["v2.0"]);

    // 手动刷新必须递增 refsRefreshSeq，带动历史引用与暂存列表重读
    const stashesBefore = stashReads;
    tagsA = ["v2.0", "v2.1"];
    await state.refresh();
    await flushMicrotasks(20);
    expect(stashReads).toBeGreaterThan(stashesBefore);
    expect(state.logState.info()?.commit.tags).toEqual(["v2.0", "v2.1"]);
  } finally {
    dispose();
  }
});

test("选择性提交后清理消失文件的选中路径且追加自动填充草稿不泄漏到切仓后", async () => {
  const repos: RepositoryEntry[] = [
    { id: "a", path: "/repos/a", pinned: true },
    { id: "b", path: "/repos/b", pinned: true },
  ];
  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) =>
      succeeded(makeOverview("main", id.repeat(40), [makeFile("first.txt"), makeFile("second.txt")])),
    commitDetail: async (_id, commit) =>
      succeeded<Detail>({
        commit: makeSummary(commit, "last amend subject"),
        parentId: null,
        files: [{ path: "first.txt", status: "M" }],
      }),
    previewCommit: async (id, draft) =>
      succeeded({
        token: "tok-1",
        root: "/repos/" + id,
        branch: "main",
        head: id.repeat(40),
        amend: false,
        rewritePublishedWarning: false,
        message: draft.message,
        files: [{ path: "first.txt", originalPath: null, action: "M" }],
      }),
    commit: async () =>
      succeeded({
        commitId: "9".repeat(40),
        branch: "main",
        parentIds: ["a".repeat(40)],
        verification: "matched" as const,
        differences: [],
        mismatch: null,
        verificationError: null,
        overview: makeOverview("main", "9".repeat(40), [makeFile("second.txt")]),
        refreshError: null,
      }),
  });
  try {
    await flushMicrotasks();
    // 1. 验证追加模式自动填充草稿切仓时不泄漏也不持久化为普通提交草稿
    state.setCommitMode("amend");
    await flushMicrotasks(12);
    expect(state.draft()).toBe("last amend subject");
    state.switchRepo("b");
    await flushMicrotasks(16);
    expect(state.commitMode()).toBe("commit");
    expect(state.draft()).toBe("");
    state.switchRepo("a");
    await flushMicrotasks(16);
    expect(state.commitMode()).toBe("commit");
    expect(state.draft()).toBe("");

    // 2. 验证选择性提交成功后，已消失的选中文件被立即清理
    state.selected.set("first.txt");
    state.submission.setSelection(["first.txt"]);
    state.submission.setMessage("commit first");
    await state.submit();
    await flushMicrotasks();
    await state.confirmCommit();
    await flushMicrotasks();
    expect(state.selected()).toBe("");
  } finally {
    dispose();
  }
});

test("切仓预读历史首条哈希与概览 HEAD 不一致时拒绝落盘并重拉最新历史", async () => {
  const repos: RepositoryEntry[] = [
    { id: "a", path: "/repos/a", pinned: true },
    { id: "b", path: "/repos/b", pinned: true },
  ];
  let bHistoryCall = 0;
  const { state, dispose } = createTestHarness(repos, {
    overview: async (id) =>
      succeeded(makeOverview("main", id === "b" ? "2".repeat(40) : "1".repeat(40), [])),
    history: async (id) => {
      if (id === "b") {
        bHistoryCall++;
        const sha = bHistoryCall === 1 ? "0".repeat(40) : "2".repeat(40);
        return succeeded({
          startCommit: sha,
          commits: [makeSummary(sha, bHistoryCall === 1 ? "stale b" : "fresh b")],
          nextOffset: null,
          scanTruncated: false,
        });
      }
      return succeeded({
        startCommit: "1".repeat(40),
        commits: [makeSummary("1".repeat(40), "commit a")],
        nextOffset: null,
        scanTruncated: false,
      });
    },
  });
  try {
    await flushMicrotasks();
    state.setTab("history");
    await flushMicrotasks(16);
    state.switchRepo("b");
    await flushMicrotasks(24);
    expect(bHistoryCall).toBeGreaterThanOrEqual(2);
    expect(state.logState.commits()[0]?.fullSha).toBe("2".repeat(40));
  } finally {
    dispose();
  }
});

test("单文件撤销、提交版本漂移自动刷新与静默刷新从工作区错误恢复", async () => {
  let overviewShouldFail = true;
  let commitCalls = 0;
  let overviewCalls = 0;
  const { state, dispose } = createTestHarness(
    [{ id: "repo-a", path: "/repos/a", pinned: false }],
    {
      overview: async () => {
        overviewCalls++;
        if (overviewShouldFail) {
          return failed(makeError("刷新工作树概览", "repo-a", "临时不可用"));
        }
        return succeeded(makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")]));
      },
      discardFile: async (_id, path) =>
        succeeded({
          path,
          overview: makeOverview("main", "1".repeat(40), [makeFile("b.txt")]),
          refreshError: null,
        }),
      previewCommit: async (_id, draft) =>
        succeeded({
          token: "tok-vc",
          root: "/repos/a",
          branch: "main",
          head: "1".repeat(40),
          amend: false,
          rewritePublishedWarning: false,
          message: draft.message,
          files: [{ path: "b.txt", originalPath: null, action: "M" }],
        }),
      commit: async () => {
        commitCalls++;
        return failed({ ...makeError("提交", "repo-a", "版本已变化"), kind: "versionChanged" });
      },
    },
  );
  try {
    await flushMicrotasks();
    expect(state.workspaceError()).toBeDefined();

    // 静默刷新在工作区恢复正常后清除 workspaceError 并同步文件列表
    overviewShouldFail = false;
    state.onSystemWake();
    await flushMicrotasks(20);
    expect(state.workspaceError()).toBeUndefined();
    expect(state.overview()?.files.map((f) => f.path)).toEqual(["a.txt", "b.txt"]);

    // 单文件撤销清理已消失文件的选中状态
    state.selected.set("a.txt");
    await state.discardFile("a.txt");
    await flushMicrotasks();
    expect(state.selected()).toBe("");
    expect(state.overview()?.files.map((f) => f.path)).toEqual(["b.txt"]);

    // 提交返回 versionChanged 自动触发工作区刷新
    const ovBefore = overviewCalls;
    state.submission.setSelection(["b.txt"]);
    state.submission.setMessage("try commit");
    await state.submit();
    await flushMicrotasks();
    await state.confirmCommit();
    await flushMicrotasks();
    expect(commitCalls).toBe(1);
    expect(overviewCalls).toBeGreaterThan(ovBefore);
  } finally {
    dispose();
  }
});

test("createVisualFeedback 按仓库与代际严格隔离并支持覆盖与清理", () => {
  const repo = signal("repo-a");
  const epochs = new Map<string, number>([
    ["repo-a", 1],
    ["repo-b", 1],
  ]);
  const dispose = mount(() => {
    const fb = createVisualFeedback({
      repo,
      epochOf: (id) => epochs.get(id) ?? 0,
      ttl: 0,
    });
    expect(fb.current()).toBeUndefined();

    // 记录 repo-a 的已确认变化
    const first = fb.record({
      operationId: 10,
      repoId: "repo-a",
      epoch: 1,
      kind: "commit",
      targets: [{ type: "commit", sha: "a".repeat(40) }],
    });
    expect(first).toBeDefined();
    expect(fb.current()?.id).toBe(first!.id);

    // 切到 repo-b 时不可见 repo-a 的反馈
    repo.set("repo-b");
    expect(fb.current()).toBeUndefined();

    // 切回 repo-a 若代际未变仍可见，代际递增后立即隔离
    repo.set("repo-a");
    expect(fb.current()?.id).toBe(first!.id);
    epochs.set("repo-a", 2);
    // 重新触发计算（切仓再切回或新记录）后旧代际反馈不可见
    repo.set("repo-b");
    repo.set("repo-a");
    expect(fb.current()).toBeUndefined();

    // 新反馈覆盖旧反馈
    const second = fb.record({
      operationId: 11,
      repoId: "repo-a",
      epoch: 2,
      kind: "discard",
      targets: [{ type: "file", path: "src/index.ts" }],
    });
    expect(fb.current()?.id).toBe(second!.id);
    expect(fb.current()?.kind).toBe("discard");

    fb.clear("repo-a");
    expect(fb.current()).toBeUndefined();
    return <View />;
  });
  dispose();
});

test("业务视觉反馈仅在主动操作确认成功时产生，静默刷新与刷新失败不误触发", async () => {
  const commitSha = "9".repeat(40);
  const initialOverview = makeOverview("main", "1".repeat(40), [makeFile("a.txt"), makeFile("b.txt")]);
  const afterDiscard = makeOverview("main", "1".repeat(40), [makeFile("b.txt")]);
  const afterCommit = makeOverview("main", commitSha, []);
  let currentOverview = initialOverview;
  let commitRefreshFail = false;

  const { state, dispose } = createTestHarness(
    [{ id: "repo-a", path: "/repos/a", pinned: true }],
    {
      overview: async () => succeeded(currentOverview),
      discardFile: async (_id, path) => {
        currentOverview = afterDiscard;
        return succeeded({ path, overview: afterDiscard, refreshError: null });
      },
      previewCommit: async (_id, draft) =>
        succeeded({
          token: "tok-vf",
          root: "/repos/a",
          branch: "main",
          head: "1".repeat(40),
          amend: false,
          rewritePublishedWarning: false,
          message: draft.message,
          files: [{ path: "b.txt", originalPath: null, action: "M" }],
        }),
      commit: async () => {
        if (commitRefreshFail) {
          return succeeded({
            commitId: commitSha,
            branch: "main",
            parentIds: ["1".repeat(40)],
            verification: "matched",
            differences: [],
            verificationError: null,
            overview: null,
            refreshError: makeError("刷新工作树", "repo-a", "刷新失败"),
          });
        }
        currentOverview = afterCommit;
        return succeeded({
          commitId: commitSha,
          branch: "main",
          parentIds: ["1".repeat(40)],
          verification: "matched",
          differences: [],
          verificationError: null,
          overview: afterCommit,
          refreshError: null,
        });
      },
    },
  );
  try {
    await flushMicrotasks();
    // 初始加载与静默刷新不得产生成功视觉反馈
    expect(state.visualChange()).toBeUndefined();
    state.onSystemWake();
    await flushMicrotasks(20);
    expect(state.visualChange()).toBeUndefined();

    // 主动撤销单文件确认成功：产生 discard + file 反馈
    await state.discardFile("a.txt");
    await flushMicrotasks();
    const discardChange = state.visualChange();
    expect(discardChange?.kind).toBe("discard");
    expect(discardChange?.targets).toEqual([{ type: "file", path: "a.txt" }]);

    // 提交但刷新失败：不得覆盖为新的成功提交反馈
    commitRefreshFail = true;
    state.submission.setSelection(["b.txt"]);
    state.submission.setMessage("feat: refresh fail");
    await state.submit();
    await flushMicrotasks();
    await state.confirmCommit();
    await flushMicrotasks();
    expect(state.visualChange()?.id).toBe(discardChange!.id);

    // 手动刷新解除阻塞后，再次提交且概览确认就绪：产生 commit + sha + file + ref 反馈
    commitRefreshFail = false;
    await state.refresh();
    await flushMicrotasks();
    state.submission.setSelection(["b.txt"]);
    state.submission.setMessage("feat: confirmed commit");
    await state.submit();
    await flushMicrotasks();
    await state.confirmCommit();
    await flushMicrotasks();
    const commitChange = state.visualChange();
    expect(commitChange?.kind).toBe("commit");
    expect(commitChange?.targets).toContainEqual({ type: "commit", sha: commitSha });
    expect(commitChange?.targets).toContainEqual({ type: "file", path: "b.txt" });
    expect(commitChange?.targets).toContainEqual({ type: "ref", name: "HEAD" });
  } finally {
    dispose();
  }
});
