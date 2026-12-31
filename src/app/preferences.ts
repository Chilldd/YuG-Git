import { colorScheme, computed, effect, setColorScheme, signal, Storage, untracked } from "nsh";
import { titleBar } from "nsh/desktop";
import { windowSize } from "nsh";
import { applyTheme, clampDiffFontSize, diffFontRange, diffLineHeightFor, dim, themeModes, type ThemeId } from "../design/theme";

export type ThemePreference = "system" | ThemeId;
/** 旧代码仍以 Appearance 引用主题偏好。 */
export type Appearance = ThemePreference;

export function resolveThemePreference(theme: ThemePreference, scheme: "light" | "dark"): ThemeId {
  if (theme === "system") return scheme === "dark" ? "dark" : "white";
  return theme;
}

export interface UiPreferences {
  theme: ThemePreference;
  sidebarCollapsed: boolean;
  left: number;
  log: number;
  wrap: boolean;
  split: boolean;
  tree: boolean;
  historyTree: boolean;
  codeFontSize: number;
  editorExecutable?: string;
  editorKind?: "generic" | "vscode" | "rider";
  terminalExecutable?: string;
}

function pickUiPreferences(raw: unknown): Partial<UiPreferences> {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const next: Partial<UiPreferences> = {};
  if (record.theme === "system" || record.theme === "white" || record.theme === "dark") {
    next.theme = record.theme;
  } else if (record.theme === "light" || record.theme === "warm") {
    // 统一收口到黑白主题，旧版浅色与暖色平滑迁移为白色主题。
    next.theme = "white";
  }
  if (typeof record.sidebarCollapsed === "boolean") next.sidebarCollapsed = record.sidebarCollapsed;
  if (typeof record.left === "number" && Number.isFinite(record.left)) next.left = record.left;
  if (typeof record.log === "number" && Number.isFinite(record.log)) next.log = record.log;
  if (typeof record.wrap === "boolean") next.wrap = record.wrap;
  if (typeof record.split === "boolean") next.split = record.split;
  if (typeof record.tree === "boolean") next.tree = record.tree;
  if (typeof record.historyTree === "boolean") next.historyTree = record.historyTree;
  if (typeof record.codeFontSize === "number" && Number.isFinite(record.codeFontSize)) {
    next.codeFontSize = clampDiffFontSize(record.codeFontSize);
  }
  if (typeof record.editorExecutable === "string") next.editorExecutable = record.editorExecutable;
  if (typeof record.terminalExecutable === "string") next.terminalExecutable = record.terminalExecutable;
  if (record.editorKind === "generic" || record.editorKind === "vscode" || record.editorKind === "rider") next.editorKind = record.editorKind;
  return next;
}

const PREF_SAVE_DEBOUNCE_MS = 200;

export function createPreferences(options: {
  isDisposed: () => boolean;
  onStatus: (text: string) => void;
}) {
  const pref = signal<UiPreferences>({
    theme: "system",
    sidebarCollapsed: false,
    left: dim.left,
    log: dim.log,
    wrap: false,
    split: true,
    tree: false,
    historyTree: true,
    codeFontSize: diffFontRange.default,
  });
  const dragged = signal<number>();
  const measured = signal<number>();
  const minLeft = computed(() => 220 + Math.max(0, titleBar().left));
  const maxLeft = computed(() => Math.max(minLeft(), Math.min(520, windowSize().width * 0.45)));
  const left = computed(() =>
    Math.round(Math.max(minLeft(), Math.min(dragged() ?? pref().left, maxLeft()))),
  );
  const maxLog = computed(() => Math.max(140, (windowSize().height - 100) * 0.62));
  const log = computed(() => Math.round(Math.max(140, Math.min(pref().log, maxLog()))));
  const codeFontSize = computed(() => clampDiffFontSize(pref().codeFontSize));
  const codeLineHeight = computed(() => diffLineHeightFor(codeFontSize()));

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingPayload: string | undefined;
  let writeQueue = Promise.resolve();
  let writeQueued = false;
  let loadingInitial = false;
  let editsBeforeLoad: Partial<UiPreferences> = {};

  function scheduleSave(next: UiPreferences) {
    pendingPayload = JSON.stringify(next);
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void flushSave();
    }, PREF_SAVE_DEBOUNCE_MS);
  }

  function flushSave(): Promise<void> {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    if (pendingPayload === undefined || writeQueued) return writeQueue;
    writeQueued = true;
    writeQueue = writeQueue.then(async () => {
      try {
        while (pendingPayload !== undefined) {
          const payload = pendingPayload;
          pendingPayload = undefined;
          try {
            await Storage.setItem("preferences", payload);
          } catch {
            if (!options.isDisposed()) options.onStatus("偏好保存失败");
          }
        }
      } finally {
        writeQueued = false;
      }
    });
    return writeQueue;
  }

  function save(change: Partial<UiPreferences>) {
    const prev = pref();
    const normalized: Partial<UiPreferences> =
      change.codeFontSize !== undefined
        ? { ...change, codeFontSize: clampDiffFontSize(change.codeFontSize) }
        : change;
    const next = { ...prev, ...normalized };
    if (
      next.theme === prev.theme &&
      next.sidebarCollapsed === prev.sidebarCollapsed &&
      next.left === prev.left &&
      next.log === prev.log &&
      next.wrap === prev.wrap &&
      next.split === prev.split &&
      next.tree === prev.tree &&
      next.historyTree === prev.historyTree &&
      next.codeFontSize === prev.codeFontSize &&
      next.editorExecutable === prev.editorExecutable &&
      next.terminalExecutable === prev.terminalExecutable &&
      next.editorKind === prev.editorKind
    ) {
      return;
    }
    pref.set(next);
    if (loadingInitial) {
      editsBeforeLoad = { ...editsBeforeLoad, ...normalized };
      return;
    }
    scheduleSave(next);
  }

  function setCodeFontSize(size: number) {
    save({ codeFontSize: clampDiffFontSize(size) });
  }

  function adjustCodeFontSize(delta: number) {
    save({ codeFontSize: clampDiffFontSize(codeFontSize() + delta) });
  }

  function resetCodeFontSize() {
    save({ codeFontSize: diffFontRange.default });
  }

  const theme = computed(() => pref().theme);
  effect(() => {
    const preference = theme();
    if (preference === "system") {
      const resolved = resolveThemePreference(preference, colorScheme());
      untracked(() => {
        setColorScheme("system");
        applyTheme(resolved);
      });
      return;
    }
    untracked(() => {
      setColorScheme(themeModes[preference]);
      applyTheme(preference);
    });
  });

  function load() {
    loadingInitial = true;
    // 仅恢复界面偏好，忽略旧版 preferences 中的置顶与提交模式字段。
    Storage.getItem("preferences")
      .then((value) => {
        loadingInitial = false;
        const earlyEdits = editsBeforeLoad;
        editsBeforeLoad = {};
        const hadEarlyEdits = Object.keys(earlyEdits).length > 0;
        if (options.isDisposed()) return;
        if (value) {
          const parsed: unknown = JSON.parse(value);
          const stored = pickUiPreferences(parsed);
          const legacyTheme =
            !!parsed &&
            typeof parsed === "object" &&
            ((parsed as Record<string, unknown>).theme === "light" ||
              (parsed as Record<string, unknown>).theme === "warm");
          const merged: UiPreferences = { ...pref(), ...stored, ...earlyEdits };
          pref.set(merged);
          if (hadEarlyEdits || legacyTheme) {
            scheduleSave(merged);
          }
        } else if (hadEarlyEdits) {
          scheduleSave(pref());
        }
      })
      .catch(() => {
        loadingInitial = false;
        const hadEarlyEdits = Object.keys(editsBeforeLoad).length > 0;
        editsBeforeLoad = {};
        if (!options.isDisposed()) {
          if (hadEarlyEdits) scheduleSave(pref());
          options.onStatus("偏好读取失败");
        }
      });
  }

  return {
    pref,
    dragged,
    measured,
    minLeft,
    maxLeft,
    left,
    maxLog,
    log,
    codeFontSize,
    codeLineHeight,
    setCodeFontSize,
    adjustCodeFontSize,
    resetCodeFontSize,
    save,
    flushSave,
    load,
  };
}
