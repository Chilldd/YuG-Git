import { setLocale } from "nsh/i18n";
import { mount, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { createState, type State } from "./src/app/state";
import { Btn } from "./src/ui/controls";
import { installTheme } from "./src/design/theme";
import { pathOf, type GitError, type GitService, type ServiceResult, type WorkspaceOverview } from "./src/contracts/git";
import { failed, succeeded } from "./src/contracts/result";
import type { Commit, Summary } from "./src/contracts/history";
import type { Receipt } from "./src/contracts/commit";

setLocale("zh-CN");
installTheme();

const HEAD = "c".repeat(40);

function fail<T>(operation: string): ServiceResult<T> {
  const error: GitError = {
    kind: "invalidRequest",
    operation,
    target: "",
    reason: "测试桩未实现",
    nextStep: "",
    diagnostics: null,
    affectedPaths: [],
  };
  return failed(error);
}

function file(path: string) {
  return {
    path,
    originalPath: null,
    state: { kind: "changed" as const, index: "unchanged" as const, worktree: "modified" as const },
    kind: "regular" as const,
    eligibility: { allowed: true, blockReason: null, reasonMessage: null },
  };
}

function overview(branch: string, commit: string, paths: string[]): WorkspaceOverview {
  return {
    head: { kind: "branch", branch, commit, upstream: null },
    branches: [{ name: branch, commit, isCurrent: true, upstream: null }],
    operation: null,
    files: paths.map(file),
    isClean: paths.length === 0,
  };
}

function createProbeService() {
  let scenario = "";
  let scenarioPromise: Promise<void> | undefined;
  let relocated = false;
  let commitResolve: (() => void) | undefined;
  const repos = [
    { id: "repo-a", path: "D:/Repos/a", pinned: false },
    { id: "repo-b", path: "D:/Repos/b", pinned: false },
  ];
  const overviews = new Map<string, WorkspaceOverview>();
  const drafts = new Map<string, { message: string; selectedPaths: string[] }>();

  function ensureScenario() {
    if (scenarioPromise) return scenarioPromise;
    scenarioPromise = (async () => {
      scenario = (await Storage.getItem("__state_scenario")) ?? "commitStale";
      if (scenario === "commitStale") {
        overviews.set("repo-a", overview("main", "1".repeat(40), ["old.txt"]));
        overviews.set("repo-b", overview("dev", "2".repeat(40), ["b.txt"]));
      } else if (scenario === "discardReset") {
        overviews.set("repo-a", overview("main", HEAD, ["old.txt"]));
      } else if (scenario === "historyEpoch") {
        overviews.set("repo-a", overview("main", HEAD, []));
      }
    })();
    return scenarioPromise;
  }

  function summary(message: string): Summary {
    return {
      id: HEAD,
      parentIds: [],
      branches: ["main"],
      tags: [],
      authorName: "张三",
      authorEmail: "test@example.com",
      authorTime: 1700000000,
      message,
    };
  }

  const service: GitService = {
    capabilities: {
      demoControls: false,
      branchWrite: true,
      remoteSync: true,
      discard: true,
      commit: true,
      history: true,
      fileWatch: false,
      worktreeManage: false,
      stash: false,
      historyFilter: true,
      diffContextExpand: true,
    },
    async initialize() {
      await ensureScenario();
      return succeeded<void>(undefined);
    },
    async gitVersion() {
      await ensureScenario();
      return succeeded("git version 2.55.0");
    },
    async repositories() {
      await ensureScenario();
      return succeeded(repos.map((repo) => ({ ...repo })));
    },
    async pickFolder() {
      return succeeded<string | null>(null);
    },
    async openFolder() {
      return succeeded({ id: "repo-a", root: "D:/Repos/a" });
    },
    async activateRepository(id) {
      await ensureScenario();
      const repo = repos.find((item) => item.id === id);
      if (!repo) return fail("切换仓库");
      return succeeded({ id: repo.id, root: repo.path });
    },
    async setPinned() {
      return succeeded<void>(undefined);
    },
    async removeRepository() {
      return succeeded<void>(undefined);
    },
    async relocateRepository(id, folder) {
      await ensureScenario();
      const repo = repos.find((item) => item.id === id);
      if (!repo) return fail("重新定位仓库");
      repo.path = folder;
      if (scenario === "historyEpoch") {
        relocated = true;
      }
      return succeeded({ id: repo.id, root: repo.path });
    },
    async overview(id) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) return fail("读取工作树概览");
      return succeeded(current);
    },
    async fileDiff() {
      return succeeded({ kind: "text" as const, text: "@@ -1 +1 @@\n-old\n+worktree\n", truncated: false });
    },
    async history(repoId) {
      await ensureScenario();
      if (scenario === "historyEpoch") {
        const item = summary(relocated ? "新历史提交" : "旧历史提交");
        return succeeded({ startCommit: item.id, nextOffset: null, commits: [item], scanTruncated: false });
      }
      return succeeded({ startCommit: null, nextOffset: null, commits: [], scanTruncated: false });
    },
    async commitDetail(repoId, id) {
      await ensureScenario();
      if (scenario === "historyEpoch") {
        const item = summary(relocated ? "新历史提交" : "旧历史提交");
        const detailCommit: Commit = {
          sha: item.id.slice(0, 7),
          fullSha: item.id,
          parents: [],
          subject: item.message,
          author: item.authorName,
          time: "2023-11-15",
          date: "2023-11-15 06:13",
          refs: ["main"],
          current: true,
          lane: 0,
          files: [],
        };
        return succeeded({
          commit: item,
          parentId: null,
          files: [{ path: relocated ? "new.txt" : "old.txt", status: "M" }],
        });
      }
      return fail("读取提交详情");
    },
    async commitFileDiff() {
      await ensureScenario();
      return succeeded({
        kind: "text" as const,
        text: "@@ -1 +1 @@\n-old\n+" + (relocated ? "new-diff" : "old-diff") + "\n",
        truncated: false,
      });
    },
    async loadDraft(id) {
      return succeeded(drafts.get(id) ?? null);
    },
    async saveDraft(id, draft) {
      drafts.set(id, draft);
      return succeeded<void>(undefined);
    },
    async clearDraft(id) {
      drafts.delete(id);
      return succeeded<void>(undefined);
    },
    async previewCommit(id, draft, amend) {
      const current = overviews.get(id);
      if (!current) return fail("生成提交预览");
      return succeeded({
        token: "1",
        root: repos.find((repo) => repo.id === id)?.path ?? id,
        branch: current.head.branch ?? "main",
        head: current.head.commit,
        amend: !!amend,
        rewritePublishedWarning: false,
        message: draft.message,
        files: draft.selectedPaths.map((path) => ({ path, action: "修改" })),
      });
    },
    async commit(id, token) {
      await ensureScenario();
      if (token !== "1") return fail("提交");
      return new Promise<ServiceResult<Receipt>>((resolve) => {
        commitResolve = () => {
          const done = overview("main", "a".repeat(40), []);
          resolve(succeeded({
            commitId: "a".repeat(40),
            branch: "main",
            parentIds: [],
            verification: "matched" as const,
            differences: [],
            verificationError: null,
            overview: done,
            refreshError: null,
          }));
        };
      });
    },
    cancelPreview() {},
    async discardFile(id, path) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) return fail("撤销文件改动");
      const next: WorkspaceOverview = {
        ...current,
        operation: "rebase",
        files: current.files.filter((item) => item.path !== path),
        isClean: true,
      };
      overviews.set(id, next);
      return succeeded({ path, overview: next, refreshError: null });
    },
    async pull(id) {
      return fail("拉取更新");
    },
    async push(id) {
      return fail("推送提交");
    },
    async fetch(id) {
      return fail("获取远端状态");
    },
    async switchBranch(id) {
      return fail("切换分支");
    },
    async createBranch(id) {
      return fail("新建分支");
    },
    async mergeBranch(id) {
      return fail("合并分支");
    },
    async updateAndMergeBranch(id) {
      return fail("更新并合入");
    },
    async deleteBranch(id) {
      return fail("删除分支");
    },
    async listWorktrees() {
      return succeeded([]);
    },
    async createWorktree() {
      return fail("新建工作树");
    },
    async removeWorktree() {
      return fail("清理工作树");
    },
    async listStashes() {
      return succeeded([]);
    },
    async stashDetail() {
      return fail("读取暂存详情");
    },
    async stashFileDiff() {
      return fail("读取暂存差异");
    },
    async createStash() {
      return fail("创建暂存");
    },
    async applyStash() {
      return fail("应用暂存");
    },
    async popStash() {
      return fail("弹出暂存");
    },
    async dropStash() {
      return fail("删除暂存");
    },
    async startWatch() {
      return succeeded<void>(undefined);
    },
    setWatchMode() {},
    stopWatch() {},
    async stopWatchAndWait() {},
    async read() {
      return fail("读取工作区");
    },
    async execute() {
      return fail("执行操作");
    },
  };

  return {
    service,
    finishCommit() {
      commitResolve?.();
      commitResolve = undefined;
    },
  };
}

function patchText(state: State): string {
  const value = state.logState.patch();
  if (!value?.response.ok || value.response.value.kind !== "text") return "";
  return value.response.value.text.replace(/\s+/g, " ").trim();
}

function StateProbe() {
  const probe = createProbeService();
  const s = createState(probe.service);
  return (
    <Window id="main" title="state-probe" defaultSize={{ width: 960, height: 640 }}>
      <View style={{ flex: 1, padding: 12, gap: 6 }}>
        <Text>{"STATUS:" + s.status()}</Text>
        <Text>{"REPO:" + s.repo()}</Text>
        <Text>{"BRANCH:" + (s.overview()?.head.branch ?? "")}</Text>
        <Text>{"FILES:" + s.overviewFiles().map((item) => item.path).join(",")}</Text>
        <Text>{"DRAFT:" + s.draft()}</Text>
        <Text>{"COMMIT_MODE:" + s.commitMode()}</Text>
        <Text>{"SELECTED:" + s.selected()}</Text>
        <Text>{"REPORT:" + (s.operationReport()?.title ?? "")}</Text>
        <Text>{"HISTORY:" + (s.logState.current()?.subject ?? "")}</Text>
        <Text>{"HISTORY_FILES:" + s.logState.files().map((item) => pathOf(item)).join(",")}</Text>
        <Text>{"PATCH:" + patchText(s)}</Text>
        <Btn
          id="runCommit"
          label="runCommit"
          onPress={() => {
            s.submission.setMessage("旧提交");
            s.submission.setSelection(["old.txt"]);
            void s.submission.prepare("commit").then(() => {
              void s.confirmCommit();
            });
          }}
        />
        <Btn
          id="switchB"
          label="switchB"
          onPress={() => {
            s.activeOperation.set(undefined);
            void s.load("repo-b");
          }}
        />
        <Btn id="setNewDraft" label="setNewDraft" onPress={() => s.submission.setMessage("新仓库草稿")} />
        <Btn id="finishCommit" label="finishCommit" onPress={() => probe.finishCommit()} />
        <Btn
          id="discardWithAmend"
          label="discardWithAmend"
          onPress={() => {
            s.submission.setMessage("amend draft");
            s.selected.set("old.txt");
            s.setCommitMode("amend");
            void s.discardFile("old.txt");
          }}
        />
        <Btn id="showHistory" label="showHistory" onPress={() => s.setHistory(true)} />
        <Btn id="relocateA" label="relocateA" onPress={() => void s.relocateRepository("repo-a", "D:/Repos/moved")} />
      </View>
    </Window>
  );
}

mount(() => <StateProbe />);
