import { cleanup, computed, signal } from "nsh";
import type { Draft, Preview, Receipt } from "../contracts/commit";
import type { GitError, GitService } from "../contracts/git";

type Report = {
  title: string;
  details: string;
  review: boolean;
  refresh: boolean;
  refreshDetails?: string;
};

function describe(error: GitError) {
  return [error.reason, error.nextStep, error.diagnostics, ...error.affectedPaths].filter(Boolean).join("\n");
}

function previewDetails(p: Preview) {
  return [p.root, p.branch, p.message, ...p.files.map(f => f.originalPath ? f.originalPath + " → " + f.path : f.path)];
}

function created(c: Receipt, target: Preview): Report {
  const matched = c.verification === "matched";
  const summary = matched ? "内容一致" : c.verification === "mismatched" ? "与预览不一致" : "无法核对内容";
  return {
    title: "已提交 " + c.commitId.slice(0, 7) + " · " + summary,
    details: [
      c.commitId,
      ...(!matched ? previewDetails(target) : []),
      ...c.differences.map(d => d.path + "　预期 " + (d.expected || "无") + "　实际 " + (d.actual || "无")),
      c.verificationError && describe(c.verificationError),
    ].filter(Boolean).join("\n"),
    review: !matched, refresh: !c.overview,
    refreshDetails: c.refreshError ? describe(c.refreshError) : undefined,
  };
}

function failure(e: GitError, p?: Preview): Report {
  const unknown = !!p && ["commitResultUnknown", "communication", "unknown"].includes(e.kind);
  const changed = e.kind === "versionChanged";
  const target = p && unknown ? previewDetails(p) : [];
  return {
    title: unknown ? "提交结果未知，请核对历史、暂存区和工作区" :
      changed ? "版本已变化，请重新预览" : e.operation + "失败",
    details: [...target, describe(unknown && e.kind === "communication" ? { ...e, nextStep: "连接中断，无法判断提交是否创建。核对前请勿再次提交。" } : e)].join("\n"),
    review: unknown, refresh: false,
  };
}

export function createCommit(service: GitService, repo: () => string, notify: (error: GitError) => void) {
  const message = signal("");
  const chosen = signal<string[]>([]);
  const preview = signal<(Preview & { id: string })>();
  const preparing = signal(false);
  const reports = signal(new Map<string, Report>());
  const report = computed(() => reports().get(repo()));
  function show(id: string, value?: Report) {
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
    cancel();
    message.set(text);
    chosen.set(paths);
    if (service.capabilities.demoControls) return;
    const id = repo();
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

  async function prepare() {
    if (blocked() || preparing() || preview() || !chosen().length || !message().trim()) return;
    const ticket = ++generation;
    const id = repo();
    const draft = snapshot();
    preparing.set(true);
    void flush();
    const response = await service.previewCommit(id, draft);
    if (ticket !== generation || disposed) return;
    preparing.set(false);
    if (!response.ok) {
      show(id, failure(response.error));
      return response.error;
    }
    preview.set({ ...response.value, id });
  }

  // 调用前同步移走预览。正常关闭弹层时不能再取消已送往 Rust 的请求。
  async function execute() {
    const target = preview()!;
    preview.set(undefined);
    show(target.id);
    const result = await service.commit(target.id, target.token);
    if (!disposed) show(target.id, result.ok ? created(result.value, target) : failure(result.error, target));
    return result;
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

  function refreshed(id: string) {
    const current = reports().get(id);
    if (!current?.refresh) return;
    if (!current.review) clearSubmitted(id);
    show(id, { ...current, refresh: false, refreshDetails: undefined, title: current.title + " · 已刷新" });
  }

  cleanup(() => {
    disposed = true;
    cancel();
    void flush();
  });

  return {
    message, chosen, cancel, prepare, preview, preparing, restore, flush,
    report, blocked, execute, refreshed, clearSubmitted,
    dismiss: () => show(repo()),
    forget(id: string) { local.delete(id); show(id); },
    setMessage: (text: string) => edit(text, chosen()),
    setSelection: (paths: string[]) => edit(message(), paths),
  };
}
