import { cleanup, signal } from "nsh";
import type { Draft, Preview } from "../contracts/commit";
import type { GitError, GitService } from "../contracts/git";

export function createCommit(service: GitService, repo: () => string, notify: (error: GitError) => void) {
  const message = signal("");
  const chosen = signal<string[]>([]);
  const preview = signal<(Preview & { id: string })>();
  const preparing = signal(false);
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
    if (preparing() || preview() || !chosen().length || !message().trim()) return;
    const ticket = ++generation;
    const id = repo();
    const draft = snapshot();
    preparing.set(true);
    void flush();
    const response = await service.previewCommit(id, draft);
    if (ticket !== generation || disposed) return;
    preparing.set(false);
    if (!response.ok) notify(response.error);
    else preview.set({ ...response.value, id });
  }

  cleanup(() => {
    disposed = true;
    cancel();
    void flush();
  });

  return {
    message, chosen, cancel, prepare, preview, preparing, restore, flush,
    forget: (id: string) => local.delete(id),
    setMessage: (text: string) => edit(text, chosen()),
    setSelection: (paths: string[]) => edit(message(), paths),
  };
}
