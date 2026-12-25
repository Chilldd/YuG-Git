import type { GitService, WorkspaceOverview } from "../contracts/git";
import { errorMessage } from "../contracts/result";
import type { OperationKind, RepositoryOperationRunner } from "./operations";
import type { ConfirmDialog } from "./state";
import type { VisualTarget } from "./visualFeedback";

export interface BranchOpsDeps {
  capabilities: GitService["capabilities"];
  service: GitService;
  busy: () => string;
  loading: () => boolean;
  refreshing: () => boolean;
  overview: () => WorkspaceOverview | undefined;
  clearPopup: () => void;
  setConfirm: (value: ConfirmDialog | undefined) => void;
  clearDiscardTarget: () => void;
  cancelSubmission: () => void;
  dismissNotice: () => void;
  setNotice: (error: Parameters<typeof errorMessage>[0], retry?: { label: string; run: () => void }) => void;
  setStatus: (text: string) => void;
  setOperationReport: (id: string, value?: { tone: "success" | "info" | "warn" | "danger"; title: string; refresh?: boolean }) => void;
  applyWorkspaceOverview: (
    id: string,
    overview: WorkspaceOverview,
    options?: { focusPath?: string; clearSelectedPath?: string; refreshDiff?: boolean; refreshRefs?: boolean },
  ) => void;
  onVisualChange?: (repoId: string, kind: OperationKind, targets: readonly VisualTarget[]) => void;
  refresh: () => Promise<void> | void;
  runRepoOperation: RepositoryOperationRunner;
}

export function createBranchOps(deps: BranchOpsDeps) {
  const { capabilities, service } = deps;
  const blocked = () => deps.busy() || deps.loading() || deps.refreshing();

  async function switchBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || blocked()) return;
    await deps.runRepoOperation({
      kind: "switch",
      label: "正在切换分支 · " + branch,
      detail: branch,
      prepare: () => {
        deps.clearPopup();
        deps.setConfirm(undefined);
        deps.clearDiscardTarget();
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (id) => service.switchBranch(id, branch),
      onError: (error) => {
        deps.setNotice(error, { label: "重试切换", run: () => void switchBranch(branch) });
        deps.setStatus(errorMessage(error));
      },
      onSuccess: ({ overview: nextOverview, refreshError }, id) => {
        if (nextOverview && !refreshError) {
          const targets: VisualTarget[] = [{ type: "ref", name: branch }, { type: "ref", name: "HEAD" }];
          if (nextOverview.head.commit) targets.push({ type: "commit", sha: nextOverview.head.commit });
          deps.onVisualChange?.(id, "switch", targets);
        }
        if (nextOverview) deps.applyWorkspaceOverview(id, nextOverview);
        if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
        const summary = refreshError
          ? `已切换到分支 ${branch}（状态刷新失败，请手动刷新）`
          : `已切换到分支 ${branch}`;
        deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: summary, refresh: !!refreshError });
        deps.setStatus(summary);
      },
    });
  }

  async function createBranch(name: string): Promise<boolean> {
    if (!capabilities.branchWrite || blocked()) return false;
    const trimmed = name.trim();
    return deps.runRepoOperation({
      kind: "create",
      label: "正在新建分支 · " + (trimmed || name),
      detail: trimmed || name,
      prepare: () => {
        deps.setConfirm(undefined);
        deps.clearDiscardTarget();
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (id) => service.createBranch(id, trimmed),
      onError: (error) => {
        deps.setNotice(error, trimmed ? { label: "重试创建", run: () => void createBranch(trimmed) } : undefined);
        deps.setStatus(errorMessage(error));
      },
      onSuccess: ({ branch: created, overview: nextOverview, refreshError }, id) => {
        deps.clearPopup();
        if (nextOverview && !refreshError) {
          const targets: VisualTarget[] = [{ type: "ref", name: created }, { type: "ref", name: "HEAD" }];
          if (nextOverview.head.commit) targets.push({ type: "commit", sha: nextOverview.head.commit });
          deps.onVisualChange?.(id, "create", targets);
        }
        if (nextOverview) deps.applyWorkspaceOverview(id, nextOverview, { refreshDiff: false });
        if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
        const summary = refreshError
          ? `已新建并切换到分支 ${created}（状态刷新失败，请手动刷新）`
          : `已新建并切换到分支 ${created}`;
        deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: summary, refresh: !!refreshError });
        deps.setStatus(summary);
      },
    });
  }

  async function runMergeBranch(branch: string, updateFirst: boolean) {
    if (!capabilities.branchWrite || !branch || blocked()) return;
    const label = updateFirst ? `正在更新 ${branch} 并合入当前分支…` : `正在合并分支 ${branch}…`;
    await deps.runRepoOperation({
      kind: updateFirst ? "update" : "merge",
      label,
      detail: branch,
      prepare: () => {
        deps.clearPopup();
        deps.setConfirm(undefined);
        deps.clearDiscardTarget();
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (id) =>
        updateFirst ? service.updateAndMergeBranch(id, branch) : service.mergeBranch(id, branch),
      onError: (error) => {
        deps.setNotice(error, {
          label: updateFirst ? "重试更新并合入" : "重试合并",
          run: () => void runMergeBranch(branch, updateFirst),
        });
        deps.setStatus(errorMessage(error));
      },
      onSuccess: (value, id) => {
        const {
          targetBranch,
          currentBranch,
          conflicted,
          conflictedPaths,
          alreadyUpToDate,
          updatedTarget,
          overview: nextOverview,
          refreshError,
        } = value;
        if (nextOverview && !refreshError && !conflicted) {
          if (!alreadyUpToDate) {
            const targets: VisualTarget[] = [{ type: "ref", name: currentBranch }, { type: "ref", name: "HEAD" }];
            if (nextOverview.head.commit) targets.push({ type: "commit", sha: nextOverview.head.commit });
            if (updatedTarget) targets.push({ type: "ref", name: targetBranch });
            deps.onVisualChange?.(id, updateFirst ? "update" : "merge", targets);
          } else if (updatedTarget) {
            deps.onVisualChange?.(id, "update", [{ type: "ref", name: targetBranch }]);
          }
        }
        if (nextOverview) {
          deps.applyWorkspaceOverview(id, nextOverview, {
            focusPath: conflicted ? conflictedPaths[0] : undefined,
            refreshDiff: !alreadyUpToDate,
          });
        }
        if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
        if (conflicted) {
          const count =
            conflictedPaths.length || (nextOverview?.files.filter((f) => f.state.kind === "unmerged").length ?? 0);
          const summary =
            count > 0
              ? `合并 ${targetBranch} 时产生 ${count} 个冲突文件，请在编辑器中解决`
              : `合并 ${targetBranch} 时产生冲突，请在编辑器中解决`;
          deps.setStatus(refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary);
          return;
        }
        const summary = alreadyUpToDate
          ? updatedTarget
            ? `已更新 ${targetBranch}，${currentBranch} 已是最新`
            : `${currentBranch} 已包含 ${targetBranch} 的全部提交`
          : updateFirst
            ? updatedTarget
              ? `已更新 ${targetBranch} 并合入 ${currentBranch}`
              : `已将 ${targetBranch} 合入 ${currentBranch}（远端无新提交）`
            : `已将 ${targetBranch} 合入 ${currentBranch}`;
        const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
        deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
        deps.setStatus(fullSummary);
      },
    });
  }

  function mergeBranch(branch: string) {
    return runMergeBranch(branch, false);
  }

  function updateAndMergeBranch(branch: string) {
    return runMergeBranch(branch, true);
  }

  function requestMergeBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || blocked()) return;
    const currentBranch = deps.overview()?.head.branch ?? "当前分支";
    deps.clearPopup();
    deps.setConfirm({
      kind: "mergeBranch",
      branch,
      updateFirst: false,
      title: "确认合并分支",
      message: `确定将本地分支 ${branch} 合并到当前分支 ${currentBranch} 吗？`,
      detail: "合并会修改当前分支历史或工作树；若产生冲突，可在顶部横幅中止合并或在编辑器中解决。",
      confirmLabel: "确认合并",
    });
  }

  function requestUpdateAndMergeBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || blocked()) return;
    const currentBranch = deps.overview()?.head.branch ?? "当前分支";
    deps.clearPopup();
    deps.setConfirm({
      kind: "mergeBranch",
      branch,
      updateFirst: true,
      title: "确认更新并合入分支",
      message: `确定先更新本地分支 ${branch}，再合入当前分支 ${currentBranch} 吗？`,
      detail: "将仅快进更新目标分支引用并执行合并，不会切换当前分支。",
      confirmLabel: "确认更新并合入",
    });
  }

  function requestAbortMerge() {
    if (!capabilities.branchWrite || blocked()) return;
    if (deps.overview()?.operation !== "merge") return;
    deps.clearPopup();
    deps.setConfirm({
      kind: "abortMerge",
      title: "确认中止合并",
      message: "确定中止当前正在进行的合并操作吗？",
      detail: "将执行 git merge --abort，清除冲突状态并恢复到合并前工作树。",
      confirmLabel: "确认中止合并",
    });
  }

  async function abortMerge() {
    if (!capabilities.branchWrite || blocked()) return;
    await deps.runRepoOperation({
      kind: "abortMerge",
      label: "正在中止合并…",
      prepare: () => {
        deps.clearPopup();
        deps.setConfirm(undefined);
        deps.clearDiscardTarget();
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (id) => service.abortMerge(id),
      onError: (error) => {
        deps.setNotice(error, { label: "重试中止合并", run: () => void abortMerge() });
        deps.setStatus(errorMessage(error));
      },
      onSuccess: ({ overview: nextOverview, refreshError }, id) => {
        if (nextOverview) deps.applyWorkspaceOverview(id, nextOverview);
        if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
        const summary = refreshError
          ? "已中止合并（状态刷新失败，请手动刷新）"
          : "已中止合并并恢复到合并前状态";
        deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: summary, refresh: !!refreshError });
        deps.setStatus(summary);
      },
    });
  }

  function requestDeleteBranch(branch: string) {
    if (!capabilities.branchWrite || !branch || blocked()) return;
    deps.clearPopup();
    deps.setConfirm({
      kind: "deleteBranch",
      branch,
      force: false,
      title: "确认删除分支",
      message: `确定删除本地分支 ${branch} 吗？`,
      detail: "若该分支包含尚未合并的提交，普通删除将被阻止并提示确认。",
      confirmLabel: "删除分支",
    });
  }

  async function deleteBranch(branch: string, force: boolean) {
    if (!capabilities.branchWrite || !branch || blocked()) return;
    const label = force ? `正在强制删除分支 ${branch}…` : `正在删除分支 ${branch}…`;
    await deps.runRepoOperation({
      kind: "delete",
      label,
      detail: branch,
      prepare: () => {
        deps.clearPopup();
        deps.setConfirm(undefined);
        deps.clearDiscardTarget();
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (id) => service.deleteBranch(id, branch, force),
      onError: (error) => {
        if (!force && error.kind === "branchNotMerged") {
          deps.setStatus(error.reason);
          deps.setConfirm({
            kind: "deleteBranch",
            branch,
            force: true,
            title: "确认强制删除分支",
            message: `分支 ${branch} 包含尚未合并的提交，确定要强制删除吗？`,
            detail: "强制删除会丢弃该分支独有的提交记录，此操作无法撤销。",
            confirmLabel: "强制删除",
          });
          return;
        }
        deps.setNotice(error);
        deps.setStatus(errorMessage(error));
      },
      onSuccess: ({ overview: nextOverview, refreshError }, id) => {
        if (nextOverview && !refreshError) {
          deps.onVisualChange?.(id, "delete", [{ type: "ref", name: branch }]);
        }
        if (nextOverview) deps.applyWorkspaceOverview(id, nextOverview, { refreshDiff: false });
        if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
        const summary = force ? `已强制删除分支 ${branch}` : `已删除分支 ${branch}`;
        const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
        deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
        deps.setStatus(fullSummary);
      },
    });
  }

  return {
    switchBranch,
    createBranch,
    mergeBranch,
    updateAndMergeBranch,
    requestMergeBranch,
    requestUpdateAndMergeBranch,
    requestAbortMerge,
    abortMerge,
    requestDeleteBranch,
    deleteBranch,
  };
}
