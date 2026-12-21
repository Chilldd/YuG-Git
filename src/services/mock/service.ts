import type { Draft, Preview, Receipt } from "../../contracts/commit";
import type {
  GitCapabilities,
  GitService,
  LinkedWorktree,
  StashDetail,
  StashEntry,
  StashFileChange,
} from "../../contracts/git";
import { pathOf, type Change } from "../../contracts/diff";
import type { Commit } from "../../contracts/history";
import type { FileStatus, WorkspaceOverview } from "../../contracts/overview";
import type { RepositoryEntry, WorktreeInfo } from "../../contracts/repository";
import { failed, succeeded, type GitErrorKind, type ServiceResult } from "../../contracts/result";
import { repos, changes, branches, history } from "./fixtures";

interface MockWorkspace {
  branch: string;
  branches: string[];
  files: Change[];
  commits: Commit[];
  ahead: number;
  behind: number;
}

function summary(c: Commit) {
  return { id: c.fullSha, parentIds: c.parents, branches: c.refs, tags: [],
    authorName: c.author, authorEmail: "", authorTime: 0, message: c.subject };
}

const mockGitVersion = "git version 2.55.0.windows.3";

const mockCapabilities: GitCapabilities = {
  demoControls: false,
  branchWrite: true,
  remoteSync: true,
  discard: true,
  commit: true,
  history: true,
  fileWatch: false,
  worktreeManage: true,
  stash: true,
  historyFilter: true,
  diffContextExpand: true,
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

function toOverview(w: MockWorkspace): WorkspaceOverview {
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
  const workspaces = new Map<string, MockWorkspace>();
  const previews = new Map<string, { token: string; draft: Draft; amend: boolean }>();
  const worktreesByRepo = new Map<string, LinkedWorktree[]>();
  const stashesByRepo = new Map<string, { entry: StashEntry; files: (StashFileChange & { patch: string })[] }[]>();
  let sequence = 0;
  let stashSeq = 1;
  let ready = false;

  function worktreeList(id: string): LinkedWorktree[] {
    let list = worktreesByRepo.get(id);
    if (!list) {
      const entry = repository(id);
      const basePath = entry?.path ?? `D:/WorkSpace/YuG/${id}`;
      const w = workspace(id);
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
      worktreesByRepo.set(id, list);
    }
    return list;
  }

  function stashList(id: string) {
    let list = stashesByRepo.get(id);
    if (!list) {
      list = [
        {
          entry: {
            index: 0,
            reference: "stash@{0}",
            commitId: "f0123456789abcdef0123456789abcdef0123456",
            branch: workspace(id).branch,
            message: "暂存报价校验中间改动",
            createdAt: Math.floor(Date.now() / 1000) - 3600,
          },
          files: [
            {
              path: "src/Application/Services/BidValidator.cs",
              originalPath: null,
              status: "M",
              source: "tracked",
              patch: changes[3]?.patch ?? "",
            },
          ],
        },
      ];
      stashesByRepo.set(id, list);
    }
    return list;
  }

  function reindexStashes(id: string) {
    const list = stashList(id);
    list.forEach((item, index) => {
      item.entry = { ...item.entry, index, reference: `stash@{${index}}` };
    });
  }

  function workspace(id: string) {
    let w = workspaces.get(id);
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
        ahead: 1,
        behind: 2,
      };
      workspaces.set(id, w);
    }
    return w;
  }

  function repository(id: string) {
    return repositories.find((repo) => repo.id === id);
  }

  function missingRepository(operation: string, id: string) {
    return mockError(
      "repositoryNotRegistered",
      operation,
      id,
      "仓库列表中不存在该工作树",
      "刷新仓库列表后重新选择",
    );
  }

  function worktree(entry: RepositoryEntry): WorktreeInfo {
    return { id: entry.id, root: entry.path };
  }

  function mergeMockBranch(id: string, branch: string, updateFirst: boolean) {
    if (!ready) return notInitialized(updateFirst ? "更新并合入" : "合并分支", branch);
    if (!repository(id)) return missingRepository(updateFirst ? "更新并合入" : "合并分支", id);
    const w = workspace(id);
    if (!w.branches.includes(branch)) {
      return mockError("invalidRequest", updateFirst ? "更新并合入" : "合并分支", branch, "本地不存在该分支", "刷新分支列表后重试");
    }
    const alreadyUpToDate = branch === w.branch;
    const updatedTarget = updateFirst && !alreadyUpToDate;
    if (!alreadyUpToDate) {
      const previous = w.commits[0];
      const target = w.commits.find((commit) => commit.refs.includes(branch));
      const sha = (0xc120000 + ++sequence).toString(16);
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
      drafts.delete(id);
      previews.delete(id);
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
    async fileDiff(id, path, _comparison, fullContext = false) {
      const file = workspace(id).files.find((f) => pathOf(f) === path);
      if (!file) return mockError("invalidRequest", "读取差异", path, "文件不存在", "刷新列表");
      return succeeded({
        kind: "text" as const,
        text: fullContext && file.expandedPatch ? file.expandedPatch : file.patch,
        truncated: false,
      });
    },
    async history(id, start, offset, limit, scope, branch, query) {
      let commits = workspace(id).commits;
      if (scope === "branch" && branch) {
        commits = commits.filter((c) => c.refs.includes(branch) || c.current);
      } else if (scope === "currentHead") {
        commits = commits.filter((c) => c.current);
      }
      if (query?.trim()) {
        const needle = query.trim().toLowerCase();
        commits = commits.filter((c) =>
          [c.subject, c.fullSha, c.author, ...c.refs].some((v) => v.toLowerCase().includes(needle)),
        );
      }
      const from = start ? commits.findIndex((c) => c.fullSha === start) : 0;
      if (from < 0) return mockError("invalidRequest", "读取历史", id, "起始提交不存在", "刷新历史");
      const page = commits.slice(from + offset, from + offset + limit);
      return succeeded({
        startCommit: commits[from]?.fullSha ?? null,
        commits: page.map(summary),
        nextOffset: from + offset + limit < commits.length ? offset + limit : null,
        scanTruncated: false,
      });
    },
    async commitDetail(id, commit, parent) {
      const item = workspace(id).commits.find((c) => c.fullSha === commit);
      if (!item) return mockError("invalidRequest", "读取详情", commit, "提交不存在", "刷新历史");
      return succeeded({
        commit: summary(item),
        parentId: parent ?? item.parents[0] ?? null,
        files: item.files.map((f) => ({ path: pathOf(f), status: f.status })),
      });
    },
    async commitFileDiff(id, commit, _parent, path, fullContext = false) {
      const file = workspace(id).commits.find((c) => c.fullSha === commit)?.files.find((f) => pathOf(f) === path);
      if (!file) return mockError("invalidRequest", "读取差异", path, "文件不存在", "刷新详情");
      return succeeded({
        kind: "text" as const,
        text: fullContext && file.expandedPatch ? file.expandedPatch : file.patch,
        truncated: false,
      });
    },
    async loadDraft(id) { return succeeded(drafts.get(id) ?? null); },
    async saveDraft(id, draft) { drafts.set(id, draft); return succeeded(undefined); },
    async clearDraft(id) { drafts.delete(id); return succeeded(undefined); },
    cancelPreview() { previews.clear(); },
    async previewCommit(id, draft, amend = false): Promise<ServiceResult<Preview>> {
      if (!ready) return notInitialized("生成提交预览", id);
      const entry = repository(id);
      if (!entry) return missingRepository("生成提交预览", id);
      const w = workspace(id);
      const head = w.commits[0];
      if (amend && !head) {
        return mockError("invalidRequest", "生成提交预览", id, "当前分支尚无提交，无法追加提交", "改为普通提交");
      }
      const message = draft.message.trim();
      if (!message && !amend) {
        return mockError("invalidRequest", "生成提交预览", id, "请填写提交说明", "填写提交说明后重试");
      }
      const selected = draft.selectedPaths.filter(
        (path, index, list) => list.indexOf(path) === index && w.files.some((file) => pathOf(file) === path),
      );
      if (!amend && selected.length === 0) {
        return mockError("invalidRequest", "生成提交预览", id, "请先勾选要提交的文件", "勾选要提交的文件后重试");
      }
      const token = "mock-" + ++sequence;
      const normalized: Draft = { message: draft.message, selectedPaths: selected };
      previews.set(id, { token, draft: normalized, amend });
      return succeeded({
        token,
        root: entry.path,
        branch: w.branch,
        head: head?.fullSha ?? null,
        amend,
        rewritePublishedWarning: amend && w.ahead === 0,
        message: draft.message,
        files: selected.map((path) => {
          const file = w.files.find((item) => pathOf(item) === path);
          return {
            path,
            originalPath: file?.originalPath ?? null,
            action: amend ? "修改" : file?.status === "A" ? "新增" : file?.status === "D" ? "删除" : "修改",
          };
        }),
      });
    },
    async commit(id, token): Promise<ServiceResult<Receipt>> {
      if (!ready) return notInitialized("提交", id);
      const entry = repository(id);
      if (!entry) return missingRepository("提交", id);
      const preview = previews.get(id);
      if (!preview || preview.token !== token) {
        return mockError("invalidRequest", "提交", id, "提交预览已失效", "重新生成提交预览后再确认");
      }
      previews.delete(id);
      const current = workspace(id);
      const w: MockWorkspace = {
        ...current,
        branches: [...current.branches],
        files: current.files.map((file) => ({ ...file })),
        commits: current.commits.map((commit) => ({
          ...commit,
          parents: [...commit.parents],
          refs: [...commit.refs],
          files: commit.files.map((file) => ({ ...file })),
        })),
      };
      const message = preview.draft.message.trim();
      const selected = w.files.filter((file) => preview.draft.selectedPaths.includes(pathOf(file)));
      if (!preview.amend && selected.length === 0) {
        return mockError("invalidRequest", "提交", id, "请先勾选要提交的文件", "勾选要提交的文件后重试");
      }
      if (!message && !preview.amend) {
        return mockError("invalidRequest", "提交", id, "请填写提交说明", "填写提交说明后重试");
      }
      const previous = w.commits[0];
      if (preview.amend && !previous) {
        return mockError("invalidRequest", "提交", id, "当前分支尚无提交，无法追加提交", "改为普通提交");
      }
      const sha = (0xc120000 + ++sequence).toString(16);
      const fullSha = sha.repeat(6).slice(0, 40);
      const commit: Commit = {
        sha,
        fullSha,
        subject: preview.amend ? message || previous!.subject : message,
        author: "我",
        date: "刚刚",
        time: "刚刚",
        current: true,
        refs: [w.branch],
        lane: 0,
        parents: preview.amend ? [...previous!.parents] : previous ? [previous.sha] : [],
        files: preview.amend
          ? [
              ...previous!.files.filter((old) => !selected.some((file) => pathOf(file) === pathOf(old))),
              ...selected,
            ]
          : selected,
      };
      w.commits = [commit, ...w.commits.slice(preview.amend ? 1 : 0)];
      w.files = w.files.filter((file) => !selected.includes(file));
      w.ahead += preview.amend ? 0 : 1;
      workspaces.set(id, w);
      drafts.delete(id);
      return succeeded({
        commitId: fullSha,
        branch: w.branch,
        parentIds: [...commit.parents],
        verification: "matched",
        differences: [],
        verificationError: null,
        overview: toOverview(w),
        refreshError: null,
      });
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
      if (!ready) return notInitialized("拉取更新", id);
      if (!repository(id)) return missingRepository("拉取更新", id);
      if (id === "legacy-sync") {
        return mockError(
          "gitCommandFailed",
          "拉取更新",
          id,
          "远程连接超时，模拟仓库 legacy-sync 当前离线",
          "检查网络连接后重试",
        );
      }
      const w = workspace(id);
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
      if (!ready) return notInitialized("推送提交", id);
      if (!repository(id)) return missingRepository("推送提交", id);
      if (id === "legacy-sync") {
        return mockError(
          "gitCommandFailed",
          "推送提交",
          id,
          "远程连接超时，模拟仓库 legacy-sync 当前离线",
          "检查网络连接后重试",
        );
      }
      const w = workspace(id);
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
      if (!ready) return notInitialized("获取远端状态", id);
      if (!repository(id)) return missingRepository("获取远端状态", id);
      return succeeded({ overview: toOverview(workspace(id)), refreshError: null });
    },
    async switchBranch(id, branch) {
      if (!ready) return notInitialized("切换分支", branch);
      if (!repository(id)) return missingRepository("切换分支", id);
      const w = workspace(id);
      if (!w.branches.includes(branch)) {
        return mockError("invalidRequest", "切换分支", branch, "本地不存在该分支", "刷新分支列表后重新选择");
      }
      w.branch = branch;
      return succeeded({ branch, overview: toOverview(w), refreshError: null });
    },
    async createBranch(id, name) {
      if (!ready) return notInitialized("新建分支", name);
      if (!repository(id)) return missingRepository("新建分支", id);
      const w = workspace(id);
      const trimmed = name.trim();
      if (!trimmed || /s/.test(trimmed) || w.branches.includes(trimmed)) {
        return mockError(
          "invalidRequest",
          "新建分支",
          name,
          "分支名为空、重复或包含空格",
          "修改分支名称后重试",
        );
      }
      w.branches = [trimmed, ...w.branches];
      w.branch = trimmed;
      return succeeded({ branch: trimmed, overview: toOverview(w), refreshError: null });
    },
    async mergeBranch(id, branch) {
      return mergeMockBranch(id, branch, false);
    },
    async updateAndMergeBranch(id, branch) {
      return mergeMockBranch(id, branch, true);
    },
    async deleteBranch(id, branch, force) {
      if (!ready) return notInitialized("删除分支", branch);
      if (!repository(id)) return missingRepository("删除分支", id);
      const w = workspace(id);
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
    async listWorktrees(id) {
      if (!ready) return notInitialized("读取关联工作树", id);
      return succeeded(worktreeList(id).map((item) => ({ ...item })));
    },
    async createWorktree(id, branchName, _baseRef, targetPath) {
      if (!ready) return notInitialized("新建关联工作树", targetPath);
      const name = branchName.trim();
      const target = targetPath.trim();
      if (!name || !target) {
        return mockError("invalidRequest", "新建关联工作树", target, "分支名或目标目录不能为空", "补全信息后重试");
      }
      const created: LinkedWorktree = {
        path: target,
        isMain: false,
        isCurrent: false,
        headCommit: workspace(id).commits[0]?.fullSha ?? "a7f3c918e2b40c9d1a5f8e6023a19c7b4e1120af",
        branch: name,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        prunableReason: null,
        dirty: false,
        mergedIntoBase: false,
      };
      worktreeList(id).push(created);
      const w = workspace(id);
      if (!w.branches.includes(name)) w.branches = [name, ...w.branches];
      return succeeded({ ...created });
    },
    async removeWorktree(id, path, force, deleteBranch) {
      if (!ready) return notInitialized("清理关联工作树", path);
      const list = worktreeList(id);
      const idx = list.findIndex((item) => normalizePath(item.path) === normalizePath(path));
      if (idx < 0) {
        return mockError("invalidRequest", "清理关联工作树", path, "未找到目标工作树", "刷新工作树列表后重试");
      }
      const target = list[idx]!;
      if (target.isMain || target.isCurrent) {
        return mockError("invalidRequest", "清理关联工作树", path, "不能移除主工作树或当前工作树", "先切换到其他工作树");
      }
      if (target.locked) {
        return mockError("worktreeLocked", "清理关联工作树", path, target.lockReason ?? "工作树已锁定", "先在命令行解锁后再清理");
      }
      if (target.dirty && !force) {
        return mockError("worktreeDirty", "清理关联工作树", path, "该工作树存在未提交改动", "确认后可强制清理");
      }
      list.splice(idx, 1);
      const removedRepoIds: string[] = [];
      const repoIdx = repositories.findIndex((r) => normalizePath(r.path) === normalizePath(path));
      if (repoIdx >= 0) {
        removedRepoIds.push(repositories[repoIdx]!.id);
        repositories.splice(repoIdx, 1);
      }
      return succeeded({
        path: target.path,
        removedBranch: deleteBranch ? target.branch : null,
        branchDeleteSkippedReason: null,
        pruned: target.prunable,
        removedRepositoryIds: removedRepoIds,
      });
    },
    async listStashes(id) {
      if (!ready) return notInitialized("读取暂存列表", id);
      return succeeded(stashList(id).map((item) => ({ ...item.entry })));
    },
    async stashDetail(id, commitId) {
      if (!ready) return notInitialized("读取暂存详情", commitId);
      const found = stashList(id).find((item) => item.entry.commitId === commitId);
      if (!found) {
        return mockError("invalidRequest", "读取暂存详情", commitId, "暂存记录不存在", "刷新暂存箱后重试");
      }
      const detail: StashDetail = {
        entry: { ...found.entry },
        files: found.files.map(({ path, originalPath, status, source }) => ({
          path,
          originalPath,
          status,
          source,
        })),
      };
      return succeeded(detail);
    },
    async stashFileDiff(id, commitId, path) {
      if (!ready) return notInitialized("读取暂存文件差异", path);
      const found = stashList(id)
        .find((item) => item.entry.commitId === commitId)
        ?.files.find((f) => f.path === path);
      if (!found) {
        return mockError("invalidRequest", "读取暂存文件差异", path, "暂存中不存在该文件", "刷新暂存详情");
      }
      return succeeded({ kind: "text" as const, text: found.patch, truncated: false });
    },
    async createStash(id, message, _includeUntracked) {
      if (!ready) return notInitialized("创建暂存", id);
      const w = workspace(id);
      if (!w.files.length) {
        return mockError("invalidRequest", "创建暂存", id, "工作区干净，没有可暂存的改动", "修改文件后再暂存");
      }
      const commitId = (0xa0000000 + stashSeq++).toString(16).padEnd(40, "0");
      const entry: StashEntry = {
        index: 0,
        reference: "stash@{0}",
        commitId,
        branch: w.branch,
        message: message?.trim() || `WIP on ${w.branch}`,
        createdAt: Math.floor(Date.now() / 1000),
      };
      const files = w.files.map((f) => ({
        path: pathOf(f),
        originalPath: f.originalPath ?? null,
        status: f.status,
        source: (f.status === "A" ? "untracked" : "tracked") as "tracked" | "untracked",
        patch: f.patch,
      }));
      stashList(id).unshift({ entry, files });
      reindexStashes(id);
      w.files = [];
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
      if (!ready) return notInitialized("应用暂存", reference);
      const found = stashList(id).find((item) => item.entry.reference === reference && item.entry.commitId === commitId);
      if (!found) {
        return mockError("versionChanged", "应用暂存", reference, "暂存列表已变化", "刷新暂存箱后重试");
      }
      return succeeded({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(workspace(id)),
        refreshError: null,
      });
    },
    async popStash(id, reference, commitId) {
      if (!ready) return notInitialized("弹出暂存", reference);
      const list = stashList(id);
      const idx = list.findIndex((item) => item.entry.reference === reference && item.entry.commitId === commitId);
      if (idx < 0) {
        return mockError("versionChanged", "弹出暂存", reference, "暂存列表已变化", "刷新暂存箱后重试");
      }
      list.splice(idx, 1);
      reindexStashes(id);
      return succeeded({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(workspace(id)),
        refreshError: null,
      });
    },
    async dropStash(id, reference, commitId) {
      if (!ready) return notInitialized("删除暂存", reference);
      const list = stashList(id);
      const idx = list.findIndex((item) => item.entry.reference === reference && item.entry.commitId === commitId);
      if (idx < 0) {
        return mockError("versionChanged", "删除暂存", reference, "暂存列表已变化", "刷新暂存箱后重试");
      }
      list.splice(idx, 1);
      reindexStashes(id);
      return succeeded({
        reference,
        conflicted: false,
        conflictedPaths: [],
        partialWarning: null,
        overview: toOverview(workspace(id)),
        refreshError: null,
      });
    },
    async startWatch() {
      return succeeded(undefined);
    },
    setWatchMode() {},
    stopWatch() {},
    async stopWatchAndWait() {},
  };
}
