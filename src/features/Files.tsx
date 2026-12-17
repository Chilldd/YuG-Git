import { Motion, feedback } from "../ui/motion";
import { computed, signal, Scroll, Text, View, type JSX } from "nsh";
import { Menu } from "nsh/desktop";
import { pathOf, splitGitPath, type Change, type FileStatus, type StatusCode } from "../contracts/git";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, font, monoFont, row, fill, dim } from "../design/theme";
import {
  ActiveBar,
  Check,
  Icon,
  Btn,
  PanelHeader,
  Search,
  StatusCodeMark,
} from "../ui/controls";

const statusGlyph: Record<StatusCode, string> = {
  unchanged: "·",
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typeChanged: "T",
  unmerged: "U",
  untracked: "?",
};

const statusCodeName: Record<StatusCode, string> = {
  unchanged: "无改动",
  modified: "已修改",
  added: "已新增",
  deleted: "已删除",
  renamed: "已重命名",
  copied: "已复制",
  typeChanged: "类型变更",
  unmerged: "冲突",
  untracked: "未跟踪",
};

function hasChange(code: StatusCode | null): code is Exclude<StatusCode, "unchanged"> {
  return !!code && code !== "unchanged";
}

function fileStatusDisplay(file: FileStatus): {
  label: string;
  tone: "accent" | "add" | "del" | "neutral";
  summary: string;
} {
  const { state } = file;
  if (state.kind === "untracked") {
    return {
      label: "U",
      tone: file.eligibility.allowed ? "add" : "del",
      summary: "未跟踪的新文件",
    };
  }
  if (state.kind === "unmerged") {
    return { label: "!", tone: "del", summary: "存在合并冲突" };
  }

  const idxChanged = hasChange(state.index);
  const wtChanged = hasChange(state.worktree);
  let label = "M";
  let summary = "已修改";

  if (idxChanged && wtChanged) {
    label = statusGlyph[state.index!] + statusGlyph[state.worktree!];
    summary = `暂存区${statusCodeName[state.index!]}，工作区${statusCodeName[state.worktree!]}`;
  } else if (idxChanged) {
    label = statusGlyph[state.index!];
    summary = `已暂存（${statusCodeName[state.index!]}）`;
  } else if (wtChanged) {
    label = statusGlyph[state.worktree!];
    summary = `工作区${statusCodeName[state.worktree!]}`;
  }

  let tone: "accent" | "add" | "del" | "neutral" = "accent";
  if (!file.eligibility.allowed) tone = "del";
  else if (state.index === "added") tone = "add";
  else if (state.index === "deleted" || state.worktree === "deleted") tone = "del";

  return { label, tone, summary };
}

const TREE_BASE_PAD = 8;
const TREE_INDENT_STEP = 14;
const TREE_ROW_HEIGHT = 28;

type TreeDirNode<T> = {
  key: string;
  name: string;
  dirs: Map<string, TreeDirNode<T>>;
  files: { key: string; name: string; item: T }[];
};

type CompactDirNode<T> = {
  key: string;
  name: string;
  dirs: CompactDirNode<T>[];
  files: { key: string; name: string; item: T }[];
};

type TreeRow<T> =
  | { kind: "dir"; key: string; name: string; depth: number; collapsed: boolean }
  | { kind: "file"; key: string; name: string; depth: number; item: T };

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

function compactDir<T>(node: TreeDirNode<T>, isRoot: boolean): CompactDirNode<T> {
  const dirs = [...node.dirs.values()]
    .map((child) => compactDir(child, false))
    .sort((a, b) => compareNames(a.name, b.name));
  const files = [...node.files].sort((a, b) => compareNames(a.name, b.name));

  if (!isRoot && files.length === 0 && dirs.length === 1) {
    const only = dirs[0]!;
    return {
      key: only.key,
      name: `${node.name}/${only.name}`,
      dirs: only.dirs,
      files: only.files,
    };
  }

  return { key: node.key, name: node.name, dirs, files };
}

function buildFileTree<T>(items: T[], getPath: (item: T) => string): CompactDirNode<T> {
  const root: TreeDirNode<T> = { key: "", name: "", dirs: new Map(), files: [] };

  for (const item of items) {
    const fullPath = getPath(item);
    const parts = fullPath.split("/").filter(Boolean);
    if (parts.length <= 1) {
      root.files.push({ key: fullPath, name: parts[0] ?? fullPath, item });
      continue;
    }

    let cursor = root;
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      prefix = prefix ? `${prefix}/${seg}` : seg;
      let next = cursor.dirs.get(seg);
      if (!next) {
        next = { key: prefix, name: seg, dirs: new Map(), files: [] };
        cursor.dirs.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push({ key: fullPath, name: parts[parts.length - 1]!, item });
  }

  return compactDir(root, true);
}

function flattenFileTree<T>(root: CompactDirNode<T>, collapsed: string[]): TreeRow<T>[] {
  const rows: TreeRow<T>[] = [];

  function walk(node: CompactDirNode<T>, depth: number) {
    for (const dir of node.dirs) {
      const isCollapsed = collapsed.includes(dir.key);
      rows.push({ kind: "dir", key: dir.key, name: dir.name, depth, collapsed: isCollapsed });
      if (!isCollapsed) walk(dir, depth + 1);
    }
    for (const file of node.files) {
      rows.push({ kind: "file", key: file.key, name: file.name, depth, item: file.item });
    }
  }

  walk(root, 0);
  return rows;
}

function TreeGuides(p: { depth: number }) {
  if (p.depth <= 0) return null;
  const levels = Array.from({ length: p.depth }, (_, i) => i);
  return (
    <>
      {levels.map((level) => (
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: TREE_BASE_PAD + level * TREE_INDENT_STEP + 5,
            width: 1,
            backgroundColor: c().line,
          }}
        />
      ))}
    </>
  );
}

function fileListMotion(p: { bodyKey?: string; bodyDirection?: number }, tree: () => boolean) {
  const key = computed(() => (p.bodyKey ?? "") + (tree() ? ":tree" : ":flat"));
  let previous = p.bodyKey;
  const direction = computed(() => {
    void key();
    const changed = previous !== p.bodyKey;
    previous = p.bodyKey;
    return changed ? p.bodyDirection : 0;
  });
  return { key, direction };
}

// 只有在同一份可见列表内切换文件才滚动数字，筛选和折叠仅淡化。
function fileCounterDirection(files: () => readonly unknown[], index: () => number) {
  let previous = files();
  let position = index();
  return computed(() => {
    const current = files();
    const next = index();
    const direction = current === previous && position >= 0 && next >= 0 ? Math.sign(next - position) : 0;
    previous = current;
    position = next;
    return direction;
  });
}

function formatVisibleCounter(activeIndex: number, visibleCount: number, totalCount: number): string {
  if (totalCount === 0) return "0/0";
  if (visibleCount === 0) return `0/0 · 共 ${totalCount}`;
  const base = activeIndex >= 0 ? `${activeIndex + 1}/${visibleCount}` : `–/${visibleCount}`;
  return visibleCount !== totalCount ? `${base} · 共 ${totalCount}` : base;
}

function EmptyListHint(p: { label: string }) {
  return (
    <View style={{ alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingVertical: 32, gap: 10 }}>
      <View style={{ width: 20, height: 1, backgroundColor: c().lineStrong }} />
      <Text style={{ ...font(12.5, c().ink3), textAlign: "center" }}>{p.label}</Text>
    </View>
  );
}

function TreeDirRow(p: {
  dirKey: string;
  name: string;
  depth: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <View
      testID={"treeDir-" + p.dirKey}
      role="button"
      focusable
      onPress={p.onToggle}
      style={{
        ...row,
        height: TREE_ROW_HEIGHT,
        marginHorizontal: 8,
        paddingLeft: TREE_BASE_PAD + p.depth * TREE_INDENT_STEP,
        paddingRight: 10,
        borderRadius: 6,
        borderCurve: "continuous",
        gap: 6,
        cursor: "pointer",
        ...feedback("row"),
      }}
      hoverStyle={{ backgroundColor: c().hover }}
      focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
    >
      <TreeGuides depth={p.depth} />
      <Icon name="down" size={11} color={c().ink3} rotate={p.collapsed} />
      <Icon name="folder" size={13} color={c().ink3} />
      <Text style={{ ...monoFont(12, c().ink3), numberOfLines: 1, flex: 1 }}>{p.name}</Text>
    </View>
  );
}

export function Files(p: {
  s: State;
  items: Change[];
  active?: Change;
  select: (f: Change) => void;
  readOnly?: boolean;
  bodyKey?: string;
  bodyDirection?: number;
  footer?: JSX.Element | null;
}) {
  const s = p.s,
    search = signal(false),
    q = signal(""),
    collapsed = signal<string[]>([]);
  const tree = computed(() => (p.readOnly ? s.pref().historyTree : s.pref().tree));
  const filtered = computed(() => p.items.filter((f) => pathOf(f).toLowerCase().includes(q().toLowerCase())));
  const treeRows = computed(() => flattenFileTree(buildFileTree(filtered(), pathOf), collapsed()));
  const visibleFiles = computed(() =>
    tree()
      ? treeRows()
          .filter((item): item is Extract<TreeRow<Change>, { kind: "file" }> => item.kind === "file")
          .map((item) => item.item)
      : filtered(),
  );
  const activeVisibleIndex = computed(() =>
    p.active ? visibleFiles().findIndex((item) => pathOf(item) === pathOf(p.active!)) : -1,
  );
  const counterLabel = computed(() =>
    formatVisibleCounter(activeVisibleIndex(), visibleFiles().length, p.items.length),
  );
  const counterDirection = fileCounterDirection(visibleFiles, activeVisibleIndex);
  const body = fileListMotion(p, tree);

  function entry(f: Change, depth = 0) {
    const path = pathOf(f),
      on = () => s.chosen().includes(path),
      active = () => p.active === f;
    const conflict = () => !p.readOnly && s.conflict() && f === p.items[0];
    const badgeTone = () => (conflict() || f.status === "D" ? "del" : f.status === "A" ? "add" : "accent");

    return (
      <View
        style={{
          ...row,
          opacity: s.busy() === "commit" && on() && !p.readOnly ? 0.45 : 1,
          height: tree() ? TREE_ROW_HEIGHT : 52,
          marginHorizontal: 8,
          marginBottom: tree() ? 0 : 2,
          paddingLeft: tree() ? TREE_BASE_PAD + depth * TREE_INDENT_STEP + (p.readOnly ? 6 : 0) : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 8,
          backgroundColor: active() ? c().selected : "transparent",
          ...feedback("row"),
        }}
        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
        onContextMenu={(e) =>
          void Menu.popup(
            [
              { label: t("copy"), onSelect: () => void s.copy(path) },
              !p.readOnly && s.capabilities.discard ? { type: "separator" as const } : null,
              !p.readOnly && s.capabilities.discard
                ? {
                    label: "撤销改动",
                    destructive: true,
                    disabled: !!s.busy(),
                    onSelect: () => s.requestDiscard(path),
                  }
                : null,
            ],
            e.pagePosition,
          )
        }
      >
        {tree() ? <TreeGuides depth={depth} /> : null}
        {active() ? <ActiveBar inset={tree() ? 6 : 11} /> : null}
        {!p.readOnly ? (
          <Check
            label={"勾选 " + f.name}
            on={on()}
            toggle={() =>
              s.chosen.update((list) => (on() ? list.filter((v) => v !== path) : [...list, path]))
            }
          />
        ) : null}
        <View
          testID={"file-" + f.name}
          role="button"
          focusable
          onPress={() => {
            if (p.active === f) return;
            p.select(f);
          }}
          tooltip={f.originalPath ? f.originalPath + " → " + path : path}
          style={{ ...row, ...fill, height: "100%", gap: 8, cursor: "pointer" }}
          focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
        >
          <View style={{ ...fill, gap: 2, justifyContent: "center" }}>
            <Text
              style={{
                ...monoFont(13, c().ink),
                fontWeight: active() ? 600 : 500,
                numberOfLines: 1,
              }}
            >
              {f.name}
            </Text>
            {!tree() && (f.originalPath || f.dir) ? (
              <Text style={{ ...monoFont(11, c().ink3), opacity: 0.82, numberOfLines: 1 }}>
                {f.originalPath ? f.originalPath + " → " + path : f.dir}
              </Text>
            ) : null}
          </View>
          <StatusCodeMark label={conflict() ? "!" : f.status} tone={badgeTone()} emphasize={conflict()} />
        </View>
      </View>
    );
  }

  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 8 }}>
        {!p.readOnly ? (
          <Check
            label="全选"
            on={!!p.items.length && s.chosen().length === p.items.length}
            partial={s.chosen().length > 0 && s.chosen().length < p.items.length}
            toggle={() => s.chosen.set(s.chosen().length === p.items.length ? [] : p.items.map(pathOf))}
          />
        ) : null}
        <View style={{ ...row, ...fill, gap: 7 }}>
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
            改动文件
          </Text>
          <Motion
            scene="label"
            value={counterLabel()}
            direction={counterDirection()}
            style={{ flexShrink: 1, minWidth: 0 }}
          >
            <Text
              testID="fileCounter"
              style={{ ...monoFont(11.5, c().ink3), lineHeight: 15, fontWeight: 500, numberOfLines: 1 }}
            >
              {counterLabel()}
            </Text>
          </Motion>
        </View>
        <View style={{ ...row, gap: 2 }}>
          <Btn
            tip="切换目录树 / 扁平列表"
            icon="tree"
            selected={tree()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => s.save(p.readOnly ? { historyTree: !tree() } : { tree: !tree() })}
          />
          <Btn
            tip="按文件名过滤"
            icon="search"
            selected={search()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => {
              search.set(!search());
              q.set("");
            }}
          />
        </View>
      </PanelHeader>
      {search() ? (
        <Motion scene="reveal" style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} />
        </Motion>
      ) : null}
      <Motion scene="list" value={body.key()} direction={body.direction()} style={fill}>
        <View style={fill}>
          <Scroll style={{ ...fill, paddingTop: 6, paddingBottom: 8 }}>
            {!filtered().length ? (
              <EmptyListHint label={p.items.length ? "未匹配到相关文件" : p.readOnly ? "暂无文件" : "工作区干净"} />
            ) : null}
            {tree()
              ? treeRows().map((item) =>
                  item.kind === "dir" ? (
                    <TreeDirRow
                      dirKey={item.key}
                      name={item.name}
                      depth={item.depth}
                      collapsed={item.collapsed}
                      onToggle={() =>
                        collapsed.update((list) =>
                          list.includes(item.key) ? list.filter((d) => d !== item.key) : [...list, item.key],
                        )
                      }
                    />
                  ) : (
                    entry(item.item, item.depth)
                  ),
                )
              : filtered().map((f) => entry(f, 0))}
          </Scroll>
          {p.footer ?? null}
        </View>
      </Motion>
    </View>
  );
}

export function OverviewFiles(p: {
  s: State;
  items: FileStatus[];
  active?: FileStatus;
  select: (f: FileStatus) => void;
  bodyKey?: string;
  bodyDirection?: number;
  footer?: JSX.Element | null;
}) {
  const s = p.s;
  const search = signal(false);
  const q = signal("");
  const collapsed = signal<string[]>([]);
  const tree = computed(() => s.pref().tree);
  const filtered = computed(() => {
    const query = q().trim().toLowerCase();
    if (!query) return p.items;
    return p.items.filter(
      (f) =>
        f.path.toLowerCase().includes(query) ||
        (f.originalPath?.toLowerCase().includes(query) ?? false),
    );
  });
  const treeRows = computed(() =>
    flattenFileTree(
      buildFileTree(filtered(), (f) => f.path),
      collapsed(),
    ),
  );
  const visibleFiles = computed(() =>
    tree()
      ? treeRows()
          .filter((item): item is Extract<TreeRow<FileStatus>, { kind: "file" }> => item.kind === "file")
          .map((item) => item.item)
      : filtered(),
  );
  const activeVisibleIndex = computed(() =>
    p.active ? visibleFiles().findIndex((item) => item.path === p.active!.path) : -1,
  );
  const counterLabel = computed(() =>
    formatVisibleCounter(activeVisibleIndex(), visibleFiles().length, p.items.length),
  );
  const counterDirection = fileCounterDirection(visibleFiles, activeVisibleIndex);
  const committable = computed(() => p.items.filter((f) => f.eligibility.allowed));
  const body = fileListMotion(p, tree);

  function entry(f: FileStatus, depth = 0) {
    const display = splitGitPath(f.path);
    const status = fileStatusDisplay(f);
    const on = () => s.chosen().includes(f.path);
    const active = () => p.active?.path === f.path;
    const subtitle = f.originalPath ? `${f.originalPath} → ${f.path}` : display.dir || "根目录";
    const tooltip = f.eligibility.reasonMessage
      ? `${f.path} · ${status.summary} · ${f.eligibility.reasonMessage}`
      : `${f.path} · ${status.summary}`;

    return (
      <View
        style={{
          ...row,
          height: tree() ? TREE_ROW_HEIGHT : 52,
          marginHorizontal: 8,
          marginBottom: tree() ? 0 : 2,
          paddingLeft: tree() ? TREE_BASE_PAD + depth * TREE_INDENT_STEP : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 8,
          backgroundColor: active() ? c().selected : "transparent",
          ...feedback("row"),
        }}
        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
        onContextMenu={(e) => {
          const blocked = s.discardBlockReason(f);
          void Menu.popup(
            [
              { label: t("copy"), onSelect: () => void s.copy(f.path) },
              s.capabilities.discard ? { type: "separator" as const } : null,
              s.capabilities.discard
                ? {
                    label: "撤销改动",
                    destructive: true,
                    disabled: !!blocked || !!s.busy(),
                    onSelect: () => s.requestDiscard(f.path),
                  }
                : null,
            ],
            e.pagePosition,
          );
        }}
      >
        {tree() ? <TreeGuides depth={depth} /> : null}
        {active() ? <ActiveBar inset={tree() ? 6 : 11} /> : null}
        <Check
          label={"勾选 " + f.path}
          on={on()}
          disabled={!f.eligibility.allowed || !!s.busy() || !!s.submission.report()?.refresh}
          tip={f.eligibility.reasonMessage ?? undefined}
          toggle={() =>
            s.submission.setSelection(on() ? s.chosen().filter((v) => v !== f.path) : [...s.chosen(), f.path])
          }
        />
        <View
          testID={"overviewFile-" + f.path}
          role="button"
          focusable
          onPress={() => {
            if (p.active?.path === f.path) return;
            p.select(f);
          }}
          tooltip={tooltip}
          style={{ ...row, ...fill, height: "100%", gap: 8, cursor: "pointer" }}
          focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
        >
          <View style={{ ...fill, gap: 2, justifyContent: "center" }}>
            <Text
              style={{
                ...monoFont(13, c().ink),
                fontWeight: active() ? 600 : 500,
                numberOfLines: 1,
              }}
            >
              {display.name}
            </Text>
            {!tree() && subtitle ? (
              <Text style={{ ...monoFont(11, c().ink3), opacity: 0.82, numberOfLines: 1 }}>{subtitle}</Text>
            ) : null}
          </View>
          <StatusCodeMark label={status.label} tone={status.tone} emphasize={f.state.kind === "unmerged"} />
        </View>
      </View>
    );
  }

  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 8 }}>
        <Check
          label="全选"
          disabled={!committable().length || !!s.busy() || !!s.submission.report()?.refresh}
          on={!!committable().length && s.chosen().length === committable().length}
          partial={s.chosen().length > 0 && s.chosen().length < committable().length}
          toggle={() =>
            s.submission.setSelection(
              s.chosen().length === committable().length ? [] : committable().map((f) => f.path),
            )
          }
        />
        <View style={{ ...row, ...fill, gap: 7 }}>
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
            改动文件
          </Text>
          <Motion
            scene="label"
            value={counterLabel()}
            direction={counterDirection()}
            style={{ flexShrink: 1, minWidth: 0 }}
          >
            <Text
              testID="fileCounter"
              style={{ ...monoFont(11.5, c().ink3), lineHeight: 15, fontWeight: 500, numberOfLines: 1 }}
            >
              {counterLabel()}
            </Text>
          </Motion>
        </View>
        <View style={{ ...row, gap: 2 }}>
          <Btn
            tip="切换目录树 / 扁平列表"
            icon="tree"
            selected={tree()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => s.save({ tree: !tree() })}
          />
          <Btn
            tip="按文件名过滤"
            icon="search"
            selected={search()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => {
              search.set(!search());
              q.set("");
            }}
          />
        </View>
      </PanelHeader>
      {search() ? (
        <Motion scene="reveal" style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} />
        </Motion>
      ) : null}
      <Motion scene="list" value={body.key()} direction={body.direction()} style={fill}>
        <View style={fill}>
          <Scroll style={{ ...fill, paddingTop: 6, paddingBottom: 8 }}>
            {!filtered().length ? (
              <EmptyListHint
                label={p.items.length ? "未匹配到相关文件" : s.overview()?.isClean ? "工作区干净" : "暂无改动数据"}
              />
            ) : null}
            {tree()
              ? treeRows().map((item) =>
                  item.kind === "dir" ? (
                    <TreeDirRow
                      dirKey={item.key}
                      name={item.name}
                      depth={item.depth}
                      collapsed={item.collapsed}
                      onToggle={() =>
                        collapsed.update((list) =>
                          list.includes(item.key) ? list.filter((d) => d !== item.key) : [...list, item.key],
                        )
                      }
                    />
                  ) : (
                    entry(item.item, item.depth)
                  ),
                )
              : filtered().map((f) => entry(f, 0))}
          </Scroll>
          {p.footer ?? null}
        </View>
      </Motion>
    </View>
  );
}
