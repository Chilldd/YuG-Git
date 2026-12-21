import { mount, View } from "nsh";
import { expect, test } from "nsh/test";
import type {
  CommitDetail,
  DiffContent,
  Draft,
  FileStatus,
  GitCapabilities,
  GitError,
  GitService,
  HistoryPage,
  LinkedWorktree,
  Preview,
  RepositoryEntry,
  ServiceResult,
  StashActionResult,
  StashDetail,
  StashEntry,
  WorkspaceOverview,
} from "./src/contracts/git";
import { failed, succeeded } from "./src/contracts/result";
import { createState, type State } from "./src/app/state";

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
      blockReason: allowed ? null : "unmerged",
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
      succeeded<CommitDetail>({
        commit: {
          id: commit,
          parents: [],
          author: "tester",
          timestamp: 1700000000,
          subject: "subject",
          message: "subject",
          branches: [],
          tags: [],
        },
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
        files: draft.selectedPaths.map((path) => ({ path, originalPath: null, status: "M" })),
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
  const detailA1 = deferred<ServiceResult<CommitDetail>>();
  const detailA2 = deferred<ServiceResult<CommitDetail>>();
  const detailB = deferred<ServiceResult<CommitDetail>>();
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
        commit: {
          id: commitA,
          parents: [],
          author: "tester",
          timestamp: 1700000000,
          subject: "stale commit A",
          message: "stale commit A",
          branches: [],
          tags: [],
        },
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
        commit: {
          id: commitA,
          parents: [],
          author: "tester",
          timestamp: 1700000000,
          subject: "stale commit A2",
          message: "stale commit A2",
          branches: [],
          tags: [],
        },
        parentId: null,
        files: [],
      }),
    );
    await flushMicrotasks();
    expect(state.draft()).toBe("");

    detailB.resolve(
      succeeded({
        commit: {
          id: commitB,
          parents: [],
          author: "tester",
          timestamp: 1700000001,
          subject: "fresh commit B",
          message: "fresh commit B",
          branches: [],
          tags: [],
        },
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
