import {
  Collapse,
  DirectionalLabel,
  animateNextLayout,
  indexDirection,
  interactionTransition,
} from "../ui/motion";
import { cleanup, computed, effect, signal, Scroll, Text, untracked, View, type JSX, type ScrollRef, type ViewRef } from "nsh";
import { Menu } from "nsh/desktop";
import { pathOf, splitGitPath, type Change, type FileStatus } from "../contracts/git";
import { fileStatusDisplay } from "../contracts/fileStatus";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, font, monoFont, row, fill, dim, tabular, controlSize, scaledControlHeight, focusRingStyle } from "../design/theme";
import { shortcutLabel } from "../design/shortcuts";
import {
  VIRTUALIZE_MIN_ITEMS,
  createVirtualListNavigation,
  createVirtualViewport,
  createVirtualWindow,
} from "../ui/virtualWindow";
import { buildFileTree, flattenFileTree, TREE_BASE_PAD, TREE_INDENT_STEP, scaledTreeRow, scaledFlatRow, type TreeRow } from "../ui/fileTree";
import { formatVisibleCounter, TreeDirRow, TreeGuides } from "../ui/fileTreeView";
import {
  Check,
  EmptyState,
  FocusableRow,
  Icon,
  Btn,
  PanelHeader,
  RowActionMenu,
  Search,
  SectionHeading,
  SlidingActiveBar,
  StatusCodeMark,
} from "../ui/controls";

const FILTER_DEBOUNCE_MS = 150;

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

type RowBinding = {
  rowRef: (node: ViewRef) => void;
  onFocus: () => void;
  onBlur: () => void;
  focus: () => void;
};

function FileList<T>(p: {
  model: FileListProps<T>;
  tree: boolean;
  searchActive?: boolean;
  toolbarExtra?: JSX.Element | null;
  path: (file: T) => string;
  filter: (query: string) => T[];
  isActive: (file: T) => boolean;
  entry: (file: T, depth: number, index: number, row: RowBinding) => JSX.Element;
  selectAll?: JSX.Element | null;
  empty: string;
}) {
  const model = p.model;
  const tree = () => p.tree;
  const search = signal(false);
  const q = signal("");
  const appliedQ = signal("");
  const collapsed = signal<ReadonlySet<string>>(new Set());
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  let treeContainer: ViewRef | undefined;
  let scroller: ScrollRef | undefined;
  let lastSearchSeq = untracked(() => model.s.searchRequestSeq());
  effect(() => {
    const seq = model.s.searchRequestSeq();
    if (seq !== lastSearchSeq) {
      lastSearchSeq = seq;
      if (p.searchActive) search.set(true);
    }
  });
  // 筛选输入防抖，避免每次击键同步重建目录树；清空输入时立即恢复完整列表。
  effect(() => {
    const raw = q();
    if (!raw) {
      let active = true;
      cleanup(() => {
        active = false;
      });
      queueMicrotask(() => {
        if (active && untracked(appliedQ) !== "") appliedQ.set("");
      });
      return;
    }
    const timer = setTimeout(() => appliedQ.set(raw), FILTER_DEBOUNCE_MS);
    cleanup(() => clearTimeout(timer));
  });
  const filtered = computed(() => p.filter(appliedQ().toLowerCase()));
  // 建树与排序仅依赖筛选结果，折叠/展开目录只重新执行 O(N) 扁平化。
  const fileTree = computed(() => (tree() ? buildFileTree(filtered(), p.path) : null));
  const treeRows = computed(() => {
    const root = fileTree();
    return root ? flattenFileTree(root, collapsed()) : [];
  });
  const rowSpec = computed(() => (tree() ? scaledTreeRow() : scaledFlatRow()));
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
  const nav = createVirtualListNavigation({
    count: totalRowCount,
    rowStep,
    viewport,
    virtualWindow: win,
    scrollRef: () => scroller,
    containerRef: () => treeContainer,
    selectedIndex: () => activeRow(),
    onIndex: (index) => {
      if (tree()) {
        const row = treeRows()[index];
        if (row?.kind === "file") model.select(row.item);
      } else {
        const file = filtered()[index];
        if (file) model.select(file);
      }
    },
    resetKey: () => {
      tree();
      appliedQ();
    },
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
          <SectionHeading level={2} style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
            改动文件
          </SectionHeading>
          <DirectionalLabel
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
          </DirectionalLabel>
        </View>
        <View style={{ ...row, gap: 2 }}>
          {!model.readOnly ? (model.headerExtra ?? null) : null}
          {p.toolbarExtra ?? null}
          <Btn
            tip="切换目录树 / 扁平列表"
            icon="tree"
            selected={tree()}
            pressed={tree()}
            style={{ width: scaledControlHeight("sm"), height: scaledControlHeight("sm"), paddingHorizontal: 0 }}
            onPress={() => model.s.save(model.readOnly ? { historyTree: !tree() } : { tree: !tree() })}
          />
          <Btn
            id="按文件名过滤"
            tip={`按文件名过滤（${shortcutLabel("search")}）`}
            icon="search"
            selected={search()}
            pressed={search()}
            style={{ width: scaledControlHeight("sm"), height: scaledControlHeight("sm"), paddingHorizontal: 0 }}
            onPress={() => {
              search.set(!search());
              q.set("");
            }}
          />
        </View>
      </PanelHeader>
      <Collapse open={search()}>
        <View style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} accessibilityLabel="按文件名过滤" />
        </View>
      </Collapse>
      <View style={fill}>
        <Scroll
          testID="fileListScroll"
          ref={(el) => {
            scroller = el;
          }}
          style={{ ...fill, paddingTop: 6, paddingBottom: 8 }}
          smoothWheel
          onLayout={viewport.onLayout}
          onScroll={viewport.onScroll}
        >
          <View
            ref={(el) => {
              treeContainer = el;
            }}
            role={tree() ? "tree" : "list"}
            accessibilityLabel="改动文件列表"
            focusable={totalRowCount() > 0}
            onFocus={nav.onContainerFocus}
            onBlur={nav.onContainerBlur}
            focusVisibleStyle={focusRingStyle()}
          >
            {!filtered().length && emptyLabel() ? (
              <EmptyState
                label={emptyLabel()}
                actionLabel={filtering() ? "重置筛选" : undefined}
                onAction={filtering() ? () => q.set("") : undefined}
              />
            ) : null}
            {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
            {tree()
              ? visibleTreeRows().map((item, offset) => {
                  const index = win().start + offset;
                  return item.kind === "dir" ? (
                    <TreeDirRow
                      dirKey={item.key}
                      name={item.name}
                      depth={item.depth}
                      collapsed={item.collapsed}
                      rowRef={nav.rowRef(index)}
                      onFocus={() => nav.onRowFocus(index)}
                      onBlur={() => nav.onRowBlur(index)}
                      onToggle={() => {
                        const prevRows = treeRows().length;
                        const next = new Set(collapsed());
                        if (next.has(item.key)) next.delete(item.key);
                        else next.add(item.key);
                        const root = fileTree();
                        const nextRows = root ? flattenFileTree(root, next).length : prevRows;
                        if (Math.max(prevRows, nextRows) <= VIRTUALIZE_MIN_ITEMS) {
                          animateNextLayout({
                            target: treeContainer,
                            itemDelta: nextRows - prevRows,
                            mode: "spring",
                          });
                        }
                        collapsed.set(next);
                      }}
                    />
                  ) : (
                    p.entry(item.item, item.depth, index, {
                      rowRef: nav.rowRef(index),
                      onFocus: () => nav.onRowFocus(index),
                      onBlur: () => nav.onRowBlur(index),
                      focus: () => nav.focusRow(index),
                    })
                  );
                })
              : visibleFlatItems().map((f, offset) => {
                  const index = win().start + offset;
                  return p.entry(f, 0, index, {
                    rowRef: nav.rowRef(index),
                    onFocus: () => nav.onRowFocus(index),
                    onBlur: () => nav.onRowBlur(index),
                    focus: () => nav.focusRow(index),
                  });
                })}
            {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
            <SlidingActiveBar index={activeRow()} row={rowSpec()} inset={tree() ? 6 : 11} />
          </View>
        </Scroll>
        {model.footer ?? null}
      </View>
    </View>
  );
}

export function Files(p: FileListProps<Change>) {
  const s = p.s;
  const tree = computed(() => s.pref().historyTree);
  const isActive = (file: Change) => p.active === file;

  function entry(f: Change, depth = 0, _index = 0, rowBinding?: RowBinding) {
    const path = pathOf(f);
    const active = () => isActive(f);
    const badgeTone = () => (f.status === "D" ? "del" : f.status === "A" ? "add" : "accent");

    return (
      <View
        style={{
          ...row,
          ...(tree() ? scaledTreeRow() : scaledFlatRow()),
          marginHorizontal: 8,
          paddingLeft: tree() ? TREE_BASE_PAD + depth * TREE_INDENT_STEP + 6 : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 8,
          backgroundColor: active() ? c().selected : "transparent",
          ...interactionTransition("selection", "background-color"),
        }}
        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
        onContextMenu={(e) =>
          void Menu.popup([{ label: t("copy"), onSelect: () => void s.copy(path) }], e.pagePosition)
        }
      >
        {tree() ? <TreeGuides depth={depth} /> : null}
        <FocusableRow
          id={"file-" + f.name}
          rowRef={rowBinding?.rowRef}
          role={tree() ? "treeitem" : "button"}
          selected={active()}
          accessibilityLabel={f.originalPath ? `${f.originalPath} 重命名为 ${path}` : path}
          focusable
          onFocus={rowBinding?.onFocus}
          onBlur={rowBinding?.onBlur}
          onPress={() => {
            rowBinding?.focus();
            if (active()) return;
            p.select(f);
          }}
          tooltip={f.originalPath ? f.originalPath + " → " + path : path}
          style={{ ...row, ...fill, height: "100%", gap: 8, cursor: "pointer" }}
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
              <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>
                {f.originalPath ? f.originalPath + " → " + path : f.dir}
              </Text>
            ) : null}
          </View>
          <StatusCodeMark label={f.status} tone={badgeTone()} />
        </FocusableRow>
        <RowActionMenu
          id={"fileMenu-" + f.name}
          accessibilityLabel={"更多操作 · " + path}
          items={[{ label: t("copy"), onSelect: () => void s.copy(path) }]}
        />
      </View>
    );
  }

  return (
    <FileList
      model={p}
      tree={tree()}
      path={pathOf}
      filter={(query) => (query ? p.items.filter((f) => pathOf(f).toLowerCase().includes(query)) : p.items)}
      isActive={isActive}
      entry={entry}
      empty={p.loading ? "" : "暂无文件"}
    />
  );
}

export function OverviewFiles(p: FileListProps<FileStatus>) {
  const s = p.s;
  const tree = computed(() => s.pref().tree);
  const isActive = (file: FileStatus) => p.active?.path === file.path;
  const committable = computed(() => p.items.filter((f) => f.eligibility.allowed));
  const conflictsCount = computed(() => s.conflictFiles().length);
  const conflictsOnly = signal(false);
  effect(() => {
    if (conflictsCount() === 0 && untracked(conflictsOnly)) {
      queueMicrotask(() => conflictsOnly.set(false));
    }
  });

  function filter(input: string) {
    const query = input.trim();
    let list = p.items;
    if (conflictsOnly() && conflictsCount() > 0) {
      list = list.filter((f) => f.state.kind === "unmerged");
    }
    if (query) {
      list = list.filter(
        (f) => f.path.toLowerCase().includes(query) || (f.originalPath?.toLowerCase().includes(query) ?? false),
      );
    }
    if (!tree() && conflictsCount() > 0) {
      return [...list].sort((a, b) => {
        const ac = a.state.kind === "unmerged" ? 0 : 1;
        const bc = b.state.kind === "unmerged" ? 0 : 1;
        return ac - bc;
      });
    }
    return list;
  }

  function entry(f: FileStatus, depth = 0, _index = 0, rowBinding?: RowBinding) {
    const display = splitGitPath(f.path);
    const status = fileStatusDisplay(f);
    const on = () => s.chosenSet().has(f.path);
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
          ...(tree() ? scaledTreeRow() : scaledFlatRow()),
          marginHorizontal: 8,
          paddingLeft: tree() ? TREE_BASE_PAD + depth * TREE_INDENT_STEP : 6,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 4,
          backgroundColor: active() ? c().selected : "transparent",
          ...interactionTransition("selection", "background-color, opacity"),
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
        <FocusableRow
          id={"overviewFile-" + f.path}
          rowRef={rowBinding?.rowRef}
          accessibilityLabel={accessibilityLabel}
          role={tree() ? "treeitem" : "button"}
          selected={active()}
          focusable
          onFocus={rowBinding?.onFocus}
          onBlur={rowBinding?.onBlur}
          onPress={() => {
            rowBinding?.focus();
            if (active()) return;
            p.select(f);
          }}
          tooltip={tooltip}
          style={{ ...row, ...fill, height: "100%", gap: 8, cursor: "pointer" }}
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
              <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{subtitle}</Text>
            ) : null}
          </View>
          <StatusCodeMark
            label={status.label}
            tone={status.tone}
            emphasize={f.state.kind === "unmerged"}
            blocked={!f.eligibility.allowed}
            accessibilityLabel={restriction ? `${status.summary}，${restriction}` : status.summary}
          />
        </FocusableRow>
        <RowActionMenu
          id={"overviewFileMenu-" + f.path}
          accessibilityLabel={"更多操作 · " + f.path}
          items={[
            { label: t("copy"), onSelect: () => void s.copy(f.path) },
            s.capabilities.discard ? { type: "separator" as const } : null,
            s.capabilities.discard
              ? {
                  label: "撤销改动",
                  destructive: true,
                  disabled: !!s.discardBlockReason(f) || !!s.busy(),
                  tip: s.discardBlockReason(f) ?? undefined,
                  onSelect: () => s.requestDiscard(f.path),
                }
              : null,
          ]}
        />
      </View>
    );
  }

  return (
    <FileList
      model={p}
      tree={tree()}
      searchActive={s.tab() === "changes"}
      path={(f) => f.path}
      filter={filter}
      isActive={isActive}
      entry={entry}
      empty={s.overview()?.isClean ? "工作区干净" : "暂无改动数据"}
      toolbarExtra={
        conflictsCount() > 0 ? (
          <Btn
            id="conflictsOnlyFilter"
            label={`仅看冲突 ${conflictsCount()}`}
            tip="只显示存在合并冲突的文件"
            size={11}
            density="xs"
            selected={conflictsOnly()}
            pressed={conflictsOnly()}
            color={conflictsOnly() ? c().delInk : c().ink2}
            style={{
              paddingHorizontal: 6,
              backgroundColor: conflictsOnly() ? c().delBadgeBg : "transparent",
              borderWidth: conflictsOnly() ? 1 : 0,
              borderColor: c().delBar,
            }}
            onPress={() => conflictsOnly.set(!conflictsOnly())}
          />
        ) : null
      }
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
