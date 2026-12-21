import type { Draft } from "../../contracts/commit";
import type { GitCapabilities, GitService } from "../../contracts/git";
import { pathOf, type Change } from "../../contracts/diff";
import type { Commit } from "../../contracts/history";
import type { FileStatus, WorkspaceOverview } from "../../contracts/overview";
import type { RepositoryEntry, WorktreeInfo } from "../../contracts/repository";
import { failed, succeeded, type GitErrorKind, type ServiceResult } from "../../contracts/result";
import type { Action, Workspace } from "../../contracts/workspace";
import { repos, changes, branches, history } from "./fixtures";

function summary(c: Commit) {
  return { id: c.fullSha, parentIds: c.parents, branches: c.refs, tags: [],
    authorName: c.author, authorEmail: "", authorTime: 0, message: c.subject };
}

const mockGitVersion = "git version 2.55.0.windows.3";

const mockCapabilities: GitCapabilities = {
  demoControls: true,
  branchWrite: true,
  remoteSync: true,
  discard: true,
  commit: true,
  history: true,
  fileWatch: false,
};

function toFileStatus(file: Change): FileStatus {
  const worktree =
    file.status === "A" ? "added" : file.status === "D" ? "deleted" : "modified";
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

function toOverview(w: Workspace): WorkspaceOverview {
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
    operation: null,
    files: w.files.map(toFileStatus),
    isClean: w.files.length === 0,
  };
}

function mockError(
  kind: GitErrorKind,
  operation: string,
  target: string,
  reason: string,
  nextStep: string,
): ServiceResult<never> {
  return failed({
    kind,
    operation,
    target,
    reason,
    nextStep,
    diagnostics: null,
    affectedPaths: [],
  });
}

function notInitialized(operation: string, target: string) {
  return mockError(
    "notInitialized",
    operation,
    target,
    "本机 Git 服务尚未初始化",
    "先初始化 Git 服务，再重试当前操作",
  );
}

function normalizePath(value: string) {
  return value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

export function mockService(): GitService {
  const repositories: RepositoryEntry[] = repos.map((repo) => ({ ...repo }));
  const drafts = new Map<string, Draft>();
  const workspaces = new Map<string, Workspace>();
  let sequence = 0;
  let ready = false;

  function workspace(id: string) {
    let w = workspaces.get(id);
    if (!w) {
      w = { branch: branches[0], branches, files: changes, commits: history, ahead: 1, behind: 2 };
      workspaces.set(id, w);
    }
    return w;
  }

  function repository(id: string) {
    return repositories.find((repo) => repo.id === id);
  }

  function worktree(entry: RepositoryEntry): WorktreeInfo {
    return { id: entry.id, root: entry.path };
  }

  function actionTitle(action: Action) {
    switch (action.kind) {
      case "commit":
        return action.mode === "push" ? "提交并推送" : "提交";
      case "discard":
        return "撤销改动";
      case "create":
        return "创建分支";
      case "switch":
        return "切换分支";
      case "delete":
        return "删除分支";
      case "merge":
        return "合并";
      case "update":
        return "更新并合入";
      case "pull":
        return "拉取";
      case "push":
        return "推送";
    }
  }

  return {
    capabilities: mockCapabilities,
    async initialize() {
      ready = true;
      return succeeded(undefined);
    },
    async gitVersion() {
      return succeeded(mockGitVersion);
    },
    async repositories() {
      if (!ready) return notInitialized("读取仓库列表", "Git 服务");
      const sorted = [
        ...repositories.filter((repo) => repo.pinned),
        ...repositories.filter((repo) => !repo.pinned),
      ];
      return succeeded(sorted.map((repo) => ({ ...repo })));
    },
    async pickFolder() {
      return succeeded(null);
    },
    async openFolder(folder) {
      if (!ready) return notInitialized("打开工作树", folder);
      const target = folder.trim();
      if (!target) {
        return mockError(
          "invalidRequest",
          "打开工作树",
          folder,
          "未指定仓库目录",
          "选择一个 Git 工作树目录",
        );
      }
      const existing = repositories.find(
        (repo) => normalizePath(repo.path) === normalizePath(target),
      );
      if (existing) return succeeded(worktree(existing));
      const base =
        target
          .replaceAll("\\", "/")
          .replace(/\/+$/, "")
          .split("/")
          .pop() || "repo";
      let id = base;
      for (let suffix = 2; repository(id); suffix++) id = base + "-" + suffix;
      const entry: RepositoryEntry = { id, path: target, pinned: false };
      repositories.push(entry);
      return succeeded(worktree(entry));
    },
    async activateRepository(id) {
      if (!ready) return notInitialized("切换仓库", id);
      const entry = repository(id);
      if (!entry) {
        return mockError(
          "repositoryNotRegistered",
          "切换仓库",
          id,
          "仓库列表中不存在该工作树",
          "刷新仓库列表后重新选择",
        );
      }
      return succeeded(worktree(entry));
    },
    async setPinned(id, pinned) {
      if (!ready) return notInitialized("更新仓库置顶", id);
      const entry = repository(id);
      if (!entry) {
        return mockError(
          "repositoryNotRegistered",
          "更新仓库置顶",
          id,
          "仓库列表中不存在该工作树",
          "刷新仓库列表后重新选择",
        );
      }
      entry.pinned = pinned;
      return succeeded(undefined);
    },
    async removeRepository(id) {
      if (!ready) return notInitialized("从列表移除仓库", id);
      const position = repositories.findIndex((repo) => repo.id === id);
      if (position < 0) {
        return mockError(
          "repositoryNotRegistered",
          "从列表移除仓库",
          id,
          "仓库列表中不存在该工作树",
          "刷新仓库列表后重新选择",
        );
      }
      repositories.splice(position, 1);
      workspaces.delete(id);
      return succeeded(undefined);
    },
    async relocateRepository(id, folder) {
      if (!ready) return notInitialized("重新定位仓库", id);
      const entry = repository(id);
      if (!entry) {
        return mockError(
          "repositoryNotRegistered",
          "重新定位仓库",
          id,
          "仓库列表中不存在该工作树",
          "刷新仓库列表后重新选择",
        );
      }
      const target = folder.trim();
      if (!target) {
        return mockError(
          "invalidRequest",
          "重新定位仓库",
          id,
          "未指定仓库目录",
          "选择一个 Git 工作树目录",
        );
      }
      const occupied = repositories.find(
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
      return succeeded(worktree(entry));
    },
    async overview(id) {
      if (!ready) return notInitialized("刷新工作树概览", id);
      const entry = repository(id);
      if (!entry) {
        return mockError(
          "repositoryNotRegistered",
          "刷新工作树概览",
          id,
          "仓库列表中不存在该工作树",
          "刷新仓库列表后重新选择",
        );
      }
      return succeeded(toOverview(workspace(id)));
    },
    async fileDiff(id, path) {
      const file = workspace(id).files.find((f) => pathOf(f) === path);
      if (!file) return mockError("invalidRequest", "读取差异", path, "文件不存在", "刷新列表");
      return succeeded({ kind: "text" as const, text: file.patch, truncated: false });
    },
    async history(id, start, offset, limit) {
      const commits = workspace(id).commits;
      const from = start ? commits.findIndex((c) => c.fullSha === start) : 0;
      if (from < 0) return mockError("invalidRequest", "读取历史", id, "起始提交不存在", "刷新历史");
      const page = commits.slice(from + offset, from + offset + limit);
      return succeeded({ startCommit: commits[from]?.fullSha ?? null, commits: page.map(summary),
        nextOffset: from + offset + limit < commits.length ? offset + limit : null });
    },
    async commitDetail(id, commit) {
      const item = workspace(id).commits.find((c) => c.fullSha === commit);
      if (!item) return mockError("invalidRequest", "读取详情", commit, "提交不存在", "刷新历史");
      return succeeded({ commit: summary(item), parentId: item.parents[0] ?? null,
        files: item.files.map((f) => ({ path: pathOf(f), status: f.status })) });
    },
    async commitFileDiff(id, commit, _parent, path) {
      const file = workspace(id).commits.find((c) => c.fullSha === commit)?.files.find((f) => pathOf(f) === path);
      if (!file) return mockError("invalidRequest", "读取差异", path, "文件不存在", "刷新详情");
      return succeeded({ kind: "text" as const, text: file.patch, truncated: false });
    },
    async loadDraft(id) { return succeeded(drafts.get(id) ?? null); },
    async saveDraft(id, draft) { drafts.set(id, draft); return succeeded(undefined); },
    async clearDraft(id) { drafts.delete(id); return succeeded(undefined); },
    cancelPreview() {},
    async commit(id) {
      return mockError("unsupported", "提交", id, "演示仓库不执行真实提交", "使用本地仓库");
    },
    async previewCommit(id) {
      return mockError("unsupported", "预览提交", id, "演示仓库不生成原生预览", "使用本地仓库");
    },
    async discardFile(id, path) {
      if (!ready) return notInitialized("撤销文件改动", path);
      const entry = repository(id);
      if (!entry) {
        return mockError(
          "repositoryNotRegistered",
          "撤销文件改动",
          id,
          "仓库列表中不存在该工作树",
          "刷新仓库列表后重新选择",
        );
      }
      const current = workspace(id);
      if (!current.files.some((f) => pathOf(f) === path)) {
        return mockError("invalidRequest", "撤销文件改动", path, "当前工作树状态中没有该文件", "刷新文件列表后重试");
      }
      const next = { ...current, files: current.files.filter((f) => pathOf(f) !== path) };
      workspaces.set(id, next);
      return succeeded({ path, overview: toOverview(next), refreshError: null });
    },
    async pull(id) {
      return mockError("unsupported", "拉取更新", id, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async push(id) {
      return mockError("unsupported", "推送提交", id, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async fetch(id) {
      return mockError("unsupported", "获取远端状态", id, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async switchBranch(_id, branch) {
      return mockError("unsupported", "切换分支", branch, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async createBranch(_id, name) {
      return mockError("unsupported", "新建分支", name, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async mergeBranch(_id, branch) {
      return mockError("unsupported", "合并分支", branch, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async updateAndMergeBranch(_id, branch) {
      return mockError("unsupported", "更新并合入分支", branch, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async deleteBranch(_id, branch, _force) {
      return mockError("unsupported", "删除分支", branch, "演示仓库请使用工作区演示操作", "使用本地仓库");
    },
    async startWatch() {
      return succeeded(undefined);
    },
    setWatchMode() {},
    stopWatch() {},
    async stopWatchAndWait() {},
    async read(id) {
      if (!ready) return notInitialized("读取工作区", id);
      return succeeded(workspace(id));
    },
    async execute(id, action) {
      if (!ready) return notInitialized(actionTitle(action), id);
      if (
        id === "legacy-sync" &&
        (action.kind === "pull" ||
          action.kind === "push" ||
          action.kind === "update" ||
          (action.kind === "commit" && action.mode === "push"))
      ) {
        return mockError(
          "gitCommandFailed",
          actionTitle(action),
          id,
          "远程连接超时，模拟仓库 legacy-sync 当前离线",
          "检查网络连接后重试",
        );
      }
      const w = { ...workspace(id) };
      switch (action.kind) {
        case "discard":
          w.files = w.files.filter((f) => pathOf(f) !== action.path);
          break;
        case "pull":
          w.behind = 0;
          break;
        case "push":
          w.ahead = 0;
          break;
        case "switch":
          w.branch = action.branch;
          break;
        case "create":
          if (!action.branch || w.branches.includes(action.branch) || /\s/.test(action.branch)) {
            return mockError(
              "invalidRequest",
              "创建分支",
              action.branch,
              "分支名为空、重复或包含空格",
              "修改分支名称后重试",
            );
          }
          w.branches = [action.branch, ...w.branches];
          w.branch = action.branch;
          break;
        case "delete":
          if (action.branch === w.branch) {
            return mockError(
              "invalidRequest",
              "删除分支",
              action.branch,
              "不能删除当前分支",
              "切换到其他分支后再删除",
            );
          }
          w.branches = w.branches.filter((b) => b !== action.branch);
          w.commits = w.commits.map((c) => ({
            ...c,
            refs: c.refs.filter((ref) => ref !== action.branch),
          }));
          break;
        case "merge":
        case "update":
        case "commit": {
          const previous = w.commits[0];
          const amend = action.kind === "commit" && action.mode === "amend";
          const files =
            action.kind === "commit"
              ? w.files.filter((f) => action.paths.includes(pathOf(f)))
              : [];
          if (action.kind === "commit") {
            if (!files.length && !amend) {
              return mockError(
                "invalidRequest",
                actionTitle(action),
                id,
                "请先勾选要提交的文件",
                "勾选要提交的文件后重试",
              );
            }
            if (!action.message && !amend) {
              return mockError(
                "invalidRequest",
                actionTitle(action),
                id,
                "请填写提交说明",
                "填写提交说明后重试",
              );
            }
            w.files = w.files.filter((f) => !files.includes(f));
          }
          const sha = (0xc120000 + ++sequence).toString(16);
          const parent =
            action.kind !== "commit"
              ? w.commits.find((c) => c.refs.includes(action.branch))
              : undefined;
          const entry: Commit = {
            sha,
            fullSha: sha.repeat(6).slice(0, 40),
            subject:
              action.kind === "commit"
                ? action.message || previous.subject
                : "合并 " + action.branch + " 到 " + w.branch,
            author: "我",
            date: "刚刚",
            time: "刚刚",
            current: true,
            refs: [],
            lane: 0,
            parents: amend
              ? previous.parents
              : [
                  previous.sha,
                  ...(parent && parent !== previous ? [parent.sha] : []),
                ],
            files: amend
              ? [
                  ...previous.files.filter(
                    (old) => !files.some((f) => pathOf(f) === pathOf(old)),
                  ),
                  ...files,
                ]
              : (parent?.files ?? files),
          };
          w.commits = [entry, ...w.commits.slice(amend ? 1 : 0)];
          w.ahead = action.kind === "commit" && action.mode === "push" ? 0 : w.ahead + (amend ? 0 : 1);
          break;
        }
      }
      workspaces.set(id, w);
      return succeeded(w);
    },
  };
}
