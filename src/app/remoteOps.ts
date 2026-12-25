import type { GitError, GitService, WorkspaceOverview } from "../contracts/git";
import { errorMessage } from "../contracts/result";
import type { CommitReportData } from "./commit";
import type { OperationKind, RepositoryOperationRunner } from "./operations";
import type { ConfirmDialog } from "./state";
import type { VisualTarget } from "./visualFeedback";

export interface RemoteOpsDeps {
  capabilities: GitService["capabilities"];
  service: GitService;
  busy: () => string;
  loading: () => boolean;
  refreshing: () => boolean;
  repo: () => string;
  overview: () => WorkspaceOverview | undefined;
  clearPopup: () => void;
  setConfirm: (value: ConfirmDialog | undefined) => void;
  cancelSubmission: () => void;
  dismissNotice: () => void;
  setNotice: (error: GitError, retry?: { label: string; run: () => void }) => void;
  setStatus: (text: string) => void;
  setOperationReport: (id: string, value?: { tone: "success" | "info" | "warn" | "danger"; title: string; refresh?: boolean }) => void;
  refresh: () => Promise<void> | void;
  applyRemoteOverview: (
    id: string,
    overview: WorkspaceOverview,
    options?: { refreshDiff?: boolean; refreshRefs?: boolean },
  ) => void;
  onVisualChange?: (repoId: string, kind: OperationKind, targets: readonly VisualTarget[]) => void;
  runRepoOperation: RepositoryOperationRunner;
  submission: {
    report: () => CommitReportData | undefined;
    reportPushFailure: (
      id: string,
      commitId: string,
      error: GitError,
      refreshError?: GitError | null,
      needsRefresh?: boolean,
      refreshDetails?: string,
    ) => void;
    reportPushSuccess: (
      id: string,
      commitId: string,
      remoteBranch: string,
      published: boolean,
      refreshError: GitError | null,
    ) => void;
  };
}

export function createRemoteOps(deps: RemoteOpsDeps) {
  const { capabilities, service } = deps;
  const blocked = () => deps.busy() || deps.loading() || deps.refreshing();

  function requestPush() {
    if (!capabilities.remoteSync || blocked() || !deps.overview()) return;
    const head = deps.overview()?.head;
    const branch = head?.branch ?? "当前分支";
    const unpublished = head?.kind === "branch" && !head.upstream;
    const upstream = head?.upstream?.name ?? "远端";
    const ahead = head?.upstream?.aheadBehind?.ahead ?? 0;
    deps.clearPopup();
    deps.setConfirm({
      kind: "push",
      title: unpublished ? "确认发布分支" : "确认推送提交",
      message: unpublished
        ? `确定将本地分支 ${branch} 发布到远端吗？`
        : `确定将分支 ${branch} 的提交推送到 ${upstream} 吗？`,
      detail: unpublished
        ? "发布后将在远端创建同名分支并建立上游跟踪。"
        : ahead > 0
          ? `当前领先远端 ${ahead} 个提交，推送后将更新共享远端分支。`
          : "推送将把当前分支最新提交同步至共享远端。",
      confirmLabel: unpublished ? "确认发布" : "确认推送",
    });
  }

  async function syncRemote(kind: "pull" | "push") {
    if (!capabilities.remoteSync || blocked()) return;
    const label = kind === "pull" ? "正在拉取更新…" : "正在推送提交…";
    const prepare = () => {
      deps.clearPopup();
      deps.cancelSubmission();
      deps.dismissNotice();
    };
    if (kind === "pull") {
      await deps.runRepoOperation({
        kind: "pull",
        label,
        prepare,
        execute: (id) => service.pull(id),
        onError: (error) => {
          deps.setNotice(error, { label: "重试拉取", run: () => void syncRemote("pull") });
          deps.setStatus(errorMessage(error));
        },
        onSuccess: (value, id) => {
          const { overview: nextOverview, refreshError, updated, afterHead, branch } = value;
          if (updated && nextOverview && !refreshError) {
            const targets: VisualTarget[] = [{ type: "ref", name: branch }, { type: "ref", name: "HEAD" }];
            if (afterHead) targets.push({ type: "commit", sha: afterHead });
            deps.onVisualChange?.(id, "pull", targets);
          }
          if (nextOverview) deps.applyRemoteOverview(id, nextOverview, { refreshDiff: updated });
          if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
          const summary = updated
            ? `拉取成功 · 已更新至 ${afterHead.slice(0, 7)}`
            : `已是最新 · ${branch}`;
          const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
          deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
          deps.setStatus(fullSummary);
        },
      });
      return;
    }
    await deps.runRepoOperation({
      kind: "push",
      label,
      prepare,
      execute: (id) => service.push(id),
      onError: (error) => {
        deps.setNotice(error, { label: "重试推送", run: () => void syncRemote("push") });
        deps.setStatus(errorMessage(error));
      },
      onSuccess: (value, id) => {
        const { overview: nextOverview, refreshError, published, remoteBranch } = value;
        if (nextOverview && !refreshError) {
          const targets: VisualTarget[] = [{ type: "ref", name: remoteBranch }];
          if (nextOverview.head.branch) targets.push({ type: "ref", name: nextOverview.head.branch });
          if (nextOverview.head.commit) targets.push({ type: "commit", sha: nextOverview.head.commit });
          deps.onVisualChange?.(id, "push", targets);
        }
        if (nextOverview) deps.applyRemoteOverview(id, nextOverview);
        if (refreshError) deps.setNotice(refreshError, { label: "重新读取", run: () => void deps.refresh() });
        const summary = published
          ? `已发布分支并推送至 ${remoteBranch}`
          : `推送成功 · ${remoteBranch}`;
        const fullSummary = refreshError ? `${summary}（状态刷新失败，请手动刷新）` : summary;
        deps.setOperationReport(id, { tone: refreshError ? "warn" : "success", title: fullSummary, refresh: !!refreshError });
        deps.setStatus(fullSummary);
      },
    });
  }

  async function fetchRemote() {
    if (!capabilities.remoteSync || blocked()) return;
    const prevBranches = new Map(
      (deps.overview()?.branches ?? []).map((b) => [
        b.name,
        `${b.upstream?.name ?? ""}:${b.upstream?.aheadBehind?.ahead ?? "?"}:${b.upstream?.aheadBehind?.behind ?? "?"}`,
      ]),
    );
    await deps.runRepoOperation({
      kind: "fetch",
      label: "正在获取远端状态…",
      prepare: () => {
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (id) => service.fetch(id),
      onError: (error) => {
        deps.setNotice(error, { label: "重试获取", run: () => void fetchRemote() });
        deps.setStatus(errorMessage(error));
      },
      onSuccess: (value, id) => {
        if (value.overview && !value.refreshError) {
          const changedRefs: VisualTarget[] = [];
          for (const branch of value.overview.branches) {
            const nextKey = `${branch.upstream?.name ?? ""}:${branch.upstream?.aheadBehind?.ahead ?? "?"}:${branch.upstream?.aheadBehind?.behind ?? "?"}`;
            if (prevBranches.get(branch.name) !== nextKey) {
              changedRefs.push({ type: "ref", name: branch.name });
              if (branch.upstream?.name) changedRefs.push({ type: "ref", name: branch.upstream.name });
            }
          }
          if (changedRefs.length > 0) {
            deps.onVisualChange?.(id, "fetch", changedRefs);
          }
        }
        if (value.overview) deps.applyRemoteOverview(id, value.overview);
        if (value.refreshError) {
          deps.setNotice(value.refreshError, { label: "重新读取", run: () => void deps.refresh() });
        }
        const summary = value.refreshError ? "已获取远端状态（刷新概览失败）" : "已获取远端状态";
        deps.setOperationReport(id, {
          tone: value.refreshError ? "warn" : "success",
          title: summary,
          refresh: !!value.refreshError,
        });
        deps.setStatus(summary);
      },
    });
  }

  async function retryPushAfterCommit() {
    const currentReport = deps.submission.report();
    const id = deps.repo();
    if (!currentReport?.retryPush || !id || blocked() || !capabilities.remoteSync) return;
    const commitId = currentReport.commitId ?? deps.overview()?.head.commit ?? "";
    await deps.runRepoOperation({
      kind: "push",
      label: "正在重新推送提交…",
      requireOverview: false,
      prepare: () => {
        deps.cancelSubmission();
        deps.dismissNotice();
      },
      execute: (repoId) => service.push(repoId),
      onError: (error, repoId) => {
        deps.submission.reportPushFailure(
          repoId,
          commitId,
          error,
          null,
          !!currentReport.refresh,
          currentReport.refreshDetails,
        );
        deps.setStatus(`本地提交已创建 (${commitId.slice(0, 7)})，推送仍失败 · ${error.reason}`);
      },
      onSuccess: (pushed, repoId) => {
        if (pushed.overview && !pushed.refreshError) {
          const targets: VisualTarget[] = [{ type: "ref", name: pushed.remoteBranch }];
          if (pushed.overview.head.branch) targets.push({ type: "ref", name: pushed.overview.head.branch });
          if (commitId) targets.push({ type: "commit", sha: commitId });
          deps.onVisualChange?.(repoId, "push", targets);
        }
        if (pushed.overview) deps.applyRemoteOverview(repoId, pushed.overview);
        deps.submission.reportPushSuccess(
          repoId,
          commitId,
          pushed.remoteBranch,
          pushed.published,
          pushed.refreshError,
        );
        deps.setStatus(
          pushed.published
            ? `已提交 ${commitId.slice(0, 7)} 并发布分支至 ${pushed.remoteBranch}`
            : `已提交 ${commitId.slice(0, 7)} 并推送至 ${pushed.remoteBranch}`,
        );
      },
    });
  }

  return { requestPush, syncRemote, fetchRemote, retryPushAfterCommit };
}
