import { Collapse, Motion, feedback, indexDirection } from "../ui/motion";
import { computed, signal, Scroll, Text, View, type JSX } from "nsh";
import { Menu } from "nsh/desktop";
import { pathOf, splitGitPath, type Change, type FileStatus, type StatusCode } from "../contracts/git";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, font, monoFont, row, fill, dim, tabular, controlSize } from "../design/theme";
import {
  Check,
  Icon,
  Btn,
  PanelHeader,
  Search,
  SlidingActiveBar,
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
const treeRow = { height: 28, marginBottom: 0 };
const flatRow = { height: 52, marginBottom: 2 };
const VIRTUALIZE_MIN_ITEMS = 50;
const VIRTUALIZE_OVERSCAN = 10;
const DEFAULT_VIEWPORT_HEIGHT = 900;

type VirtualWindow = {
  start: number;
  end: number;
  topSpacer: number;
  bottomSpacer: number;
};

function computeVirtualWindow(
  totalCount: number,
  rowStep: number,
  scrollTop: number,
  viewportHeight: number,
): VirtualWindow {
  if (totalCount <= 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 };
  }
  if (totalCount <= VIRTUALIZE_MIN_ITEMS || rowStep <= 0) {
    return { start: 0, end: totalCount, topSpacer: 0, bottomSpacer: 0 };
  }
  const viewH = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const totalHeight = totalCount * rowStep;
  const clampedScroll = Math.min(Math.max(0, scrollTop), Math.max(0, totalHeight - viewH));
  const firstVisible = Math.floor(clampedScroll / rowStep);
  const visibleCount = Math.ceil(viewH / rowStep) + 1;
  const start = Math.max(0, firstVisible - VIRTUALIZE_OVERSCAN);
  const end = Math.min(totalCount, firstVisible + visibleCount + VIRTUALIZE_OVERSCAN);
  return {
    start,
    end,
    topSpacer: start * rowStep,
    bottomSpacer: Math.max(0, totalCount - end) * rowStep,
  };
}

function createVirtualWindow(
  count: () => number,
  rowStep: () => number,
  scrollTop: () => number,
  viewportHeight: () => number,
) {
  let prev: VirtualWindow | undefined;
  return computed(() => {
    const next = computeVirtualWindow(count(), rowStep(), scrollTop(), viewportHeight());
    if (
      prev &&
      prev.start === next.start &&
      prev.end === next.end &&
      prev.topSpacer === next.topSpacer &&
      prev.bottomSpacer === next.bottomSpacer
    ) {
      return prev;
    }
    prev = next;
    return next;
  });
}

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

function flattenFileTree<T>(root: CompactDirNode<T>, collapsed: ReadonlySet<string>): TreeRow<T>[] {
  const rows: TreeRow<T>[] = [];

  function walk(node: CompactDirNode<T>, depth: number) {
    for (const dir of node.dirs) {
      const isCollapsed = collapsed.has(dir.key);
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

function formatVisibleCounter(activeIndex: number, visibleCount: number, totalCount: number): string {
  if (totalCount === 0) return "0/0";
  if (visibleCount === 0) return `0/0 · 共 ${totalCount}`;
  const base = activeIndex >= 0 ? `${activeIndex + 1}/${visibleCount}` : `–/${visibleCount}`;
  return visibleCount !== totalCount ? `${base} · 共 ${totalCount}` : base;
}

function EmptyListHint(p: { label: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <View style={{ alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingVertical: 32, gap: 10 }}>
      <View style={{ width: 20, height: 1, backgroundColor: c().lineStrong }} />
      <Text style={{ ...font(12.5, c().ink3), textAlign: "center" }}>{p.label}</Text>
      {p.actionLabel && p.onAction ? (
        <Btn
          label={p.actionLabel}
          size={12}
          framed
          density="sm" style={{ backgroundColor: c().surface }}
          onPress={p.onAction}
        />
      ) : null}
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
        height: treeRow.height,
        marginHorizontal: 8,
        paddingLeft: TREE_BASE_PAD + p.depth * TREE_INDENT_STEP,
        paddingRight: 10,
        borderRadius: dim.radiusXs,
        borderCurve: "continuous",
        gap: 6,
        cursor: "pointer",
        ...feedback("row", "background-color"),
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

type FileListProps<T> = {
  s: State;
  items: T[];
  active?: T;
  select: (file: T) => void;
  readOnly?: boolean;
  loading?: boolean;
  scope: string;
  revision?: string;
  headerExtra?: JSX.Element | null;
  footer?: JSX.Element | null;
};

function FileList<T>(p: {
  model: FileListProps<T>;
  tree: boolean;
  path: (file: T) => string;
  filter: (query: string) => T[];
  isActive: (file: T) => boolean;
  entry: (file: T, depth: number) => JSX.Element;
  selectAll: JSX.Element | null;
  empty: string;
}) {
  const model = p.model;
  const tree = () => p.tree;
  const search = signal(false);
  const q = signal("");
  const collapsed = signal<ReadonlySet<string>>(new Set());
  const scrollTop = signal(0);
  const viewportHeight = signal(0);
  const filtered = computed(() => p.filter(q().toLowerCase()));
  // 建树与排序仅依赖筛选结果，折叠/展开目录只重新执行 O(N) 扁平化。
  const fileTree = computed(() => (tree() ? buildFileTree(filtered(), p.path) : null));
  const treeRows = computed(() => {
    const root = fileTree();
    return root ? flattenFileTree(root, collapsed()) : [];
  });
  const rowSpec = computed(() => (tree() ? treeRow : flatRow));
  const rowStep = computed(() => rowSpec().height + rowSpec().marginBottom);
  const totalRowCount = computed(() => (tree() ? treeRows().length : filtered().length));
  const win = createVirtualWindow(totalRowCount, rowStep, scrollTop, viewportHeight);
  const visibleTreeRows = computed(() => {
    if (!tree()) return [];
    const { start, end } = win();
    return treeRows().slice(start, end);
  });
  const visibleFlatItems = computed(() => {
    if (tree()) return [];
    const { start, end } = win();
    return filtered().slice(start, end);
  });
  // 计数器只数文件，选中条的位置还要计入目录行。
  const visibleFiles = computed(() =>
    tree()
      ? treeRows()
          .filter((item): item is Extract<TreeRow<T>, { kind: "file" }> => item.kind === "file")
          .map((item) => item.item)
      : filtered(),
  );
  const activeVisibleIndex = computed(() => {
    if (!model.active) return -1;
    const path = p.path(model.active);
    return visibleFiles().findIndex((file) => p.path(file) === path);
  });
  const activeRow = computed(() => {
    if (!model.active) return -1;
    return tree()
      ? treeRows().findIndex((item) => item.kind === "file" && p.isActive(item.item))
      : filtered().findIndex(p.isActive);
  });
  const counterLabel = computed(() =>
    model.loading && model.items.length === 0
      ? " "
      : formatVisibleCounter(activeVisibleIndex(), visibleFiles().length, model.items.length),
  );
  const counterDirection = indexDirection(visibleFiles, activeVisibleIndex);
  const emptyLabel = () => (model.items.length ? "未匹配到相关文件" : p.empty);
  const filtering = () => model.items.length > 0 && !!q().trim();

  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 8 }}>
        {p.selectAll}
        <View style={{ ...row, ...fill, gap: 7 }}>
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
            改动文件
          </Text>
          <Motion
            scene="label"
            value={counterLabel()}
            direction={counterDirection()}
            style={{ flexShrink: 1, minWidth: 0, height: 16, justifyContent: "center", marginBottom: 2 }}
          >
            <Text
              testID="fileCounter"
              style={{
                ...font(11.5, c().ink3),
                ...tabular,
                lineHeight: 16,
                fontWeight: 500,
                numberOfLines: 1,
              }}
            >
              {counterLabel()}
            </Text>
          </Motion>
        </View>
        <View style={{ ...row, gap: 2 }}>
          {!model.readOnly ? (model.headerExtra ?? null) : null}
          <Btn
            tip="切换目录树 / 扁平列表"
            icon="tree"
            selected={tree()}
            style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
            onPress={() => model.s.save(model.readOnly ? { historyTree: !tree() } : { tree: !tree() })}
          />
          <Btn
            tip="按文件名过滤"
            icon="search"
            selected={search()}
            style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
            onPress={() => {
              search.set(!search());
              q.set("");
            }}
          />
        </View>
      </PanelHeader>
      <Collapse open={search()}>
        <View style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} />
        </View>
      </Collapse>
      <Motion
        scene="list"
        scope={model.scope}
        value={`${model.revision ?? ""}:${tree() ? "tree" : "flat"}`}
        direction={model.s.transitionDirection()}
        style={fill}
      >
        <View style={fill}>
          <Scroll
            style={{ ...fill, paddingTop: 6, paddingBottom: 8 }}
            smoothWheel
            onLayout={(e) => {
              const h = e.bounds.size.height;
              if (h > 0 && h !== viewportHeight()) viewportHeight.set(h);
            }}
            onScroll={(e) => {
              const y = Math.max(0, e.offset.y);
              if (y !== scrollTop()) scrollTop.set(y);
              const h = e.size.height;
              if (h > 0 && h !== viewportHeight()) viewportHeight.set(h);
            }}
          >
            <View>
              {!filtered().length && emptyLabel() ? (
                <EmptyListHint
                  label={emptyLabel()}
                  actionLabel={filtering() ? "重置筛选" : undefined}
                  onAction={filtering() ? () => q.set("") : undefined}
                />
              ) : null}
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              {tree()
                ? visibleTreeRows().map((item) =>
                    item.kind === "dir" ? (
                      <TreeDirRow
                        dirKey={item.key}
                        name={item.name}
                        depth={item.depth}
                        collapsed={item.collapsed}
                        onToggle={() =>
                          collapsed.update((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.key)) next.delete(item.key);
                            else next.add(item.key);
                            return next;
                          })
                        }
                      />
                    ) : (
                      p.entry(item.item, item.depth)
                    ),
                  )
                : visibleFlatItems().map((f) => p.entry(f, 0))}
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
              <SlidingActiveBar index={activeRow()} row={rowSpec()} inset={tree() ? 6 : 11} />
            </View>
          </Scroll>
          {model.footer ?? null}
        </View>
      </Motion>
    </View>
  );
}

export function Files(p: FileListProps<Change>) {
  const s = p.s;
  const tree = computed(() => (p.readOnly ? s.pref().historyTree : s.pref().tree));
  const isActive = (file: Change) => p.active === file;

  function entry(f: Change, depth = 0) {
    const path = pathOf(f),
      on = () => s.chosen().includes(path),
      active = () => isActive(f);
    const conflict = () => !p.readOnly && s.conflict() && f === p.items[0];
    const badgeTone = () => (conflict() || f.status === "D" ? "del" : f.status === "A" ? "add" : "accent");

    return (
      <View
        style={{
          ...row,
          opacity: s.busy() === "commit" && on() && !p.readOnly ? 0.45 : 1,
          ...(tree() ? treeRow : flatRow),
          marginHorizontal: 8,
          paddingLeft: tree() ? TREE_BASE_PAD + depth * TREE_INDENT_STEP + (p.readOnly ? 6 : 0) : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 8,
          backgroundColor: active() ? c().selected : "transparent",
          ...feedback("row", "background-color, opacity"),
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
            if (active()) return;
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
    <FileList
      model={p}
      tree={tree()}
      path={pathOf}
      filter={(query) => p.items.filter((f) => pathOf(f).toLowerCase().includes(query))}
      isActive={isActive}
      entry={entry}
      empty={p.loading ? "" : p.readOnly ? "暂无文件" : "工作区干净"}
      selectAll={
        !p.readOnly ? (
          <Check
            label="全选"
            on={!!p.items.length && s.chosen().length === p.items.length}
            partial={s.chosen().length > 0 && s.chosen().length < p.items.length}
            toggle={() => s.chosen.set(s.chosen().length === p.items.length ? [] : p.items.map(pathOf))}
          />
        ) : null
      }
    />
  );
}

export function OverviewFiles(p: FileListProps<FileStatus>) {
  const s = p.s;
  const tree = computed(() => s.pref().tree);
  const isActive = (file: FileStatus) => p.active?.path === file.path;
  const committable = computed(() => p.items.filter((f) => f.eligibility.allowed));

  function filter(input: string) {
    const query = input.trim();
    if (!query) return p.items;
    return p.items.filter(
      (f) => f.path.toLowerCase().includes(query) || (f.originalPath?.toLowerCase().includes(query) ?? false),
    );
  }

  function entry(f: FileStatus, depth = 0) {
    const display = splitGitPath(f.path);
    const status = fileStatusDisplay(f);
    const on = () => s.chosen().includes(f.path);
    const active = () => isActive(f);
    const subtitle = f.originalPath ? `${f.originalPath} → ${f.path}` : display.dir || "根目录";
    const restriction = !f.eligibility.allowed
      ? f.eligibility.reasonMessage
        ? `暂不可提交：${f.eligibility.reasonMessage}`
        : "暂不可提交"
      : undefined;
    const tooltip = f.eligibility.reasonMessage
      ? `${f.path} · ${status.summary} · ${f.eligibility.reasonMessage}`
      : `${f.path} · ${status.summary}`;
    const accessibilityLabel = restriction
      ? `${f.path} · ${status.summary} · ${restriction}`
      : `${f.path} · ${status.summary}`;

    return (
      <View
        style={{
          ...row,
          ...(tree() ? treeRow : flatRow),
          marginHorizontal: 8,
          paddingLeft: tree() ? TREE_BASE_PAD + depth * TREE_INDENT_STEP : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 8,
          backgroundColor: active() ? c().selected : "transparent",
          ...feedback("row", "background-color, opacity"),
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
          accessibilityLabel={accessibilityLabel}
          role="button"
          focusable
          onPress={() => {
            if (active()) return;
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
          <StatusCodeMark
            label={status.label}
            tone={status.tone}
            emphasize={f.state.kind === "unmerged"}
            blocked={!f.eligibility.allowed}
          />
        </View>
      </View>
    );
  }

  return (
    <FileList
      model={p}
      tree={tree()}
      path={(f) => f.path}
      filter={filter}
      isActive={isActive}
      entry={entry}
      empty={s.overview()?.isClean ? "工作区干净" : "暂无改动数据"}
      selectAll={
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
      }
    />
  );
}
