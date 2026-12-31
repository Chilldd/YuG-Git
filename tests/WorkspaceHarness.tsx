import { setLocale } from "nsh/i18n";
import { mount, Storage } from "nsh";
import type {
  GitError,
  LinkedWorktreeDto,
  RepositoryDto,
  StashEntryDto,
  StashFileChangeDto,
  WatchEventDto,
  WatchModeDto,
  WorkspaceOverviewDto,
} from "yug-git-native";
import { Shell } from "../src/app/Shell";
import { installTheme } from "../src/design/theme";
import { createNativeService, type NativeGitClient } from "../src/services/native/service";

setLocale("zh-CN");
installTheme();

function makeError(
  kind: GitError["kind"],
  operation: string,
  target: string,
  reason: string,
  nextStep: string,
): GitError {
  return { kind, operation, target, reason, nextStep, diagnostics: null, affectedPaths: [] };
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function treeFileDiff(path: string) {
  if (path === "src/features/Files.tsx") await delay(260);
  return {
    ok: true,
    content: { kind: "text" as const, text: "@@ -1 +1 @@\n-old\n+new " + path + "\n", truncated: false },
    error: null,
  };
}

function createScenarioClient(): NativeGitClient {
  let scenario = "";
  let scenarioPromise: Promise<void> | undefined;
  const commits = ["合并主题", "修改说明", "首次提交"].map((message, i) => ({
    id: String(i + 1).repeat(40),
    parentIds: i === 0 ? ["2".repeat(40), "3".repeat(40)] : i === 1 ? ["3".repeat(40)] : [],
    message, authorName: "张三", authorEmail: "test@example.com", authorTime: 1700000000,
    branches: i === 0 ? ["main"] : [], tags: i === 2 ? ["v1"] : [],
  }));
  let pendingMessage = "";
  let pageAttempts = 0;
  let gitAttempts = 0;
  let initAttempts = 0;
  let retryPullAttempts = 0;
  let diffFailAttempts = 0;
  let detailFailAttempts = 0;
  let perfRepoCalls = 0;
  let perfDiffCalls = 0;
  let perfHistoryCalls = 0;
  let perfDetailCalls = 0;
  let perfCommitDiffCalls = 0;
  let histSwitchPage0Attempts = 0;
  let histDetailFailAttempts = 0;
  const drafts = new Map<string, { message: string; selectedPaths: string[] }>();
  let refreshCount = 0;
  let conflictOverviewCalls = 0;
  let focusOverviewCalls = 0;
  let focusDiffCalls = 0;
  let watchStage = 0;
  let watchDiffCalls = 0;
  let watchRefsUpdated = false;
  let watchScheduled = false;
  let watchListenerA: ((event: WatchEventDto) => void) | undefined;
  let watchModesSeen: WatchModeDto[] = [];
  let resilienceOverviewCalls = 0;
  let resilienceStage = 0;
  let resilienceListener: ((event: WatchEventDto) => void) | undefined;
  let pickQueue: (string | null)[] = [];
  let repos: RepositoryDto[] = [];
  const overviews = new Map<string, WorkspaceOverviewDto>();
  const invalidIds = new Set<string>();
  const delays = new Map<string, number>();
  let worktrees: LinkedWorktreeDto[] = [];
  let stashes: { entry: StashEntryDto; files: (StashFileChangeDto & { patch: string })[] }[] = [];
  let stashSeq = 1;

  function ensureScenario() {
    if (scenarioPromise) return scenarioPromise;
    scenarioPromise = (async () => {
      scenario = (await Storage.getItem("__workspace_scenario")) ?? "firstLaunch";
      if (scenario === "firstLaunch") {
        pickQueue = ["D:/Repos/demo/src/nested", "D:/Repos/demo/sub/again"];
        overviews.set("repo-demo", {
          head: { kind: "unborn", branch: "main", commit: null, upstream: null },
          branches: [],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "nestedTree") {
        repos = [{ id: "wt-tree", path: "D:/Repos/nested-tree", pinned: true }];
        const file = (path: string) => ({
          path,
          originalPath: null,
          state: { kind: "changed" as const, index: "unchanged" as const, worktree: "modified" as const },
          kind: "regular" as const,
          eligibility: { allowed: true, blockReason: null, reasonMessage: null },
        });
        overviews.set("wt-tree", {
          head: { kind: "branch", branch: "main", commit: "e".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "e".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            file("package.json"),
            file("ext/yug-git-native/src/bridge.rs"),
            file("ext/yug-git-native/src/model/commit.rs"),
            file("src/app/Shell.tsx"),
            file("src/features/Files.tsx"),
          ],
          isClean: false,
        });
      } else if (scenario === "gitUnavailable" || scenario === "settingsFailed") {
        repos = [{ id: "repo-1", path: "D:/Repos/alpha", pinned: false }];
        overviews.set("repo-1", {
          head: {
            kind: "branch",
            branch: "main",
            commit: "a".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "a".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "detachedAndUpstream") {
        repos = [
          { id: "wt-detached", path: "D:/Repos/detached", pinned: true },
          { id: "wt-unknown", path: "D:/Repos/unknown-ab", pinned: true },
          { id: "wt-zero", path: "D:/Repos/zero-ab", pinned: true },
          { id: "wt-tracked", path: "D:/Repos/tracked-ab", pinned: false },
        ];
        overviews.set("wt-detached", {
          head: { kind: "detached", branch: null, commit: "a1b2c3d" + "0".repeat(33), upstream: null },
          branches: [{ name: "main", commit: "a1b2c3d" + "0".repeat(33), isCurrent: false, upstream: null }],
          operation: null,
          files: [
            {
              path: "README.md",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: {
                allowed: false,
                blockReason: "detachedHead",
                reasonMessage: "当前处于分离 HEAD 状态，暂不允许提交",
              },
            },
          ],
          isClean: false,
        });
        overviews.set("wt-unknown", {
          head: {
            kind: "branch",
            branch: "dev",
            commit: "b".repeat(40),
            upstream: { name: "origin/dev", aheadBehind: null },
          },
          branches: [
            {
              name: "dev",
              commit: "b".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/dev", aheadBehind: null },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        });
        overviews.set("wt-zero", {
          head: {
            kind: "branch",
            branch: "main",
            commit: "c".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "c".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 0 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        });
        overviews.set("wt-tracked", {
          head: {
            kind: "branch",
            branch: "release",
            commit: "d".repeat(40),
            upstream: { name: "origin/release", aheadBehind: { ahead: 2, behind: 1 } },
          },
          branches: [
            {
              name: "release",
              commit: "d".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/release", aheadBehind: { ahead: 2, behind: 1 } },
            },
          ],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "invalidAndRelocate") {
        repos = [
          { id: "wt-broken", path: "D:/Repos/missing-dir", pinned: true },
          { id: "wt-keep", path: "D:/Repos/keep-repo", pinned: false },
        ];
        invalidIds.add("wt-broken");
        pickQueue = ["D:/Repos/relocated-dir"];
        overviews.set("wt-keep", {
          head: { kind: "branch", branch: "keep-branch", commit: "e".repeat(40), upstream: null },
          branches: [{ name: "keep-branch", commit: "e".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "rapidSwitchAndRelocateRace" || scenario === "lateDraft") {
        repos = [
          { id: "wt-a", path: "D:/Repos/worktree-a", pinned: true },
          { id: "wt-b", path: "D:/Repos/worktree-b", pinned: true },
        ];
        delays.set("wt-a", 160);
        delays.set("wt-b", 15);
        pickQueue = ["D:/Repos/worktree-a-relocated"];
        overviews.set("wt-a", {
          head: { kind: "branch", branch: "stale-branch-a", commit: "1".repeat(40), upstream: null },
          branches: [{ name: "stale-branch-a", commit: "1".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            {
              path: "only-in-a.txt",
              originalPath: null,
              state: { kind: "untracked", index: null, worktree: null },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
        overviews.set("wt-b", {
          head: { kind: "branch", branch: "branch-b", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "branch-b", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            {
              path: "only-in-b.txt",
              originalPath: null,
              state: { kind: "untracked", index: null, worktree: null },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "draftSwitchIsolation") {
        repos = [
          { id: "wt-a", path: "D:/Repos/draft-a", pinned: true },
          { id: "wt-b", path: "D:/Repos/draft-b", pinned: true },
          { id: "wt-c", path: "D:/Repos/draft-c", pinned: true },
        ];
        delays.set("wt-a", 15);
        delays.set("wt-b", 220);
        delays.set("wt-c", 15);
        drafts.set("wt-b", { message: "B 的原始草稿", selectedPaths: ["b.txt"] });
        drafts.set("wt-c", { message: "C 的原始草稿", selectedPaths: [] });
        for (const [id, branch, filePath] of [
          ["wt-a", "branch-a", "a.txt"],
          ["wt-b", "branch-b", "b.txt"],
          ["wt-c", "branch-c", "c.txt"],
        ] as const) {
          overviews.set(id, {
            head: { kind: "branch", branch, commit: "1".repeat(40), upstream: null },
            branches: [{ name: branch, commit: "1".repeat(40), isCurrent: true, upstream: null }],
            operation: null,
            files: [
              {
                path: filePath,
                originalPath: null,
                state: { kind: "untracked", index: null, worktree: null },
                kind: "regular",
                eligibility: { allowed: true, blockReason: null, reasonMessage: null },
              },
            ],
            isClean: false,
          });
        }
      } else if (scenario === "remoteAndModes") {
        repos = [{ id: "wt-sync", path: "D:/Repos/sync-repo", pinned: true }];
        overviews.set("wt-sync", {
          head: {
            kind: "branch",
            branch: "main",
            commit: "1".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 2 } },
          },
          branches: [
            {
              name: "main",
              commit: "1".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 2 } },
            },
          ],
          operation: null,
          files: [
            {
              path: "src/sync.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "remoteDiverged") {
        repos = [{ id: "wt-diverged", path: "D:/Repos/diverged-repo", pinned: true }];
        overviews.set("wt-diverged", {
          head: {
            kind: "branch",
            branch: "main",
            commit: "1".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 1 } },
          },
          branches: [
            {
              name: "main",
              commit: "1".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 1, behind: 1 } },
            },
          ],
          operation: null,
          files: [
            {
              path: "src/feature.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "amendClean") {
        repos = [{ id: "wt-amend", path: "D:/Repos/amend-repo", pinned: true }];
        overviews.set("wt-amend", {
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
        });
      } else if (scenario === "discardFlow") {
        repos = [{ id: "wt-discard", path: "D:/work/discard-repo", pinned: true }];
        overviews.set("wt-discard", {
          head: { kind: "branch", branch: "main", commit: "3".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "3".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            {
              path: "src/app.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
            {
              path: "empty-new.txt",
              originalPath: null,
              state: { kind: "untracked", index: null, worktree: null },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
            {
              path: "conflict.txt",
              originalPath: null,
              state: { kind: "unmerged", index: "unmerged", worktree: "unmerged" },
              kind: "regular",
              eligibility: {
                allowed: false,
                blockReason: "unresolvedConflict",
                reasonMessage: "该文件存在未解决冲突",
              },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "branchOps") {
        repos = [{ id: "wt-branch", path: "D:/Repos/branch-ops", pinned: true }];
        overviews.set("wt-branch", {
          head: {
            kind: "branch",
            branch: "feature",
            commit: "a".repeat(40),
            upstream: { name: "origin/feature", aheadBehind: { ahead: 1, behind: 0 } },
          },
          branches: [
            {
              name: "main",
              commit: "1".repeat(40),
              isCurrent: false,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 1 } },
            },
            {
              name: "feature",
              commit: "a".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/feature", aheadBehind: { ahead: 1, behind: 0 } },
            },
            {
              name: "blocked-branch",
              commit: "2".repeat(40),
              isCurrent: false,
              upstream: null,
            },
            {
              name: "conflict-branch",
              commit: "3".repeat(40),
              isCurrent: false,
              upstream: null,
            },
            {
              name: "unmerged",
              commit: "4".repeat(40),
              isCurrent: false,
              upstream: null,
            },
          ],
          operation: null,
          files: [
            {
              path: "src/app.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "focusAutoRefresh") {
        repos = [{ id: "wt-focus", path: "D:/Repos/focus-repo", pinned: true }];
        overviews.set("wt-focus", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            {
              path: "src/app.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "fileWatch") {
        repos = [
          { id: "wt-watch-a", path: "D:/Repos/watch-a", pinned: true },
          { id: "wt-watch-b", path: "D:/Repos/watch-b", pinned: true },
        ];
        overviews.set("wt-watch-a", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            {
              path: "src/app.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
        overviews.set("wt-watch-b", {
          head: { kind: "branch", branch: "dev", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "dev", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "fileWatchResilience") {
        repos = [{ id: "wt-res", path: "D:/Repos/watch-res", pinned: true }];
        overviews.set("wt-res", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [
            {
              path: "src/app.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "busyAndBannerUX") {
        repos = [
          { id: "wt-ux-a", path: "D:/Repos/ux-a", pinned: true },
          { id: "wt-ux-b", path: "D:/Repos/ux-b", pinned: true },
        ];
        overviews.set("wt-ux-a", {
          head: {
            kind: "branch",
            branch: "main",
            commit: "1".repeat(40),
            upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 1 } },
          },
          branches: [
            {
              name: "main",
              commit: "1".repeat(40),
              isCurrent: true,
              upstream: { name: "origin/main", aheadBehind: { ahead: 0, behind: 1 } },
            },
            {
              name: "dev",
              commit: "2".repeat(40),
              isCurrent: false,
              upstream: null,
            },
          ],
          operation: null,
          files: [
            {
              path: "src/fail-diff.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
        overviews.set("wt-ux-b", {
          head: { kind: "branch", branch: "dev", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "dev", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "startupAndHistoryCache") {
        repos = [{ id: "wt-perf-a", path: "D:/Repos/perf-a", pinned: true }];
        overviews.set("wt-perf-a", {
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
              path: "src/slow.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      } else if (scenario === "historySkeletonsAndErrors") {
        repos = [
          { id: "wt-hist-a", path: "D:/Repos/hist-a", pinned: true },
          { id: "wt-hist-b", path: "D:/Repos/hist-b", pinned: true },
        ];
        delays.set("wt-hist-b", 560);
        overviews.set("wt-hist-a", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        });
        overviews.set("wt-hist-b", {
          head: { kind: "branch", branch: "dev", commit: "b".repeat(40), upstream: null },
          branches: [{ name: "dev", commit: "b".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        });
      } else if (scenario === "worktreeManage" || scenario === "worktreeSlowLoad" || scenario === "worktreeFastLoad") {
        repos = [
          { id: "wt-main", path: "D:/Repos/demo", pinned: true },
          { id: "wt-merged", path: "D:/Repos/demo-merged", pinned: false },
        ];
        overviews.set("wt-main", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [
            { name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null },
            { name: "develop", commit: "2".repeat(40), isCurrent: false, upstream: null },
          ],
          operation: null,
          files: [],
          isClean: true,
        });
        overviews.set("wt-merged", {
          head: { kind: "branch", branch: "feat/done", commit: "2".repeat(40), upstream: null },
          branches: [{ name: "feat/done", commit: "2".repeat(40), isCurrent: true, upstream: null }],
          operation: null,
          files: [],
          isClean: true,
        });
        worktrees = [
          {
            path: "D:/Repos/demo",
            isMain: true,
            isCurrent: true,
            headCommit: "1".repeat(40),
            branch: "main",
            detached: false,
            locked: false,
            lockReason: null,
            prunable: false,
            prunableReason: null,
            dirty: false,
            mergedIntoBase: null,
          },
          {
            path: "D:/Repos/demo-merged",
            isMain: false,
            isCurrent: false,
            headCommit: "2".repeat(40),
            branch: "feat/done",
            detached: false,
            locked: false,
            lockReason: null,
            prunable: false,
            prunableReason: null,
            dirty: false,
            mergedIntoBase: true,
          },
          {
            path: "D:/Repos/demo-dirty",
            isMain: false,
            isCurrent: false,
            headCommit: "3".repeat(40),
            branch: "feat/wip",
            detached: false,
            locked: false,
            lockReason: null,
            prunable: false,
            prunableReason: null,
            dirty: true,
            mergedIntoBase: false,
          },
          {
            path: "D:/Repos/demo-locked",
            isMain: false,
            isCurrent: false,
            headCommit: "4".repeat(40),
            branch: "feat/locked",
            detached: false,
            locked: true,
            lockReason: "正在构建发布包",
            prunable: false,
            prunableReason: null,
            dirty: false,
            mergedIntoBase: false,
          },
        ];
      } else if (scenario === "stashAndBlocked") {
        repos = [{ id: "wt-stash", path: "D:/Repos/stash-demo", pinned: true }];
        overviews.set("wt-stash", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [
            { name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null },
            { name: "blocked-branch", commit: "2".repeat(40), isCurrent: false, upstream: null },
          ],
          operation: null,
          files: [
            {
              path: "src/app.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
        stashes = [
          {
            entry: {
              index: 0,
              reference: "stash@{0}",
              commitId: "a".repeat(40),
              branch: "main",
              message: "既有暂存记录",
              createdAt: 1700000100,
            },
            files: [
              {
                path: "src/stashed.ts",
                originalPath: null,
                status: "M",
                source: "tracked",
                patch: "@@ -1,2 +1,2 @@\n-oldStash\n+newStash\n",
              },
              {
                path: "notes.txt",
                originalPath: null,
                status: "A",
                source: "untracked",
                patch: "@@ -0,0 +1,1 @@\n+untracked note\n",
              },
            ],
          },
        ];
      } else if (scenario === "largeLists") {
        repos = [{ id: "wt-large", path: "D:/Repos/large", pinned: true }];
        const files = Array.from({ length: 600 }, (_, index) => ({
          path: `src/dir${String(index % 20).padStart(2, "0")}/file-${String(index).padStart(3, "0")}.ts`,
          originalPath: null,
          state: { kind: "changed" as const, index: "unchanged" as const, worktree: "modified" as const },
          kind: "regular" as const,
          eligibility: { allowed: true, blockReason: null, reasonMessage: null },
        }));
        overviews.set("wt-large", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [
            { name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null },
            ...Array.from({ length: 220 }, (_, index) => ({
              name: `branch-${String(index).padStart(3, "0")}`,
              commit: "1".repeat(40),
              isCurrent: false,
              upstream: null,
            })),
          ],
          operation: null,
          files,
          isClean: false,
        });
        stashes = [
          {
            entry: {
              index: 0,
              reference: "stash@{0}",
              commitId: "a".repeat(40),
              branch: "main",
              message: "大型暂存记录",
              createdAt: 1700000100,
            },
            files: Array.from({ length: 400 }, (_, index) => ({
              path: `stash/file-${String(index).padStart(3, "0")}.ts`,
              originalPath: null,
              status: "M",
              source: "tracked" as const,
              patch: "@@ -1 +1 @@\n-stashOld\n+stashNew\n",
            })),
          },
          ...Array.from({ length: 99 }, (_, offset) => {
            const index = offset + 1;
            return {
              entry: {
                index,
                reference: `stash@{${index}}`,
                commitId: index.toString(16).padStart(40, "0"),
                branch: index % 2 === 0 ? "main" : null,
                message: `大型暂存记录 ${index}`,
                createdAt: 1700000100 - index * 60,
              },
              files: [],
            };
          }),
        ];
        drafts.set("wt-large", {
          message: "批量提交",
          selectedPaths: files.map((file) => file.path),
        });
      } else if (scenario === "conflictOverflow") {
        repos = [{ id: "wt-conflict-list", path: "D:/Repos/conflict-list", pinned: true }];
        const files: WorkspaceOverviewDto["files"] = Array.from({ length: 600 }, (_, index) => {
          const conflicted = index === 120 || index === 450;
          return {
            path: `src/file-${String(index).padStart(3, "0")}.ts`,
            originalPath: null,
            state: conflicted
              ? { kind: "unmerged" as const, index: "unmerged" as const, worktree: "unmerged" as const }
              : { kind: "changed" as const, index: "unchanged" as const, worktree: "modified" as const },
            kind: "regular" as const,
            eligibility: conflicted
              ? {
                  allowed: false,
                  blockReason: "unresolvedConflict",
                  reasonMessage: "该文件存在未解决冲突",
                }
              : { allowed: true, blockReason: null, reasonMessage: null },
          };
        });
        overviews.set("wt-conflict-list", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [{ name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null }],
          operation: "merge",
          files,
          isClean: false,
        });
      } else if (scenario === "historyAndDiffV02") {
        repos = [{ id: "wt-v02", path: "D:/Repos/v02-demo", pinned: true }];
        overviews.set("wt-v02", {
          head: { kind: "branch", branch: "main", commit: "1".repeat(40), upstream: null },
          branches: [
            { name: "main", commit: "1".repeat(40), isCurrent: true, upstream: null },
            { name: "feature-x", commit: "f".repeat(40), isCurrent: false, upstream: null },
          ],
          operation: null,
          files: [
            {
              path: "src/context.ts",
              originalPath: null,
              state: { kind: "changed", index: "unchanged", worktree: "modified" },
              kind: "regular",
              eligibility: { allowed: true, blockReason: null, reasonMessage: null },
            },
          ],
          isClean: false,
        });
      }
    })();
    return scenarioPromise;
  }

  return {
    async initialize() {
      await ensureScenario();
      initAttempts++;
      if (scenario === "settingsFailed" && initAttempts === 1) {
        return {
          ok: false,
          error: makeError(
            "settingsReadFailed",
            "初始化本机设置",
            "local-git.json",
            "设置文件 JSON 损坏",
            "修复设置文件后重试初始化",
          ),
        };
      }
      return { ok: true, error: null };
    },
    async gitVersion() {
      await ensureScenario();
      gitAttempts++;
      if (scenario === "gitUnavailable" && gitAttempts === 1) {
        return {
          ok: false,
          version: null,
          error: makeError(
            "gitUnavailable",
            "读取 Git 版本",
            "git",
            "未找到本机 Git 可执行文件",
            "安装 Git 并加入 PATH 后重新检测",
          ),
        };
      }
      return { ok: true, version: "git version 2.55.0.windows.3", error: null };
    },
    async repositories() {
      await ensureScenario();
      if (scenario === "startupAndHistoryCache") perfRepoCalls++;
      const sorted = [...repos.filter((r) => r.pinned), ...repos.filter((r) => !r.pinned)];
      return { ok: true, repositories: sorted.map((r) => ({ ...r })), error: null };
    },
    async pickFolder() {
      await ensureScenario();
      const next = pickQueue.shift() ?? null;
      return { ok: true, folder: next, error: null };
    },
    async openFolder(folder: string) {
      await ensureScenario();
      if (scenario === "rapidSwitchAndRelocateRace") await delay(250);
      const root =
        folder === "D:/Repos/demo" || folder.startsWith("D:/Repos/demo/") ? "D:/Repos/demo" : folder;
      const existing = repos.find((r) => r.path === root);
      if (existing) return { ok: true, worktree: { id: existing.id, root: existing.path }, error: null };
      const id = root === "D:/Repos/demo" ? "repo-demo" : "repo-" + (repos.length + 1);
      repos = [{ id, path: root, pinned: false }, ...repos];
      return { ok: true, worktree: { id, root }, error: null };
    },
    async activateRepository(id: string) {
      await ensureScenario();
      const entry = repos.find((r) => r.id === id);
      if (!entry) {
        return {
          ok: false,
          worktree: null,
          error: makeError("repositoryNotRegistered", "切换仓库", id, "仓库不存在", "刷新列表"),
        };
      }
      if (invalidIds.has(id)) {
        return {
          ok: false,
          worktree: null,
          error: makeError(
            "repositoryUnavailable",
            "切换仓库",
            entry.path,
            "目录不存在或不再是 Git 工作树",
            "请重新定位目录或从列表移除",
          ),
        };
      }
      return { ok: true, worktree: { id: entry.id, root: entry.path }, error: null };
    },
    async setPinned(id: string, pinned: boolean) {
      await ensureScenario();
      const entry = repos.find((r) => r.id === id);
      if (!entry) {
        return {
          ok: false,
          error: makeError("repositoryNotRegistered", "更新仓库置顶", id, "仓库不存在", "刷新列表"),
        };
      }
      entry.pinned = pinned;
      return { ok: true, error: null };
    },
    async removeRepository(id: string) {
      await ensureScenario();
      repos = repos.filter((r) => r.id !== id);
      invalidIds.delete(id);
      return { ok: true, error: null };
    },
    async relocateRepository(id: string, folder: string) {
      await ensureScenario();
      const entry = repos.find((r) => r.id === id);
      if (!entry) {
        return {
          ok: false,
          worktree: null,
          error: makeError("repositoryNotRegistered", "重新定位仓库", id, "仓库不存在", "刷新列表"),
        };
      }
      entry.path = folder;
      invalidIds.delete(id);
      delays.set(id, 10);
      overviews.set(id, {
        head: { kind: "branch", branch: "relocated-main", commit: "f".repeat(40), upstream: null },
        branches: [{ name: "relocated-main", commit: "f".repeat(40), isCurrent: true, upstream: null }],
        operation: null,
        files: [
          {
            path: "relocated.txt",
            originalPath: null,
            state: { kind: "changed", index: "unchanged", worktree: "modified" },
            kind: "regular",
            eligibility: { allowed: true, blockReason: null, reasonMessage: null },
          },
        ],
        isClean: false,
      });
      return { ok: true, worktree: { id: entry.id, root: entry.path }, error: null };
    },
    async loadDraft(id) {
      if (scenario === "lateDraft" && id === "wt-a") {
        await delay(380);
        return { ok: true, draft: { message: "A 的旧草稿", selectedPaths: ["only-in-a.txt"] } };
      }
      return { ok: true, draft: drafts.get(id) ?? null };
    },
    async saveDraft(id, message, selectedPaths) {
      await delay(25);
      if (message === "无法保存") return { ok: false, error: makeError("settingsWriteFailed", "保存草稿", id, "目录只读", "检查权限") };
      drafts.set(id, { message, selectedPaths });
      return { ok: true };
    },
    async clearDraft(id) {
      if (drafts.get(id)?.message === "清除失败") {
        return { ok: false, error: makeError("settingsWriteFailed", "清除草稿", id, "写入受限", "检查权限") };
      }
      drafts.delete(id);
      return { ok: true };
    },
    cancelPreview() {},
    async previewCommit(id, message, paths, amend) {
      pendingMessage = message;
      if (message === "慢预览") await delay(200);
      const root = repos.find((r) => r.id === id)!.path;
      const ov = overviews.get(id);
      const isAmend = !!amend;
      const rewritePublishedWarning =
        isAmend && ov?.head.upstream?.aheadBehind?.ahead === 0;
      return {
        ok: true,
        preview: {
          token: "1",
          root,
          branch: ov?.head.branch ?? "main",
          head: ov?.head.commit ?? null,
          amend: isAmend,
          rewritePublishedWarning,
          message,
          files: paths.map((path) => ({ path, action: isAmend ? "修改" : "新增" })),
        },
      };
    },
    async commit(id, token) {
      const message = pendingMessage;
      pendingMessage = "";
      if (!message || token !== "1") throw new Error("重复确认或目标错误");
      await delay(140);
      if (message === "通信中断") throw new Error("断开连接");
      const failure = { ...makeError("gitCommandFailed", "提交", id, "执行失败", "检查仓库"),
        diagnostics: "检查输出", affectedPaths: ["only-in-a.txt"] };
      if (message === "版本变化") return { ok: false, error: { ...failure, kind: "versionChanged" } };
      if (message === "锁定") return { ok: false, error: { ...failure, kind: "gitLocked" } };
      const current = overviews.get(id)!;
      const nextHead = {
        ...current.head,
        commit: "abcdef0".padEnd(40, "1"),
        upstream: current.head.upstream
          ? {
              ...current.head.upstream,
              aheadBehind: current.head.upstream.aheadBehind
                ? {
                    ahead: current.head.upstream.aheadBehind.ahead + 1,
                    behind: current.head.upstream.aheadBehind.behind,
                  }
                : null,
            }
          : null,
      };
      const overview = { ...current, head: nextHead, files: [], isClean: true };
      overviews.set(id, overview);
      return { ok: true, committed: {
        commitId: "abcdef0".padEnd(40, "1"), branch: current.head.branch ?? "main", parentIds: [],
        verification: message === "不一致" ? "mismatched" : message === "核对失败" ? "unavailable" : "matched",
        verificationError: message === "核对失败" ? failure : null,
        differences: message === "不一致" ? [{ path: "extra.txt", actual: "100644 abc" }] : [],
        overview: message === "刷新失败" ? null : overview,
        refreshError: message === "刷新失败" ? failure : null,
      } };
    },
    async pull(id) {
      await ensureScenario();
      if (scenario === "busyAndBannerUX") {
        await delay(140);
        retryPullAttempts++;
        if (retryPullAttempts === 1) {
          return {
            ok: false,
            branch: null,
            upstream: null,
            beforeHead: null,
            afterHead: null,
            updated: false,
            overview: null,
            refreshError: null,
            error: {
              ...makeError(
                "gitCommandFailed",
                "拉取更新",
                id,
                "远端连接临时超时",
                "请检查网络连接后点击重试拉取",
              ),
              diagnostics: "fatal: unable to access remote: Connection timed out",
            },
          };
        }
      }
      if (scenario === "remoteDiverged") {
        return {
          ok: false,
          branch: null,
          upstream: null,
          beforeHead: null,
          afterHead: null,
          updated: false,
          overview: null,
          refreshError: null,
          error: {
            ...makeError(
              "gitCommandFailed",
              "拉取更新",
              id,
              "本地分支与远端已分叉，无法仅快进拉取",
              "请先核对本地与远端提交差异，在终端手动合并或变基后再同步",
            ),
            diagnostics: "fatal: Not possible to fast-forward, aborting.",
          },
        };
      }
      const current = overviews.get(id)!;
      const beforeHead = current.head.commit ?? "1".repeat(40);
      const afterHead = "9".repeat(40);
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        head: {
          ...current.head,
          commit: afterHead,
          upstream: current.head.upstream
            ? {
                ...current.head.upstream,
                aheadBehind: {
                  ahead: current.head.upstream.aheadBehind?.ahead ?? 0,
                  behind: 0,
                },
              }
            : null,
        },
      };
      overviews.set(id, nextOverview);
      return {
        ok: true,
        branch: current.head.branch ?? "main",
        upstream: current.head.upstream?.name ?? "origin/main",
        beforeHead,
        afterHead,
        updated: true,
        overview: nextOverview,
        refreshError: null,
        error: null,
      };
    },
    async push(id) {
      await ensureScenario();
      if (scenario === "remoteDiverged") {
        return {
          ok: false,
          branch: null,
          remote: null,
          remoteBranch: null,
          published: false,
          overview: null,
          refreshError: null,
          error: {
            ...makeError(
              "gitCommandFailed",
              "推送提交",
              id,
              "远端已有新提交，请先拉取更新后再推送",
              "先执行拉取更新本地分支，再重新推送（不会自动强制推送）",
            ),
            diagnostics: "! [rejected] main -> main (non-fast-forward)",
          },
        };
      }
      const current = overviews.get(id)!;
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        head: {
          ...current.head,
          upstream: {
            name: current.head.upstream?.name ?? "origin/main",
            aheadBehind: {
              ahead: 0,
              behind: current.head.upstream?.aheadBehind?.behind ?? 0,
            },
          },
        },
      };
      overviews.set(id, nextOverview);
      return {
        ok: true,
        branch: current.head.branch ?? "main",
        remote: "origin",
        remoteBranch: current.head.upstream?.name ?? "origin/main",
        published: !current.head.upstream,
        overview: nextOverview,
        refreshError: null,
        error: null,
      };
    },
    async fetch(id) {
      await ensureScenario();
      return {
        ok: true,
        overview: overviews.get(id) ?? null,
        refreshError: null,
        error: null,
      };
    },
    async switchBranch(id, branch) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) {
        return {
          ok: false,
          branch: null,
          overview: null,
          refreshError: null,
          error: makeError("repositoryUnavailable", "切换分支", branch, "工作树不可用", "刷新后重试"),
        };
      }
      if (branch === "blocked-branch") {
        return {
          ok: false,
          branch: null,
          overview: null,
          refreshError: null,
          error: {
            ...makeError(
              scenario === "stashAndBlocked" ? "localChangesBlocked" : "gitCommandFailed",
              "切换分支",
              branch,
              "本地未提交改动或未跟踪文件会被切换操作覆盖，已中止切换",
              "请先提交、暂存或撤销受影响文件的改动后再切换分支",
            ),
            affectedPaths: ["src/dirty.ts", "src/extra.ts"],
            diagnostics:
              "error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/dirty.ts\n\tsrc/extra.ts\nAborting",
          },
        };
      }
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        head: {
          kind: "branch",
          branch,
          commit: current.branches.find((b) => b.name === branch)?.commit ?? "9".repeat(40),
          upstream: current.branches.find((b) => b.name === branch)?.upstream ?? null,
        },
        branches: current.branches.map((b) => ({ ...b, isCurrent: b.name === branch })),
      };
      overviews.set(id, nextOverview);
      return { ok: true, branch, overview: nextOverview, refreshError: null, error: null };
    },
    async createBranch(id, name) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) {
        return {
          ok: false,
          branch: null,
          overview: null,
          refreshError: null,
          error: makeError("repositoryUnavailable", "新建分支", name, "工作树不可用", "刷新后重试"),
        };
      }
      if (!name.trim() || /\s/.test(name) || name.includes("..")) {
        return {
          ok: false,
          branch: null,
          overview: null,
          refreshError: null,
          error: makeError(
            "invalidRequest",
            "新建分支",
            name,
            `分支名称“${name}”不符合 Git 命名规则`,
            "请更换合法的分支名称",
          ),
        };
      }
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        head: { kind: "branch", branch: name, commit: current.head.commit ?? "a".repeat(40), upstream: null },
        branches: [
          ...current.branches.map((b) => ({ ...b, isCurrent: false })),
          { name, commit: current.head.commit ?? "a".repeat(40), isCurrent: true, upstream: null },
        ],
      };
      overviews.set(id, nextOverview);
      return { ok: true, branch: name, overview: nextOverview, refreshError: null, error: null };
    },
    async mergeBranch(id, branch) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) {
        return {
          ok: false,
          targetBranch: null,
          currentBranch: null,
          conflicted: false,
          conflictedPaths: [],
          alreadyUpToDate: false,
          fastForward: false,
          updatedTarget: false,
          overview: null,
          refreshError: null,
          error: makeError("repositoryUnavailable", "合并分支", branch, "工作树不可用", "刷新后重试"),
        };
      }
      const currentBranch = current.head.branch ?? "feature";
      if (branch === "conflict-branch") {
        const nextOverview: WorkspaceOverviewDto = {
          ...current,
          operation: "merge",
          files: [
            {
              path: "src/conflict.ts",
              originalPath: null,
              state: { kind: "unmerged", index: "unmerged", worktree: "unmerged" },
              kind: "regular",
              eligibility: {
                allowed: false,
                blockReason: "unresolvedConflict",
                reasonMessage: "该文件存在未解决冲突",
              },
            },
          ],
          isClean: false,
        };
        overviews.set(id, nextOverview);
        return {
          ok: true,
          targetBranch: branch,
          currentBranch,
          conflicted: true,
          conflictedPaths: ["src/conflict.ts"],
          alreadyUpToDate: false,
          fastForward: false,
          updatedTarget: false,
          overview: nextOverview,
          refreshError: null,
          error: null,
        };
      }
      return {
        ok: true,
        targetBranch: branch,
        currentBranch,
        conflicted: false,
        conflictedPaths: [],
        alreadyUpToDate: false,
        fastForward: false,
        updatedTarget: false,
        overview: current,
        refreshError: null,
        error: null,
      };
    },
    async updateAndMergeBranch(id, branch) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) {
        return {
          ok: false,
          targetBranch: null,
          currentBranch: null,
          conflicted: false,
          conflictedPaths: [],
          alreadyUpToDate: false,
          fastForward: false,
          updatedTarget: false,
          overview: null,
          refreshError: null,
          error: makeError("repositoryUnavailable", "更新并合入分支", branch, "工作树不可用", "刷新后重试"),
        };
      }
      const currentBranch = current.head.branch ?? "feature";
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        branches: current.branches.map((b) =>
          b.name === branch && b.upstream
            ? { ...b, upstream: { ...b.upstream, aheadBehind: { ahead: 0, behind: 0 } } }
            : b,
        ),
      };
      overviews.set(id, nextOverview);
      return {
        ok: true,
        targetBranch: branch,
        currentBranch,
        conflicted: false,
        conflictedPaths: [],
        alreadyUpToDate: false,
        fastForward: false,
        updatedTarget: true,
        overview: nextOverview,
        refreshError: null,
        error: null,
      };
    },
    async abortMerge(id) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current || current.operation !== "merge") {
        return {
          ok: false,
          overview: null,
          refreshError: null,
          error: makeError("invalidRequest", "中止合并", id, "当前工作树没有正在进行的合并操作", "刷新工作树状态后确认"),
        };
      }
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        operation: null,
        files: [],
        isClean: true,
      };
      overviews.set(id, nextOverview);
      return {
        ok: true,
        overview: nextOverview,
        refreshError: null,
        error: null,
      };
    },
    async deleteBranch(id, branch, force) {
      await ensureScenario();
      const current = overviews.get(id);
      if (!current) {
        return {
          ok: false,
          branch: null,
          forced: false,
          overview: null,
          refreshError: null,
          error: makeError("repositoryUnavailable", "删除分支", branch, "工作树不可用", "刷新后重试"),
        };
      }
      if (branch === "unmerged" && !force) {
        return {
          ok: false,
          branch: null,
          forced: false,
          overview: null,
          refreshError: null,
          error: {
            ...makeError(
              "branchNotMerged",
              "删除分支",
              branch,
              `分支 ${branch} 包含尚未合并的提交，已阻止普通删除`,
              "如确认放弃这些提交，可在二次确认后执行强制删除",
            ),
            diagnostics: `error: the branch '${branch}' is not fully merged`,
          },
        };
      }
      const nextOverview: WorkspaceOverviewDto = {
        ...current,
        branches: current.branches.filter((b) => b.name !== branch),
      };
      overviews.set(id, nextOverview);
      return { ok: true, branch, forced: force, overview: nextOverview, refreshError: null, error: null };
    },
    async history(repoId, start, offset, limit, scope, branch, query) {
      if (scenario === "largeLists") {
        const prefix = scope === "allBranches" ? "all" : "cur";
        const padChar = scope === "allBranches" ? "b" : "a";
        const total = 160;
        const pageSize = Math.max(1, limit || 50);
        const allItems = Array.from({ length: total }, (_, index) => {
          const id = (index + 1).toString(16).padStart(40, padChar);
          const parentId = index + 1 < total ? (index + 2).toString(16).padStart(40, padChar) : null;
          return {
            id,
            parentIds: parentId ? [parentId] : [],
            message: `${prefix}-commit-${String(index).padStart(3, "0")} 批量历史提交`,
            authorName: "张三",
            authorEmail: "a@example.com",
            authorTime: 1700000100 - index * 3600,
            branches: index === 0 ? ["main"] : [],
            tags: [],
          };
        });
        const pageCommits = allItems.slice(offset, offset + pageSize);
        return {
          ok: true,
          page: {
            startCommit: allItems[0]?.id ?? null,
            nextOffset: offset + pageSize < total ? offset + pageSize : null,
            commits: pageCommits,
            scanTruncated: false,
          },
          error: null,
        };
      }
      if (scenario === "firstLaunch") {
        return { ok: true, page: { commits: [], scanTruncated: false }, error: null };
      }
      if (scenario === "historyAndDiffV02") {
        const featureCommit = {
          id: "f".repeat(40),
          parentIds: ["3".repeat(40)],
          message: "功能分支专属提交",
          authorName: "王五",
          authorEmail: "w@example.com",
          authorTime: 1700000500,
          branches: ["feature-x"],
          tags: [],
        };
        let list =
          scope === "allBranches"
            ? [featureCommit, ...commits]
            : scope === "branch" && branch === "feature-x"
              ? [featureCommit]
              : commits;
        let scanTruncated = false;
        if (query?.trim()) {
          const needle = query.trim().toLowerCase();
          list = list.filter((c) =>
            [c.message, c.authorName, c.id].some((v) => v.toLowerCase().includes(needle)),
          );
          if (needle === "truncated") scanTruncated = true;
        }
        return {
          ok: true,
          page: {
            startCommit: list[0]?.id ?? null,
            nextOffset: null,
            commits: list,
            scanTruncated,
          },
          error: null,
        };
      }
      if (scenario === "startupAndHistoryCache") {
        perfHistoryCalls++;
        return {
          ok: true,
          page: {
            startCommit: commits[0].id,
            nextOffset: offset ? null : 2,
            commits: offset ? commits.slice(2) : commits.slice(0, 2),
            scanTruncated: false,
          },
          error: null,
        };
      }
      if (scenario === "historySkeletonsAndErrors") {
        if (repoId === "wt-hist-a") {
          await delay(query?.trim() ? 900 : 300);
          return {
            ok: true,
            page: { startCommit: commits[0].id, nextOffset: null, commits, scanTruncated: false },
            error: null,
          };
        }
        if (repoId === "wt-hist-b") {
          histSwitchPage0Attempts++;
          if (histSwitchPage0Attempts === 1) {
            return {
              ok: false,
              error: makeError("gitCommandFailed", "历史", repoId, "仓库 B 历史读取失败", "重试加载历史"),
            };
          }
          const repoBCommits = [
            {
              id: "b".repeat(40),
              parentIds: [],
              message: "仓库B提交",
              authorName: "李四",
              authorEmail: "b@example.com",
              authorTime: 1700000200,
              branches: ["dev"],
              tags: [],
            },
          ];
          return {
            ok: true,
            page: {
              startCommit: repoBCommits[0].id,
              nextOffset: null,
              commits: repoBCommits,
              scanTruncated: false,
            },
            error: null,
          };
        }
      }
      if (scenario === "fileWatch") {
        const watchCommits = commits.map((c, idx) =>
          idx === 1 && watchRefsUpdated ? { ...c, branches: ["feature-live"] } : c,
        );
        return {
          ok: true,
          page: { startCommit: watchCommits[0].id, nextOffset: null, commits: watchCommits, scanTruncated: false },
          error: null,
        };
      }
      if (scenario === "focusAutoRefresh") {
        const focusCommits = focusOverviewCalls >= 3
          ? [
              {
                id: "9".repeat(40),
                parentIds: [commits[0].id],
                message: "外部终端新提交",
                authorName: "张三",
                authorEmail: "test@example.com",
                authorTime: 1700000100,
                branches: ["main"],
                tags: [],
              },
              ...commits,
            ]
          : commits;
        return {
          ok: true,
          page: { startCommit: focusCommits[0].id, nextOffset: null, commits: focusCommits, scanTruncated: false },
          error: null,
        };
      }
      if (query?.trim()) {
        const needle = query.trim().toLowerCase();
        const matched = commits.filter((c) =>
          [c.message, c.authorName, c.authorEmail, c.id, ...c.branches, ...c.tags].some((v) =>
            v.toLowerCase().includes(needle),
          ),
        );
        return {
          ok: true,
          page: {
            startCommit: matched[0]?.id ?? null,
            nextOffset: null,
            commits: matched,
            scanTruncated: false,
          },
          error: null,
        };
      }
      if (offset && (!pageAttempts++ || start !== commits[0].id || offset !== 2)) {
        return {
          ok: false,
          error: {
            ...makeError("gitCommandFailed", "历史", "", "分页读取失败", "请检查仓库索引后重试加载历史"),
            diagnostics: "fatal: bad object HEAD~2",
          },
        };
      }
      return {
        ok: true,
        page: {
          startCommit: commits[0].id,
          nextOffset: offset ? null : 2,
          commits: offset ? commits.slice(2) : commits.slice(0, 2),
          scanTruncated: false,
        },
        error: null,
      };
    },
    async commitDetail(repoId, id, parent) {
      if (scenario === "largeLists") {
        const commit = {
          id,
          parentIds: [],
          message: "批量历史提交详情",
          authorName: "张三",
          authorEmail: "a@example.com",
          authorTime: 1700000100,
          branches: [],
          tags: [],
        };
        const isManyFilesCommit =
          id === (2).toString(16).padStart(40, "a") || id === (3).toString(16).padStart(40, "a");
        const files = isManyFilesCommit
          ? [
              { path: "AGENTS.md", status: "M" },
              ...Array.from({ length: 35 }, (_, i) => ({
                path: `src/mod${String(Math.floor(i / 5)).padStart(2, "0")}/item-${String(i).padStart(2, "0")}.ts`,
                status: "M",
              })),
            ]
          : [{ path: "src/dir00/file-000.ts", status: "M" }];
        return {
          ok: true,
          detail: { commit, parentId: null, files },
          error: null,
        };
      }
      if (scenario === "historyAndDiffV02" && id === commits[0].id) {
        const chosenParent = parent ?? commits[0].parentIds[0];
        const files =
          chosenParent === commits[0].parentIds[1]
            ? [{ path: "from-parent-2.ts", status: "M" }]
            : [{ path: "from-parent-1.ts", status: "M" }];
        return { ok: true, detail: { commit: commits[0], parentId: chosenParent, files }, error: null };
      }
      if (scenario === "startupAndHistoryCache") perfDetailCalls++;
      if (scenario === "historySkeletonsAndErrors") {
        if (repoId === "wt-hist-a" && id === commits[1].id) {
          await delay(240);
        }
        if (repoId === "wt-hist-a" && id === commits[2].id && histDetailFailAttempts++ === 0) {
          return {
            ok: false,
            detail: null,
            error: makeError("gitCommandFailed", "读取提交详情", id, "首次提交详情损坏", "请点击重试读取"),
          };
        }
        if (repoId === "wt-hist-b") {
          const commit = {
            id: "b".repeat(40),
            parentIds: [],
            message: "仓库B提交",
            authorName: "李四",
            authorEmail: "b@example.com",
            authorTime: 1700000200,
            branches: ["dev"],
            tags: [],
          };
          return {
            ok: true,
            detail: { commit, parentId: null, files: [{ path: "repo-b.txt", status: "A" }] },
            error: null,
          };
        }
      }
      if (scenario === "busyAndBannerUX" && detailFailAttempts++ === 0) {
        return {
          ok: false,
          detail: null,
          error: {
            ...makeError("gitCommandFailed", "读取提交详情", id, "提交对象读取失败", "请核对对象库完整性后重试读取详情"),
            diagnostics: "fatal: loose object corrupted",
          },
        };
      }
      const commit =
        commits.find((c) => c.id === id) ??
        {
          id,
          parentIds: [commits[0].id],
          message: "外部终端新提交",
          authorName: "张三",
          authorEmail: "test@example.com",
          authorTime: 1700000100,
          branches: ["main"],
          tags: [],
        };
      if (id === commits[1].id) await delay(200);
      if (scenario === "nestedTree") {
        const files = ["package.json", "src/features/Files.tsx"].map((path) => ({ path, status: "M" }));
        return { ok: true, detail: { commit, parentId: commit.parentIds[0], files }, error: null };
      }
      return { ok: true, detail: { commit, parentId: commit.parentIds[0],
        files: [{ path: commit.message + ".txt", status: "A" }] }, error: null };
    },
    async commitFileDiff(_id, id, parent, path, fullContext) {
      if (scenario === "historyAndDiffV02") {
        return {
          ok: true,
          content: {
            kind: "text",
            text: fullContext
              ? `@@ -1,4 +1,4 @@\n ctx-top\n-old-${path}\n+new-${path}-${parent?.slice(0, 7) ?? "root"}\n ctx-bottom\n`
              : `@@ -2,1 +2,1 @@\n-old-${path}\n+new-${path}-${parent?.slice(0, 7) ?? "root"}\n`,
            truncated: !!fullContext,
          },
          error: null,
        };
      }
      if (scenario === "startupAndHistoryCache") {
        perfCommitDiffCalls++;
        const text = `h=${perfHistoryCalls} d=${perfDetailCalls} cd=${perfCommitDiffCalls} → ${path}`;
        return { ok: true, content: { kind: "binary", text, truncated: false }, error: null };
      }
      if (scenario === "nestedTree") return treeFileDiff(path);
      if (id === commits[0].id) await delay(300);
      const text = (parent?.slice(0, 7) ?? "空目录") + " → " + path;
      return { ok: true, content: { kind: "binary", text, truncated: false }, error: null };
    },
    async discardFile(id, path) {
      await ensureScenario();
      const snapshot = overviews.get(id);
      if (!snapshot) {
        return {
          ok: false,
          path: null,
          overview: null,
          refreshError: null,
          error: makeError("repositoryUnavailable", "撤销文件改动", id, "工作树不可用", "刷新后重试"),
        };
      }
      if (snapshot.operation) {
        return {
          ok: false,
          path: null,
          overview: null,
          refreshError: null,
          error: makeError("invalidRequest", "撤销文件改动", path, "仓库正在进行 Git 操作，暂不允许单文件撤销", "先完成或中止当前操作"),
        };
      }
      const nextFiles = snapshot.files.filter((f) => f.path !== path);
      if (nextFiles.length === snapshot.files.length) {
        return {
          ok: false,
          path: null,
          overview: null,
          refreshError: null,
          error: makeError("invalidRequest", "撤销文件改动", path, "当前工作树状态中没有该文件", "刷新文件列表后重试"),
        };
      }
      const nextOverview = { ...snapshot, files: nextFiles, isClean: nextFiles.length === 0 };
      overviews.set(id, nextOverview);
      return {
        ok: true,
        path,
        overview: nextOverview,
        refreshError: null,
        error: null,
      };
    },
    async fileDiff(_id, path, comparison, fullContext) {
      if (scenario === "historyAndDiffV02" && path === "src/context.ts") {
        return {
          ok: true,
          content: {
            kind: "text",
            text: fullContext
              ? "@@ -1,5 +1,5 @@\n line1-full-context\n line2\n-oldLine\n+newLine\n line5\n"
              : "@@ -3,2 +3,2 @@\n-oldLine\n+newLine\n",
            truncated: !!fullContext,
          },
          error: null,
        };
      }
      if (scenario === "startupAndHistoryCache" && path === "src/slow.ts") {
        perfDiffCalls++;
        await delay(220);
        return {
          ok: true,
          content: {
            kind: "text",
            text: `@@ -1 +1 @@\n-old\n+slow-ok repos=${perfRepoCalls} diffs=${perfDiffCalls}\n`,
            truncated: false,
          },
          error: null,
        };
      }
      if (scenario === "busyAndBannerUX" && path === "src/fail-diff.ts") {
        diffFailAttempts++;
        if (diffFailAttempts === 1) {
          return {
            ok: false,
            content: null,
            error: {
              ...makeError("gitCommandFailed", "读取文件差异", path, "差异读取失败", "请确认文件未被占用后重新读取差异"),
              diagnostics: "error: unable to read sha1 file of src/fail-diff.ts",
            },
          };
        }
        return {
          ok: true,
          content: { kind: "text", text: "@@ -1 +1 @@\n-old\n+recovered-diff\n", truncated: false },
          error: null,
        };
      }
      if (scenario === "nestedTree") return treeFileDiff(path);
      if (scenario === "fileWatch" && path === "src/app.ts") {
        watchDiffCalls++;
        const body = watchDiffCalls >= 2 ? "+watch-v2" : "+watch-v1";
        return {
          ok: true,
          content: {
            kind: "text",
            text: `@@ -1 +1 @@\n-before\n${body} (calls=${watchDiffCalls})\n`,
            truncated: false,
          },
          error: null,
        };
      }
      if (scenario === "fileWatch" && path === "src/live.ts") {
        return {
          ok: true,
          content: { kind: "text", text: "@@ -0,0 +1 @@\n+export const live = true;\n", truncated: false },
          error: null,
        };
      }
      if (scenario === "focusAutoRefresh" && path === "src/app.ts") {
        focusDiffCalls++;
        if (focusDiffCalls >= 2) {
          await delay(140);
          return {
            ok: true,
            content: { kind: "text", text: "@@ -1 +1 @@\n-before\n+after-v2\n", truncated: false },
            error: null,
          };
        }
        return {
          ok: true,
          content: { kind: "text", text: "@@ -1 +1 @@\n-before\n+after-v1\n", truncated: false },
          error: null,
        };
      }
      if (scenario === "focusAutoRefresh" && path === "src/extra.ts") {
        return {
          ok: true,
          content: { kind: "text", text: "@@ -0,0 +1 @@\n+export const extra = 1;\n", truncated: false },
          error: null,
        };
      }
      if (path === "src/app.ts") {
        return { ok: true, content: { kind: "text", text: "@@ -1 +1 @@\n-before\n+after\n", truncated: false }, error: null };
      }
      if (path === "src/conflict.ts") {
        return {
          ok: true,
          content: {
            kind: "text",
            text: "@@ -1 +1,5 @@\n-base\n+<<<<<<< HEAD\n+feature\n+=======\n+incoming\n+>>>>>>> conflict-branch\n",
            truncated: false,
          },
          error: null,
        };
      }
      if (path === "empty-new.txt") {
        return { ok: true, content: { kind: "text", text: "", truncated: false }, error: null };
      }
      if (path === "two-layer.txt" && comparison === "headToWorktree") await delay(80);
      if (path === "src/new name.ts") {
        return { ok: true, content: { kind: "text", text: "@@ -1 +1 @@\n-old\n+new\n", truncated: true }, error: null };
      }
      if (comparison === "headToIndex") await delay(180);
      const text = comparison === "headToIndex" ? "暂存版本" :
        comparison === "indexToWorktree" ? "工作区版本" : path;
      return { ok: true, content: { kind: "binary", text, truncated: false }, error: null };
    },
    async overview(id: string) {
      await ensureScenario();
      const waitMs = delays.get(id) ?? 0;
      const snapshot = overviews.get(id);
      if (waitMs > 0) await delay(waitMs);
      if (scenario === "fileWatchResilience" && id === "wt-res") {
        resilienceOverviewCalls++;
        const base = snapshot!;
        // 第 2 次概览模拟短暂 Git 锁占用，第 3 次起恢复并带回锁后新文件。
        if (resilienceStage === 1 && resilienceOverviewCalls === 2) {
          return {
            ok: false,
            overview: null,
            error: makeError("gitLocked", "刷新工作树概览", id, "Git 锁文件存在", "稍后重试"),
          };
        }
        const extraFiles = [];
        if (resilienceStage >= 1) {
          extraFiles.push({
            path: "src/after-lock.ts",
            originalPath: null,
            state: { kind: "untracked" as const, index: null, worktree: null },
            kind: "regular" as const,
            eligibility: { allowed: true, blockReason: null, reasonMessage: null },
          });
        }
        if (resilienceStage >= 2) {
          extraFiles.push({
            path: "src/from-bg.ts",
            originalPath: null,
            state: { kind: "untracked" as const, index: null, worktree: null },
            kind: "regular" as const,
            eligibility: { allowed: true, blockReason: null, reasonMessage: null },
          });
        }
        return {
          ok: true,
          overview: { ...base, files: [...base.files, ...extraFiles] },
          error: null,
        };
      }
      if (scenario === "fileWatch" && id === "wt-watch-a") {
        const base = snapshot!;
        if (watchStage >= 3) {
          return {
            ok: true,
            overview: {
              ...base,
              branches: watchRefsUpdated
                ? [
                    ...base.branches,
                    { name: "feature-live", commit: "2".repeat(40), isCurrent: false, upstream: null },
                  ]
                : base.branches,
              files: [
                ...base.files,
                {
                  path: "src/live.ts",
                  originalPath: null,
                  state: { kind: "untracked", index: null, worktree: null },
                  kind: "regular",
                  eligibility: { allowed: true, blockReason: null, reasonMessage: null },
                },
              ],
            },
            error: null,
          };
        }
        return { ok: true, overview: base, error: null };
      }
      if (scenario === "focusAutoRefresh" && id === "wt-focus") {
        focusOverviewCalls++;
        if (focusOverviewCalls === 1 || focusOverviewCalls === 2) {
          return { ok: true, overview: snapshot!, error: null };
        }
        if (focusOverviewCalls === 3) {
          const next: WorkspaceOverviewDto = {
            head: { kind: "branch", branch: "main", commit: "9".repeat(40), upstream: null },
            branches: [{ name: "main", commit: "9".repeat(40), isCurrent: true, upstream: null }],
            operation: null,
            files: [
              ...snapshot!.files,
              {
                path: "src/extra.ts",
                originalPath: null,
                state: { kind: "untracked", index: null, worktree: null },
                kind: "regular",
                eligibility: { allowed: true, blockReason: null, reasonMessage: null },
              },
            ],
            isClean: false,
          };
          overviews.set(id, next);
          return { ok: true, overview: next, error: null };
        }
        return {
          ok: false,
          overview: null,
          error: makeError("gitLocked", "刷新工作树概览", id, "Git 锁文件存在", "稍后重试"),
        };
      }
      if (scenario === "firstLaunch" && id === "repo-demo") {
        refreshCount++;
        if (refreshCount >= 2) {
          return {
            ok: true,
            overview: {
              head: { kind: "branch", branch: "main", commit: "9".repeat(40), upstream: null },
              branches: [{ name: "main", commit: "9".repeat(40), isCurrent: true, upstream: null }],
              operation: null,
              files: [
                {
                  path: "src/new name.ts",
                  originalPath: "src/old name.ts",
                  state: { kind: "changed", index: "renamed", worktree: "unchanged" },
                  kind: "regular",
                  eligibility: { allowed: true, blockReason: null, reasonMessage: null },
                },
                {
                  path: "two-layer.txt",
                  originalPath: null,
                  state: { kind: "changed", index: "modified", worktree: "modified" },
                  kind: "regular",
                  eligibility: {
                    allowed: false,
                    blockReason: "twoLayerChanges",
                    reasonMessage: "暂存区和工作区都有变化，请先在外部整理暂存内容",
                  },
                },
              ],
              isClean: false,
            },
            error: null,
          };
        }
      }
      if (scenario === "conflictOverflow" && id === "wt-conflict-list" && snapshot) {
        conflictOverviewCalls++;
        if (conflictOverviewCalls === 1) {
          const next: WorkspaceOverviewDto = {
            ...snapshot,
            files: [
              ...snapshot.files,
              {
                path: "src/file-600.ts",
                originalPath: null,
                state: { kind: "changed", index: "unchanged", worktree: "modified" },
                kind: "regular",
                eligibility: { allowed: true, blockReason: null, reasonMessage: null },
              },
            ],
          };
          overviews.set(id, next);
          return { ok: true, overview: next, error: null };
        }
        return { ok: true, overview: snapshot, error: null };
      }
      if (!snapshot) {
        return {
          ok: false,
          overview: null,
          error: makeError("repositoryUnavailable", "刷新工作树概览", id, "目录不可用", "重新定位目录"),
        };
      }
      return { ok: true, overview: snapshot, error: null };
    },
    async startWatch(id, mode, listener) {
      await ensureScenario();
      watchModesSeen.push(mode);
      if (scenario === "focusAutoRefresh") {
        // 该场景模拟无实时监听时的纯窗口获焦兜底刷新（外部编辑不会发射 watch 事件）。
        return {
          ok: false,
          error: makeError(
            "repositoryUnavailable",
            "启动文件系统监听",
            id,
            "模拟环境未启用实时监听",
            "将继续使用窗口获焦自动刷新与手动刷新",
          ),
        };
      }
      if (scenario === "fileWatchResilience" && id === "wt-res" && !watchScheduled) {
        watchScheduled = true;
        resilienceListener = listener;
        // t=150ms：前台事件触发概览撞上 gitLocked，应自动 650ms 后重试一次成功
        setTimeout(() => {
          resilienceStage = 1;
          resilienceListener?.({
            worktreeId: "wt-res",
            worktreeChanged: true,
            gitStateChanged: false,
            gitRefsChanged: false,
            rescan: false,
            pathsOverflow: false,
            hasDirEvent: false,
            touchedPaths: ["src/after-lock.ts"],
            degradedReason: null,
          });
        }, 150);
        // t=1200ms（测试切到 background 后的 2.5s 延迟窗口内）：后台事件不得触发 overview
        setTimeout(() => {
          resilienceStage = 2;
          resilienceListener?.({
            worktreeId: "wt-res",
            worktreeChanged: true,
            gitStateChanged: false,
            gitRefsChanged: false,
            rescan: false,
            pathsOverflow: false,
            hasDirEvent: false,
            touchedPaths: ["src/from-bg.ts"],
            degradedReason: null,
          });
        }, 1200);
      }
      if (scenario === "fileWatch" && id === "wt-watch-a" && !watchScheduled) {
        watchScheduled = true;
        watchListenerA = listener;
        // 1. t=100ms：修改非当前文件，验证保守跳过 Diff 重读
        setTimeout(() => {
          watchStage = 1;
          watchListenerA?.({
            worktreeId: "wt-watch-a",
            worktreeChanged: true,
            gitStateChanged: false,
            gitRefsChanged: false,
            rescan: false,
            pathsOverflow: false,
            hasDirEvent: false,
            touchedPaths: ["src/other.ts"],
            degradedReason: null,
          });
        }, 100);
        // 2. t=300ms：修改当前选中文件 src/app.ts，验证实时更新 Diff
        setTimeout(() => {
          watchStage = 2;
          watchListenerA?.({
            worktreeId: "wt-watch-a",
            worktreeChanged: true,
            gitStateChanged: false,
            gitRefsChanged: false,
            rescan: false,
            pathsOverflow: false,
            hasDirEvent: false,
            touchedPaths: ["src/app.ts"],
            degradedReason: null,
          });
        }, 300);
        // 3. t=700ms：弹层打开期间新增文件 src/live.ts，验证挂起并在关闭弹层后自动补刷
        setTimeout(() => {
          watchStage = 3;
          watchListenerA?.({
            worktreeId: "wt-watch-a",
            worktreeChanged: true,
            gitStateChanged: false,
            gitRefsChanged: false,
            rescan: false,
            pathsOverflow: false,
            hasDirEvent: false,
            touchedPaths: ["src/live.ts"],
            degradedReason: null,
          });
        }, 700);
        // 4. t=1200ms：历史视图收到 gitRefsChanged（HEAD 未变），温和刷新分支标签并保留搜索词
        setTimeout(() => {
          watchRefsUpdated = true;
          watchListenerA?.({
            worktreeId: "wt-watch-a",
            worktreeChanged: false,
            gitStateChanged: true,
            gitRefsChanged: true,
            rescan: false,
            pathsOverflow: false,
            hasDirEvent: false,
            touchedPaths: [],
            degradedReason: null,
          });
        }, 1200);
        // 5. t=1600ms：切到仓库 B 后旧仓库 A 延迟回调到达，必须被闭包 epoch/token 拦截
        setTimeout(() => {
          watchListenerA?.({
            worktreeId: "wt-watch-a",
            worktreeChanged: true,
            gitStateChanged: false,
            gitRefsChanged: false,
            rescan: true,
            pathsOverflow: true,
            hasDirEvent: false,
            touchedPaths: [],
            degradedReason: null,
          });
        }, 1600);
      }
      return { ok: true, error: null };
    },
    async listWorktrees() {
      await ensureScenario();
      if (scenario === "worktreeSlowLoad") await delay(260);
      else if (scenario === "worktreeFastLoad") await delay(60);
      return { ok: true, worktrees: worktrees.map((w) => ({ ...w })), error: null };
    },
    async createWorktree(_id, branchName, _baseRef, targetPath) {
      await ensureScenario();
      const created: LinkedWorktreeDto = {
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
      };
      worktrees.push(created);
      const repoId = "wt-new-" + branchName.replace(/[^a-zA-Z0-9_-]/g, "-");
      repos.push({ id: repoId, path: targetPath, pinned: false });
      overviews.set(repoId, {
        head: { kind: "branch", branch: branchName, commit: "1".repeat(40), upstream: null },
        branches: [{ name: branchName, commit: "1".repeat(40), isCurrent: true, upstream: null }],
        operation: null,
        files: [],
        isClean: true,
      });
      return { ok: true, worktree: created, error: null };
    },
    async removeWorktree(_id, path, force, deleteBranch) {
      await ensureScenario();
      const idx = worktrees.findIndex((w) => w.path === path);
      if (idx < 0) {
        return {
          ok: false,
          path: null,
          removedBranch: null,
          branchDeleteSkippedReason: null,
          pruned: false,
          removedRepositoryIds: [],
          error: makeError("invalidRequest", "清理关联工作树", path, "工作树不存在", "刷新列表"),
        };
      }
      const target = worktrees[idx]!;
      if (target.locked) {
        return {
          ok: false,
          path: null,
          removedBranch: null,
          branchDeleteSkippedReason: null,
          pruned: false,
          removedRepositoryIds: [],
          error: makeError("worktreeLocked", "清理关联工作树", path, target.lockReason ?? "工作树已锁定", "请先解锁"),
        };
      }
      if (target.dirty && !force) {
        return {
          ok: false,
          path: null,
          removedBranch: null,
          branchDeleteSkippedReason: null,
          pruned: false,
          removedRepositoryIds: [],
          error: makeError("worktreeDirty", "清理关联工作树", path, "存在未提交改动或未跟踪文件", "确认后强制清理"),
        };
      }
      worktrees.splice(idx, 1);
      const removedIds: string[] = [];
      const rIdx = repos.findIndex((r) => r.path === path);
      if (rIdx >= 0) {
        removedIds.push(repos[rIdx]!.id);
        repos.splice(rIdx, 1);
      }
      return {
        ok: true,
        path,
        removedBranch: deleteBranch ? (target.branch ?? null) : null,
        branchDeleteSkippedReason: null,
        pruned: target.prunable,
        removedRepositoryIds: removedIds,
        error: null,
      };
    },
    async listStashes() {
      await ensureScenario();
      return { ok: true, stashes: stashes.map((s) => ({ ...s.entry })), error: null };
    },
    async stashDetail(_id, commitId) {
      await ensureScenario();
      const found = stashes.find((s) => s.entry.commitId === commitId);
      if (!found) {
        return {
          ok: false,
          detail: null,
          error: makeError("invalidRequest", "读取暂存详情", commitId, "暂存记录不存在", "刷新列表"),
        };
      }
      return {
        ok: true,
        detail: {
          entry: { ...found.entry },
          files: found.files.map(({ path, originalPath, status, source }) => ({
            path,
            originalPath,
            status,
            source,
          })),
        },
        error: null,
      };
    },
    async stashFileDiff(_id, commitId, path) {
      await ensureScenario();
      if (scenario === "stashAndBlocked" && path === "notes.txt") await delay(260);
      const file = stashes.find((s) => s.entry.commitId === commitId)?.files.find((f) => f.path === path);
      if (!file) {
        return {
          ok: false,
          content: null,
          error: makeError("invalidRequest", "读取暂存差异", path, "文件不存在", "刷新详情"),
        };
      }
      return { ok: true, content: { kind: "text", text: file.patch, truncated: false }, error: null };
    },
    async createStash(id, message) {
      await ensureScenario();
      const current = overviews.get(id);
      const commitId = String(stashSeq++).padStart(40, "e");
      stashes.unshift({
        entry: {
          index: 0,
          reference: "stash@{0}",
          commitId,
          branch: current?.head.branch ?? "main",
          message: message?.trim() || "WIP on main",
          createdAt: 1700000900,
        },
        files: [
          {
            path: "src/app.ts",
            originalPath: null,
            status: "M",
            source: "tracked",
            patch: "@@ -1,1 +1,1 @@\n-beforeStash\n+afterStash\n",
          },
        ],
      });
      stashes.forEach((item, idx) => {
        item.entry = { ...item.entry, index: idx, reference: `stash@{${idx}}` };
      });
      const nextOverview = current ? { ...current, files: [], isClean: true } : null;
      if (nextOverview) overviews.set(id, nextOverview);
      return {
        ok: true,
        reference: "stash@{0}",
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: nextOverview,
        refreshError: null,
        error: null,
      };
    },
    async applyStash(id, reference, commitId) {
      await ensureScenario();
      const found = stashes.find((s) => s.entry.reference === reference && s.entry.commitId === commitId);
      if (!found) {
        return {
          ok: false,
          reference: null,
          conflicted: false,
          conflictedPaths: [],
          partialWarning: null,
          overview: null,
          refreshError: null,
          error: makeError("versionChanged", "应用暂存", reference, "暂存列表已变化", "刷新暂存箱"),
        };
      }
      return {
        ok: true,
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: "未跟踪文件 notes.txt 已存在，已跳过覆盖",
        overview: overviews.get(id) ?? null,
        refreshError: null,
        error: null,
      };
    },
    async popStash(id, reference, commitId) {
      await ensureScenario();
      const idx = stashes.findIndex((s) => s.entry.reference === reference && s.entry.commitId === commitId);
      if (idx < 0) {
        return {
          ok: false,
          reference: null,
          conflicted: false,
          conflictedPaths: [],
          partialWarning: null,
          overview: null,
          refreshError: null,
          error: makeError("versionChanged", "弹出暂存", reference, "暂存列表已变化", "刷新暂存箱"),
        };
      }
      stashes.splice(idx, 1);
      stashes.forEach((item, i) => {
        item.entry = { ...item.entry, index: i, reference: `stash@{${i}}` };
      });
      return {
        ok: true,
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: overviews.get(id) ?? null,
        refreshError: null,
        error: null,
      };
    },
    async dropStash(id, reference, commitId) {
      await ensureScenario();
      const idx = stashes.findIndex((s) => s.entry.reference === reference && s.entry.commitId === commitId);
      if (idx < 0) {
        return {
          ok: false,
          reference: null,
          conflicted: false,
          conflictedPaths: [],
          partialWarning: null,
          overview: null,
          refreshError: null,
          error: makeError("versionChanged", "删除暂存", reference, "暂存列表已变化", "刷新暂存箱"),
        };
      }
      stashes.splice(idx, 1);
      stashes.forEach((item, i) => {
        item.entry = { ...item.entry, index: i, reference: `stash@{${i}}` };
      });
      return {
        ok: true,
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: overviews.get(id) ?? null,
        refreshError: null,
        error: null,
      };
    },
    setWatchMode(_id, mode) {
      watchModesSeen.push(mode);
    },
    stopWatch() {},
    async stopWatchAndWait() {},
  };
}

mount(() => {
  let switched = false;
  return (
    <Shell
      service={createNativeService(createScenarioClient())}
      accessory={(s) => {
        if (!switched) {
          switched = true;
          queueMicrotask(() => {
            if (s.tab() === "overview") s.setTab("changes");
          });
        }
        return <></>;
      }}
    />
  );
});
