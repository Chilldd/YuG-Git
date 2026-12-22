import { cleanup, computed, signal } from "nsh";
import type { Draft, Mode, Preview, Receipt } from "../contracts/commit";
import type { GitError, GitService, WorkspaceOverview } from "../contracts/git";
import type { ReportTone } from "./operations";

export type CommitReportData = {
  tone: ReportTone;
  title: string;
  details: string;
  review: boolean;
  refresh: boolean;
  refreshDetails?: string;
  retryPush?: boolean;
  commitId?: string;
};

function describe(error: GitError) {
  return [error.reason, error.nextStep, error.diagnostics, ...error.affectedPaths].filter(Boolean).join("\n");
}

function previewDetails(p: Preview) {
  return [p.root, p.branch, p.message, ...p.files.map(f => f.originalPath ? f.originalPath + " → " + f.path : f.path)];
}

function created(c: Receipt, target: Preview): CommitReportData {
  const matched = c.verification === "matched";
  const summary = matched ? "内容一致" : c.verification === "mismatched" ? "与预览不一致" : "无法核对内容";
  const prefix = target.amend ? "已追加提交 " : "已提交 ";
  return {
    tone: matched && !!c.overview ? "success" : "warn",
    title: prefix + c.commitId.slice(0, 7) + " · " + summary,
    details: [
      c.commitId,
      ...(!matched ? previewDetails(target) : []),
      ...c.differences.map(d => d.path + "　预期 " + (d.expected || "无") + "　实际 " + (d.actual || "无")),
      c.verificationError && describe(c.verificationError),
    ].filter(Boolean).join("\n"),
    review: !matched, refresh: !c.overview,
    refreshDetails: c.refreshError ? describe(c.refreshError) : undefined,
    commitId: c.commitId,
  };
}

function failure(e: GitError, p?: Preview): CommitReportData {
  const unknown = !!p && ["commitResultUnknown", "communication", "unknown"].includes(e.kind);
  const changed = e.kind === "versionChanged";
  const target = p && unknown ? previewDetails(p) : [];
  return {
    tone: changed ? "warn" : "danger",
    title: unknown ? "提交结果未知，请核对历史、暂存区和工作区" :
      changed ? "版本已变化，请重新预览" : e.operation + "失败",
    details: [...target, describe(unknown && e.kind === "communication" ? { ...e, nextStep: "连接中断，无法判断提交是否创建。核对前请勿再次提交。" } : e)].join("\n"),
    review: unknown, refresh: false,
  };
}

export function canAmendWorkspace(overview: WorkspaceOverview | undefined): boolean {
  return !!overview && overview.head.kind === "branch" && !overview.operation;
}

export function canPrepareCommit(input: {
  canEdit: boolean;
  amend: boolean;
  blocked: boolean;
  preparing: boolean;
  hasPreview: boolean;
  chosenCount: number;
  message: string;
}): boolean {
  return (
    input.canEdit &&
    !input.blocked &&
    !input.preparing &&
    !input.hasPreview &&
    (input.amend || input.chosenCount > 0) &&
    !!input.message.trim()
  );
}

export function createCommit(
  service: GitService,
  repo: () => string,
  notify: (error: GitError) => void,
  canEdit: () => boolean = () => true,
) {
  const message = signal("");
  const chosen = signal<string[]>([]);
  const chosenSet = computed(() => new Set(chosen()));
  const preview = signal<(Preview & { id: string; mode: Mode })>();
  const preparing = signal(false);
  const executing = signal(false);
  const reports = signal(new Map<string, CommitReportData>());
  const report = computed(() => reports().get(repo()));
  function show(id: string, value?: CommitReportData) {
    const next = new Map(reports());
    if (value) next.set(id, value);
    else next.delete(id);
    reports.set(next);
  }
  const blocked = () => report()?.review || report()?.refresh;
  const local = new Map<string, Draft>();
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { id: string; draft: Draft } | undefined;
  let writes = Promise.resolve();
  let disposed = false;

  function cancel() {
    generation++;
    if (preview() || preparing()) service.cancelPreview();
    preview.set(undefined);
    preparing.set(false);
  }

  // 保存与清除共用写入顺序，切换工作树后仍写回编辑时的目标。
  function flush() {
    clearTimeout(timer);
    const item = pending;
    pending = undefined;
    if (item) {
      writes = writes.then(async () => {
        const result = await service.saveDraft(item.id, item.draft);
        if (!disposed && !result.ok) notify(result.error);
      });
    }
    return writes;
  }

  function snapshot(): Draft {
    return { message: message(), selectedPaths: [...chosen()] };
  }

  function edit(text: string, paths: string[]) {
    if (!canEdit()) return;
    const id = repo();
    if (!id) return;
    cancel();
    message.set(text);
    chosen.set(paths);
    const draft = snapshot();
    local.set(id, draft);
    pending = { id, draft };
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  }

  async function restore(id: string) {
    const saved = local.get(id);
    if (saved) return { ok: true as const, value: saved };
    return service.loadDraft(id);
  }

  async function prepare(mode: Mode = "commit") {
    if (!canEdit()) return;
    const amend = mode === "amend";
    if (
      !canPrepareCommit({
        canEdit: true,
        amend,
        blocked: !!blocked(),
        preparing: !!preparing(),
        hasPreview: !!preview(),
        chosenCount: chosen().length,
        message: message(),
      })
    ) {
      return;
    }
    const ticket = ++generation;
    const id = repo();
    if (!id) return;
    const draft = snapshot();
    preparing.set(true);
    void flush();
    const response = await service.previewCommit(id, draft, amend);
    if (ticket !== generation || disposed) return;
    preparing.set(false);
    if (!response.ok) {
      show(id, failure(response.error));
      return response.error;
    }
    preview.set({ ...response.value, id, mode });
  }

  // 调用前同步移走预览。正常关闭弹层时不能再取消已送往 Rust 的请求。
  async function execute() {
    const target = preview()!;
    executing.set(true);
    preview.set(undefined);
    show(target.id);
    try {
      const result = await service.commit(target.id, target.token);
      if (!disposed) show(target.id, result.ok ? created(result.value, target) : failure(result.error, target));
      return result;
    } finally {
      if (!disposed) executing.set(false);
    }
  }

  function clearSubmitted(id: string) {
    message.set("");
    chosen.set([]);
    local.delete(id);
    flush();
    writes = writes.then(async () => {
      const cleared = await service.clearDraft(id);
      if (!disposed && !cleared.ok) notify(cleared.error);
    });
  }

  function refreshed(id: string): boolean {
    const current = reports().get(id);
    if (!current?.refresh) return false;
    const cleared = !current.review;
    if (cleared) clearSubmitted(id);
    show(id, {
      ...current,
      tone: current.review || current.retryPush ? "warn" : "success",
      refresh: false,
      refreshDetails: undefined,
      title: current.title + " · 已刷新",
    });
    return cleared;
  }

  function reportPushSuccess(
    id: string,
    commitId: string,
    remoteBranch: string,
    published: boolean,
    refreshError: GitError | null,
  ) {
    const shortSha = commitId.slice(0, 7);
    const actionText = published ? "并发布分支至 " : "并推送至 ";
    show(id, {
      tone: refreshError ? "warn" : "success",
      title: `已提交 ${shortSha} ${actionText}${remoteBranch}`,
      details: commitId,
      review: false,
      refresh: !!refreshError,
      refreshDetails: refreshError ? describe(refreshError) : undefined,
      commitId,
    });
  }

  function reportPushFailure(
    id: string,
    commitId: string,
    error: GitError,
    refreshError?: GitError | null,
    needsRefresh = false,
    refreshDetails?: string,
  ) {
    const shortSha = commitId.slice(0, 7);
    show(id, {
      tone: "warn",
      title: `本地提交已创建 (${shortSha})，但推送失败`,
      details: [commitId, `推送失败：${error.reason}`, error.nextStep, error.diagnostics].filter(Boolean).join("\n"),
      review: false,
      refresh: needsRefresh || !!refreshError,
      refreshDetails: refreshError ? describe(refreshError) : refreshDetails,
      retryPush: true,
      commitId,
    });
  }

  cleanup(() => {
    disposed = true;
    cancel();
    void flush();
  });

  return {
    message, chosen, chosenSet, cancel, prepare, preview, preparing, executing, restore, flush,
    report, blocked, execute, refreshed, clearSubmitted,
    reportPushSuccess, reportPushFailure,
    dismiss: () => show(repo()),
    forget(id: string) { local.delete(id); show(id); },
    setMessage: (text: string) => edit(text, chosen()),
    setSelection: (paths: string[]) => edit(message(), paths),
  };
}
