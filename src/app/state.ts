import { signal, computed, cleanup, effect, Storage, setColorScheme, windowSize, Clipboard } from "nsh";
import {
  pathOf,
  type GitService,
  type Action,
  type Workspace,
  type Mode,
  type RepositoryEntry,
} from "../contracts/git";
import { errorMessage } from "../contracts/result";
import { dim } from "../design/theme";
type Appearance = "system" | "dark" | "light";
export function createState(service: GitService) {
  const repos = signal<RepositoryEntry[]>([]);
  const repo = signal(""),
    data = signal<Workspace>(),
    history = signal(false);
  const status = signal("就绪"),
    busy = signal(""),
    loading = signal(true);
  const empty = signal(false),
    blocked = signal(false),
    conflict = signal(false),
    raw = signal(false);
  const popup = signal(""),
    confirm = signal<{ message: string; action: Action }>();
  const selections = new Map<string, string[]>();
  const chosen = signal<string[]>([]),
    selected = signal(""),
    draft = signal(""),
    drafts = new Map<string, string>();
  const files = computed(() => (empty() ? [] : (data()?.files ?? [])));
  const file = computed(() => files().find((f) => pathOf(f) === selected()) ?? files()[0]);
  const pref = signal({
    theme: "system" as Appearance,
    left: dim.left,
    log: dim.log,
    wrap: false,
    split: true,
    tree: false,
    historyTree: true,
    mode: "commit" as Mode,
    pins: [] as string[],
  });
  const dragged = signal<number>(),
    measured = signal<number>();
  const maxLeft = computed(() => Math.max(230, Math.min(520, windowSize().width * 0.45)));
  const left = computed(() => Math.round(Math.max(230, Math.min(dragged() ?? pref().left, maxLeft()))));
  const maxLog = computed(() => Math.max(140, (windowSize().height - 100) * 0.62));
  const log = computed(() => Math.round(Math.max(140, Math.min(pref().log, maxLog()))));
  function save(change: Partial<ReturnType<typeof pref>>) {
    pref.set({ ...pref(), ...change });
    Storage.setItem("preferences", JSON.stringify(pref())).catch(() => status.set("偏好保存失败"));
  }
  const theme = computed(() => pref().theme);
  effect(() => setColorScheme(theme()));
  let version = 0,
    disposed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  function later(fn: () => void, ms: number) {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  }
  cleanup(() => {
    disposed = true;
    version++;
    for (const timer of timers) clearTimeout(timer);
  });
  let storedPins = false;
  Storage.getItem("preferences")
    .then((value) => {
      if (value && !disposed) {
        const saved = JSON.parse(value);
        if (Array.isArray(saved.pins)) storedPins = true;
        pref.set({ ...pref(), ...saved });
      }
    })
    .catch(() => status.set("偏好读取失败"));
  function applyRepositoryDefaults(list: RepositoryEntry[]) {
    if (storedPins) return;
    pref.update((value) => ({
      ...value,
      pins: list.filter((entry) => entry.pinned).map((entry) => entry.id),
    }));
  }
  function reset() {
    empty.set(false);
    conflict.set(false);
    blocked.set(false);
    raw.set(false);
    confirm.set(undefined);
    popup.set("");
  }
  async function load(id: string) {
    if (!id) return;
    const ticket = ++version;
    if (data()) selections.set(repo(), chosen());
    drafts.set(repo(), draft());
    draft.set(drafts.get(id) ?? "");
    repo.set(id);
    loading.set(true);
    reset();
    selected.set("");
    data.set(undefined);
    try {
      const result = await service.read(id);
      if (ticket !== version) return;
      if (!result.ok) {
        status.set(errorMessage(result.error));
        loading.set(false);
        return;
      }
      const next = result.value;
      data.set(next);
      const previous = selections.get(id);
      chosen.set(
        next.files.filter((f) => (previous ? previous.includes(pathOf(f)) : f.checked)).map(pathOf),
      );
      status.set("就绪");
      loading.set(false);
    } catch (e) {
      if (ticket === version) {
        status.set(String(e));
        loading.set(false);
      }
    }
  }
  async function bootstrap() {
    const initialized = await service.initialize();
    if (disposed) return;
    if (!initialized.ok) {
      status.set(errorMessage(initialized.error));
      loading.set(false);
      return;
    }
    const listed = await service.repositories();
    if (disposed) return;
    if (!listed.ok) {
      status.set(errorMessage(listed.error));
      loading.set(false);
      return;
    }
    repos.set(listed.value);
    applyRepositoryDefaults(listed.value);
    if (!listed.value.length) {
      status.set("尚未打开仓库");
      loading.set(false);
      return;
    }
    await load(listed.value[0].id);
  }
  function switchRepo(id: string) {
    popup.set("");
    if (busy()) return;
    if (id === repo()) {
      if (loading()) void load(id);
      return;
    }
    const ticket = ++version;
    loading.set(true);
    reset();
    later(() => {
      if (ticket === version) void load(id);
    }, 320);
  }
  void bootstrap();
  function run(action: Action) {
    if (busy() || loading() || !data()) return;
    popup.set("");
    confirm.set(undefined);
    if ((conflict() || blocked()) && action.kind !== "discard") {
      blocked.set(true);
      return;
    }
    const id = repo();
    const conflictPath = files()[0] ? pathOf(files()[0]) : "";
    const names = {
      pull: "拉取",
      push: "推送",
      commit: action.kind === "commit" && action.mode === "push" ? "提交并推送" : "提交",
      discard: "撤销改动",
      create: "创建分支",
      switch: "切换分支",
      delete: "删除分支",
      merge: "合并",
      update: "更新并合入",
    };
    const title = names[action.kind];
    busy.set(action.kind);
    status.set("正在" + title + "…");
    later(
      async () => {
        try {
          const result = await service.execute(id, action);
          if (disposed || repo() !== id) return;
          if (!result.ok) {
            status.set(errorMessage(result.error));
            return;
          }
          const next = result.value;
          data.set(next);
          chosen.update((list) => list.filter((p) => next.files.some((f) => pathOf(f) === p)));
          if (action.kind === "commit") draft.set("");
          if (action.kind === "discard" && action.path === conflictPath) conflict.set(false);
          status.set(title + "成功 · " + next.branch);
        } catch (e) {
          if (!disposed) status.set(e instanceof Error ? e.message : String(e));
        } finally {
          if (!disposed) busy.set("");
        }
      },
      action.kind === "pull" || action.kind === "push" ? 650 : 180,
    );
  }
  function submit(mode = pref().mode) {
    if (busy() || history() || loading() || empty() || confirm() || popup()) return;
    const action: Action = { kind: "commit", mode, paths: chosen(), message: draft().trim() };
    if (mode === "amend") confirm.set({ message: "追加会改写最近一次提交，确定继续吗？", action });
    else run(action);
  }
  async function copy(value: string) {
    try {
      const result = await Clipboard.writeText(value);
      status.set(result === "failed" ? "复制失败" : "已复制 · " + value);
    } catch {
      status.set("剪贴板不可用");
    }
  }
  return {
    maxLeft,
    maxLog,
    dragged,
    measured,
    repo,
    repos,
    data,
    history,
    status,
    busy,
    loading,
    empty,
    blocked,
    conflict,
    raw,
    popup,
    confirm,
    chosen,
    selected,
    draft,
    files,
    file,
    pref,
    left,
    log,
    save,
    reset,
    switchRepo,
    load,
    run,
    submit,
    copy,
  };
}
export type State = ReturnType<typeof createState>;
