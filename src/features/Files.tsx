import {
  Collapse,
  FadeLabel,
  animateNextLayout,
  delayedLoading,
  interactionTransition,
  shouldAnimateListLayout,
} from "../ui/motion";
import {
  cleanup,
  computed,
  effect,
  keymap,
  reduceMotion,
  signal,
  Scroll,
  Text,
  untracked,
  View,
  type JSX,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import { Menu } from "nsh/desktop";
import { pathOf, splitGitPath, type Change, type FileStatus } from "../contracts/git";
import { fileStatusDisplay } from "../contracts/fileStatus";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, row, fill, diffMetrics, dim, scalePx, tabular, controlSize, scaledControlHeight, textToken, toolbarTokens } from "../design/theme";
import { shortcutBinding, shortcutLabel } from "../design/shortcuts";
import { type RowNavigation, createRowNavigation, createVirtualViewport, createVirtualWindow, VIRTUALIZE_MIN_ITEMS } from "../ui/virtualWindow";
import { buildFileTree, flattenFileTree, TREE_BASE_PAD, TREE_INDENT_STEP, scaledTreeRow, scaledFlatRow, type TreeRow } from "../ui/fileTree";
import { formatVisibleCounter, TreeDirRow, TreeGuides } from "../ui/fileTreeView";
import {
  Check,
  EmptyState,
  FileListSkeleton,
  FocusableRow,
  Icon,
  Btn,
  PanelHeader,
  RowActionMenu,
  Search,
  SectionHeading,
  StatusCodeMark,
} from "../ui/controls";

const FILTER_DEBOUNCE_MS = 150;
const LIST_PADDING_TOP = 6;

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
  searchActive?: boolean;
  toolbarExtra?: JSX.Element | null;
  reviewControls?: boolean;
  path: (file: T) => string;
  filter: (query: string) => T[];
  isActive: (file: T) => boolean;
  entry: (
    file: () => T,
    depth: () => number,
    navigation: RowNavigation,
    onKeyDown?: (e: import("nsh").KeyEvent) => void,
  ) => JSX.Element;
  selectAll?: JSX.Element | null;
  empty: string;
}) {
  const model = p.model;
  const tree = () => p.tree;
  const search = signal(false);
  let filterTrigger: ViewRef | null = null;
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
  const nav = createRowNavigation(viewport, win, totalRowCount, rowStep);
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
  const isVirtualized = computed(() => totalRowCount() > VIRTUALIZE_MIN_ITEMS);
  const renderedKeys = computed<readonly string[]>(() => {
    if (isVirtualized()) return [];
    return tree()
      ? treeRows().map((item) => (item.kind === "dir" ? `dir:${item.key}` : `file:${p.path(item.item)}`))
      : filtered().map((item) => `file:${p.path(item)}`);
  });
  const listLayoutScope = computed(() => `${model.scope}\0${tree() ? "t" : "f"}\0${appliedQ()}`);
  let prevListScope = "";
  let prevKeys: readonly string[] = [];
  let lastAnimatedChangeId = 0;
  effect(() => {
    const scope = listLayoutScope();
    const keys = renderedKeys();
    const sameScope = prevListScope !== "" && prevListScope === scope;
    const before = prevKeys;
    prevListScope = scope;
    prevKeys = keys;
    if (!sameScope || model.readOnly) return;
    const change = untracked(model.s.visualChange);
    if (!change || change.id === lastAnimatedChangeId) return;
    const hasFileEffect =
      change.kind === "commit" ||
      change.kind === "amend" ||
      change.kind === "discard" ||
      change.kind === "stash" ||
      change.kind === "merge" ||
      change.kind === "update" ||
      change.kind === "abortMerge" ||
      change.kind === "pull" ||
      change.kind === "switch";
    if (!hasFileEffect) return;
    const diff = shouldAnimateListLayout(before, keys, { maxItems: VIRTUALIZE_MIN_ITEMS });
    if (!diff) return;
    lastAnimatedChangeId = change.id;
    if (treeContainer) {
      animateNextLayout({ target: treeContainer, mode: "spring" });
    }
  });
  // 计数器只数文件，选中条的位置还要计入目录行。
  const visibleFiles = computed(() =>
    tree()
      ? treeRows()
          .filter((item): item is Extract<TreeRow<T>, { kind: "file" }> => item.kind === "file")
          .map((item) => item.item)
      : filtered(),
  );
  const nextReview = computed(() => {
    if (!p.reviewControls) return undefined;
    const items = visibleFiles();
    const current = items.find(p.isActive);
    const next = model.s.nextReviewPath(items.map(p.path), current ? p.path(current) : "");
    return items.find((item) => p.path(item) === next);
  });
  function selectNextReview() {
    const next = nextReview();
    if (next) model.select(next);
  }
  if (p.reviewControls) {
    cleanup(keymap.bind({
      [shortcutBinding("nextUnreviewed")]: () => {
        if (model.s.canUseReviewShortcuts()) selectNextReview();
      },
    }, { when: "notEditing" }));
  }
  const activeRow = computed(() => {
    if (!model.active) return -1;
    return tree()
      ? treeRows().findIndex((item) => item.kind === "file" && p.isActive(item.item))
      : filtered().findIndex(p.isActive);
  });
  const scrollContextKey = computed(() => `${model.scope}\0${model.revision ?? ""}`);
  let lastScrollContext = untracked(scrollContextKey);
  effect(() => {
    const contextKey = scrollContextKey();
    if (contextKey === lastScrollContext) return;
    lastScrollContext = contextKey;
    scroller?.scrollTo({ y: 0, animated: false });
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
      if (untracked(scrollTop) !== 0) scrollTop.set(0);
      scroller?.scrollTo({ y: 0, animated: false });
    });
  });

  // 同一提交/工作区上下文内程序化切换激活文件（如冲突导航）时让虚拟列表跟随滚动；
  // 切换提交历史、切换仓库或初次载入默认文件时保持列表停在顶部，不把滚动条自动拉向下方，用户手动滚动也不触发回弹。
  let revealedContext = "";
  let revealedActiveKey = "";
  let activeRevealed = false;
  effect(() => {
    const contextKey = scrollContextKey();
    const active = model.active;
    const index = activeRow();
    const rowHeight = rowSpec().height;
    const step = rowStep();
    const viewHeight = viewportHeight();
    if (!active || index < 0 || step <= 0 || rowHeight <= 0 || viewHeight <= 0 || !scroller) {
      if (!active || index < 0) {
        activeRevealed = false;
        revealedContext = contextKey;
        revealedActiveKey = "";
      }
      return;
    }
    const key = p.path(active);
    const sameContext = activeRevealed && revealedContext === contextKey;
    const keyChanged = key !== revealedActiveKey;
    revealedContext = contextKey;
    revealedActiveKey = key;
    activeRevealed = true;
    if (!sameContext || !keyChanged) return;
    const top = LIST_PADDING_TOP + index * step;
    const bottom = top + rowHeight;
    const offset = untracked(scrollTop);
    let target: number | null = null;
    if (top < offset) target = top;
    else if (bottom > offset + viewHeight) target = bottom - viewHeight;
    if (target !== null) {
      scroller.scrollTo({ y: Math.max(0, Math.round(target)), animated: !reduceMotion() });
    }
  });
  const waiting = computed(() => !!model.loading && model.items.length === 0);
  const showListSkeleton = delayedLoading(waiting);
  const listAreaHeight = signal(0);
  const counterLabel = computed(() =>
    waiting() ? " " : formatVisibleCounter(visibleFiles().length, model.items.length),
  );
  const emptyLabel = () => (model.items.length ? "未匹配到相关文件" : p.empty);
  const showEmpty = computed(() => !filtered().length && !!emptyLabel());
  const filtering = () => model.items.length > 0 && !!q().trim();
  const isTree = computed(() => tree());
  const showReviewBar = computed(() => !!p.reviewControls && model.items.length > 0);

  function toggleDir(dirKey: string) {
    const prevRows = treeRows().length;
    const next = new Set(collapsed());
    if (next.has(dirKey)) next.delete(dirKey);
    else next.add(dirKey);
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
  }

  function findParentDirIndex(rowIndex: number): number {
    const rows = treeRows();
    const current = rows[rowIndex];
    if (!current || current.depth <= 0) return -1;
    for (let i = rowIndex - 1; i >= 0; i -= 1) {
      const candidate = rows[i];
      if (candidate?.kind === "dir" && candidate.depth < current.depth) return i;
    }
    return -1;
  }

  function handleTreeDirKeyDown(slotIndex: number, dirKey: string, isCollapsed: boolean, e: import("nsh").KeyEvent) {
    const rowIndex = win().start + slotIndex;
    if (e.key === "ArrowRight") {
      if (isCollapsed) {
        toggleDir(dirKey);
      } else {
        const rows = treeRows();
        const cur = rows[rowIndex];
        const nextRow = rows[rowIndex + 1];
        if (cur && nextRow && nextRow.depth > cur.depth) nav.focusIndex(rowIndex + 1);
      }
    } else if (e.key === "ArrowLeft") {
      if (!isCollapsed) {
        toggleDir(dirKey);
      } else {
        const parentIdx = findParentDirIndex(rowIndex);
        if (parentIdx >= 0) nav.focusIndex(parentIdx);
      }
    }
  }

  function handleTreeFileKeyDown(slotIndex: number, e: import("nsh").KeyEvent) {
    if (e.key !== "ArrowLeft") return;
    const parentIdx = findParentDirIndex(win().start + slotIndex);
    if (parentIdx >= 0) nav.focusIndex(parentIdx);
  }

  return (
    <View
      style={fill}
      onMouseUp={() => p.model.s.activeSearchTarget.set("list")}
      onFocusIn={() => p.model.s.activeSearchTarget.set("list")}
    >
      <View
        style={{
          backgroundColor: c().contentBg,
          borderBottomWidth: 1,
          borderColor: c().line,
          flexShrink: 0,
        }}
      >
        <PanelHeader
          style={{
            minHeight: scalePx(diffMetrics.headerMinHeight),
            paddingHorizontal: 10,
            paddingTop: 4,
            paddingBottom: 4,
            gap: 4,
            flexWrap: "wrap",
            alignContent: "center",
            borderBottomWidth: 0,
          }}
        >
          {p.selectAll}
          <View style={{ ...row, gap: 6, flexShrink: 0 }}>
            <View style={model.s.headerMotion}>
              <SectionHeading level={2} style={{ ...textToken("captionStrong", c().ink2), numberOfLines: 1 }}>
                {model.readOnly ? "变更文件" : "改动文件"}
              </SectionHeading>
            </View>
            <FadeLabel value={counterLabel()} style={{ flexShrink: 1 }}>
              <Text
                testID="fileCounter"
                role="status"
                accessibilityLiveRegion="polite"
                style={{ ...textToken("caption", c().ink3), ...tabular, numberOfLines: 1 }}
              >
                {counterLabel()}
              </Text>
            </FadeLabel>
          </View>
          <View style={{ ...row, gap: 2, marginLeft: "auto", flexShrink: 0 }}>
            {!model.readOnly && model.headerExtra ? (
              <>
                {model.headerExtra}
                <View style={{ width: toolbarTokens.dividerWidth, height: toolbarTokens.dividerHeight, backgroundColor: c().line, marginHorizontal: 3, flexShrink: 0 }} />
              </>
            ) : null}
            {p.toolbarExtra ?? null}
            <Btn
              tip="切换目录树 / 扁平列表"
              icon="tree"
              selected={tree()}
              pressed={tree()}
              density="xs"
              style={{ width: scaledControlHeight("xs"), paddingHorizontal: 0 }}
              onPress={() => model.s.save(model.readOnly ? { historyTree: !tree() } : { tree: !tree() })}
            />
            <Btn
              id="按文件名过滤"
              controlRef={(el) => { filterTrigger = el; }}
              tip={`按文件名过滤（${shortcutLabel("search")}）`}
              icon="search"
              selected={search()}
              pressed={search()}
              density="xs"
              style={{ width: scaledControlHeight("xs"), paddingHorizontal: 0 }}
              onPress={() => {
                search.set(!search());
                q.set("");
              }}
            />
          </View>
        </PanelHeader>
      </View>
      <Collapse open={search()}>
        <View style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search
            focus
            id="filter"
            value={q}
            hint={t("fileSearch")}
            accessibilityLabel="按文件名过滤"
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              q.set("");
              search.set(false);
              filterTrigger?.focus();
            }}
          />
        </View>
      </Collapse>
      <View
        style={fill}
        onLayout={(e) => {
          const next = e.bounds.size.height;
          if (next > 0 && Math.abs(next - listAreaHeight()) > 0.5) listAreaHeight.set(next);
        }}
      >
        {waiting() ? (
          <FileListSkeleton
            testID={showListSkeleton() ? "fileListSkeleton" : "fileListPlaceholder"}
            label="正在读取改动文件"
            tree={tree()}
            selectable={!model.readOnly}
            animate={showListSkeleton()}
            viewportHeight={listAreaHeight() || viewportHeight()}
            paddingTop={LIST_PADDING_TOP}
            style={fill}
          />
        ) : (
        <Scroll
          ref={(el) => {
            scroller = el;
            nav.attach(el);
          }}
          testID="fileListScroll"
          style={{ ...fill, paddingTop: LIST_PADDING_TOP, paddingBottom: 8 }}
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
          >
            <If when={showEmpty()}>
              <EmptyState
                illustration={filtering() ? "folder" : "check"}
                label={emptyLabel()}
                actionLabel={filtering() ? "重置筛选" : undefined}
                onAction={filtering() ? () => q.set("") : undefined}
              />
            </If>
            {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
            <If
              when={isTree()}
              else={
                <If
                  when={isVirtualized()}
                  else={
                    <Each of={filtered()} key={(item) => p.path(item)}>
                      {(f, slot) => p.entry(f, () => 0, nav.bind(slot))}
                    </Each>
                  }
                >
                  <Each of={visibleFlatItems()} key="index">
                    {(f, slot) => p.entry(f, () => 0, nav.bind(slot))}
                  </Each>
                </If>
              }
            >
              <If
                when={isVirtualized()}
                else={
                  <Each of={treeRows()} key={(item) => (item.kind === "dir" ? `dir:${item.key}` : `file:${p.path(item.item)}`)}>
                    {(item, slot) => {
                      const isDir = computed(() => item().kind === "dir");
                      return (
                        <If
                          when={isDir()}
                          else={p.entry(
                            () => (item() as Extract<TreeRow<T>, { kind: "file" }>).item,
                            () => item().depth,
                            nav.bind(slot),
                            (e) => handleTreeFileKeyDown(slot(), e),
                          )}
                        >
                          <TreeDirRow
                            navigation={nav.bind(slot)}
                            dirKey={(item() as Extract<TreeRow<T>, { kind: "dir" }>).key}
                            name={(item() as Extract<TreeRow<T>, { kind: "dir" }>).name}
                            depth={item().depth}
                            collapsed={(item() as Extract<TreeRow<T>, { kind: "dir" }>).collapsed}
                            onToggle={() => toggleDir((item() as Extract<TreeRow<T>, { kind: "dir" }>).key)}
                            onKeyDown={(e) => {
                              const dir = item() as Extract<TreeRow<T>, { kind: "dir" }>;
                              handleTreeDirKeyDown(slot(), dir.key, dir.collapsed, e);
                            }}
                          />
                        </If>
                      );
                    }}
                  </Each>
                }
              >
                <Each of={visibleTreeRows()} key="index">
                  {(item, slot) => {
                    const isDir = computed(() => item().kind === "dir");
                    return (
                      <If
                        when={isDir()}
                        else={p.entry(
                          () => (item() as Extract<TreeRow<T>, { kind: "file" }>).item,
                          () => item().depth,
                          nav.bind(slot),
                          (e) => handleTreeFileKeyDown(slot(), e),
                        )}
                      >
                        <TreeDirRow
                          navigation={nav.bind(slot)}
                          dirKey={(item() as Extract<TreeRow<T>, { kind: "dir" }>).key}
                          name={(item() as Extract<TreeRow<T>, { kind: "dir" }>).name}
                          depth={item().depth}
                          collapsed={(item() as Extract<TreeRow<T>, { kind: "dir" }>).collapsed}
                          onToggle={() => toggleDir((item() as Extract<TreeRow<T>, { kind: "dir" }>).key)}
                          onKeyDown={(e) => {
                            const dir = item() as Extract<TreeRow<T>, { kind: "dir" }>;
                            handleTreeDirKeyDown(slot(), dir.key, dir.collapsed, e);
                          }}
                        />
                      </If>
                    );
                  }}
                </Each>
              </If>
            </If>
            {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
          </View>
        </Scroll>
        )}
        <If when={showReviewBar()}>
          <View
            style={{
              ...row,
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderTopWidth: 1,
              borderColor: c().lineSoft,
              backgroundColor: c().contentBg,
              flexShrink: 0,
              flexWrap: "nowrap",
            }}
          >
            <FadeLabel value={String(model.s.reviewedCount())}>
              <Text
                testID="reviewProgress"
                role="status"
                accessibilityLiveRegion="polite"
                style={{ ...textToken("microMono", c().ink3), ...tabular }}
              >
                {`已审阅 ${model.s.reviewedCount()}/${model.items.length}`}
              </Text>
            </FadeLabel>
            <View style={{ ...fill, height: 2.5, borderRadius: 2, backgroundColor: c().line, overflow: "hidden" }}>
              <View
                style={{
                  height: 2.5,
                  borderRadius: 2,
                  width: `${(100 * model.s.reviewedCount()) / Math.max(1, model.items.length)}%`,
                  backgroundColor: c().addBar,
                }}
              />
            </View>
            <Btn
              id="nextUnreviewedFile"
              accessibilityLabel="下一未审阅"
              density="xs"
              size={11}
              tip={`跳到下一个可见的未审阅文件（${shortcutLabel("nextUnreviewed")}），进度包含全部改动文件`}
              disabled={!nextReview()}
              style={{ paddingHorizontal: 4, height: 20, minHeight: 20, flexShrink: 0 }}
              onPress={selectNextReview}
            >
              <View style={{ ...row, gap: 2 }}>
                <Text style={textToken("microMono", nextReview() ? c().ink2 : c().inkDisabled)}>
                  下一未审阅
                </Text>
                <Icon name="right" size={10} color={nextReview() ? c().ink3 : c().inkDisabled} />
              </View>
            </Btn>
          </View>
        </If>
        {model.footer ?? null}
      </View>
    </View>
  );
}

export function Files(p: FileListProps<Change>) {
  const s = p.s;
  const tree = computed(() => s.pref().historyTree);
  const isActive = (file: Change) => p.active === file;

  function entry(
    f: () => Change,
    depth: () => number,
    navigation: RowNavigation,
    onKeyDown?: (e: import("nsh").KeyEvent) => void,
  ) {
    const path = () => pathOf(f());
    const active = () => isActive(f());
    const hovered = signal(false);
    const menuFocused = signal(false);
    const showMenu = () => hovered() || menuFocused();
    const badgeTone = () => (f().status === "D" ? "del" : f().status === "A" ? "add" : "accent");
    const showSubtitle = computed(() => !tree() && !!(f().originalPath || f().dir));
    const rowBackground = () => (active() ? c().sidebarSelectedBg : "transparent");

    return (
      <View
        style={{
          ...row,
          ...(tree() ? scaledTreeRow() : scaledFlatRow()),
          marginHorizontal: 8,
          paddingLeft: tree() ? TREE_BASE_PAD + depth() * TREE_INDENT_STEP + 4 : 8,
          paddingRight: 8,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 7,
          backgroundColor: rowBackground(),
          ...interactionTransition("selection", "background-color"),
        }}
        hoverStyle={{ backgroundColor: active() ? rowBackground() : c().hover }}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onContextMenu={(e) =>
          void Menu.popup([{ label: t("copy"), onSelect: () => void s.copy(path()) }], e.pagePosition)
        }
      >
        <If when={tree() && !active()}>
          <TreeGuides depth={depth()} />
        </If>
        <FocusableRow
          navigation={navigation}
          id={"file-" + f().name}
          role={tree() ? "treeitem" : "button"}
          selected={active()}
          accessibilityLabel={f().originalPath ? `${f().originalPath} 重命名为 ${path()}` : path()}
          focusable
          onKeyDown={onKeyDown}
          onPress={() => {
            if (active()) return;
            p.select(f());
          }}
          style={{ ...row, ...fill, height: "100%", gap: 7 }}
        >
          <StatusCodeMark label={f().status} tone={badgeTone()} />
          <View style={{ ...row, ...fill, gap: 6, overflow: "hidden" }}>
            <Text
              style={{
                ...textToken(active() ? "fileListSelected" : "fileList", c().ink),
                textOverflow: "ellipsis-middle",
                numberOfLines: 1,
                flexShrink: 0,
                maxWidth: "100%",
              }}
            >
              {f().name}
            </Text>
            <If when={showSubtitle()}>
              <Text style={{ ...textToken("caption", c().ink3), textOverflow: "ellipsis", numberOfLines: 1, flex: 1, minWidth: 0 }}>
                {f().originalPath ? f().originalPath + " → " + path() : f().dir}
              </Text>
            </If>
          </View>
        </FocusableRow>
        <View
          style={{
            position: "absolute",
            right: 5,
            top: 0,
            bottom: 0,
            justifyContent: "center",
          }}
        >
          <RowActionMenu
            id={"fileMenu-" + f().name}
            accessibilityLabel={"更多操作 · " + path()}
            reveal={showMenu()}
            onFocusChange={(focused) => menuFocused.set(focused)}
            items={[{ label: t("copy"), onSelect: () => void s.copy(path()) }]}
          />
        </View>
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

  function entry(
    f: () => FileStatus,
    depth: () => number,
    navigation: RowNavigation,
    onKeyDown?: (e: import("nsh").KeyEvent) => void,
  ) {
    const display = computed(() => splitGitPath(f().path));
    const status = computed(() => fileStatusDisplay(f()));
    const on = () => s.chosenSet().has(f().path);
    const active = () => isActive(f());
    const rowBackground = () => (active() ? c().sidebarSelectedBg : "transparent");
    const hovered = signal(false);
    const menuFocused = signal(false);
    const showMenu = () => hovered() || menuFocused();
    const subtitle = () => {
      const cur = f();
      return cur.originalPath ? `${cur.originalPath} → ${cur.path}` : display().dir || "根目录";
    };
    const showSubtitle = computed(() => !tree() && !!subtitle());
    const restriction = () => {
      const cur = f();
      return !cur.eligibility.allowed
        ? cur.eligibility.reasonMessage
          ? `暂不可提交：${cur.eligibility.reasonMessage}`
          : "暂不可提交"
        : undefined;
    };
    const accessibilityLabel = () => {
      const cur = f();
      const st = status();
      const rest = restriction();
      const review = s.review.status(cur.path);
      const reviewLabel = review === "reviewed" ? " · 已审阅" : review === "stale" ? " · 待复核" : "";
      return (rest ? `${cur.path} · ${st.summary} · ${rest}` : `${cur.path} · ${st.summary}`) + reviewLabel;
    };

    return (
      <View
        style={{
          ...row,
          position: "relative",
          ...(tree() ? scaledTreeRow() : scaledFlatRow()),
          marginHorizontal: 8,
          paddingLeft: tree() ? TREE_BASE_PAD + depth() * TREE_INDENT_STEP : 8,
          paddingRight: 8,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 6,
          backgroundColor: rowBackground(),
          ...interactionTransition("selection", "background-color, opacity"),
        }}
        hoverStyle={{ backgroundColor: active() ? rowBackground() : c().hover }}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onContextMenu={(e) => {
          const cur = f();
          const blocked = s.discardBlockReason(cur);
          void Menu.popup(
            [
              { label: t("copy"), onSelect: () => void s.copy(cur.path) },
              s.externalToolsAvailable ? { label: "在编辑器中打开", onSelect: () => void s.openExternal("editor", undefined, cur.path) } : null,
              s.capabilities.discard ? { type: "separator" as const } : null,
              s.capabilities.discard
                ? {
                    label: "撤销改动",
                    destructive: true,
                    disabled: !!blocked || !!s.busy(),
                    onSelect: () => s.requestDiscard(cur.path),
                  }
                : null,
            ],
            e.pagePosition,
          );
        }}
      >
        <If when={tree() && !active()}>
          <TreeGuides depth={depth()} />
        </If>
        <Check
          label={"勾选 " + f().path}
          on={on()}
          disabled={!f().eligibility.allowed || !!s.busy() || !!s.submission.report()?.refresh}
          tip={f().eligibility.reasonMessage ?? undefined}
          toggle={() => {
            const path = f().path;
            s.submission.setSelection(on() ? s.chosen().filter((v) => v !== path) : [...s.chosen(), path]);
          }}
        />
        <FocusableRow
          navigation={navigation}
          id={"overviewFile-" + f().path}
          accessibilityLabel={accessibilityLabel()}
          role={tree() ? "treeitem" : "button"}
          selected={active()}
          focusable
          onKeyDown={onKeyDown}
          onPress={() => {
            if (active()) return;
            p.select(f());
          }}
          style={{ ...row, ...fill, height: "100%", gap: 7 }}
        >
          <StatusCodeMark
            label={status().label}
            tone={status().tone}
            emphasize={f().state.kind === "unmerged"}
            blocked={!f().eligibility.allowed}
            accessibilityLabel={restriction() ? `${status().summary}，${restriction()}` : status().summary}
          />
          <View style={{ ...row, ...fill, gap: 6, overflow: "hidden" }}>
            <Text
              style={{
                ...textToken(active() ? "fileListSelected" : "fileList", c().ink),
                textOverflow: "ellipsis-middle",
                numberOfLines: 1,
                flexShrink: 0,
                maxWidth: "100%",
              }}
            >
              {display().name}
            </Text>
            <If when={showSubtitle()}>
              <Text style={{ ...textToken("caption", c().ink3), textOverflow: "ellipsis", numberOfLines: 1, flex: 1, minWidth: 0 }}>
                {subtitle()}
              </Text>
            </If>
          </View>
          <If when={s.review.status(f().path) !== "unreviewed"}>
            <View style={{ opacity: showMenu() ? 0 : 1, ...interactionTransition("hover", "opacity") }}>
              <Icon name={s.review.status(f().path) === "reviewed" ? "check" : "refresh"}
                color={s.review.status(f().path) === "reviewed" ? c().addInk : c().warnInk}
                size={12} accessibilityLabel={s.review.status(f().path) === "reviewed" ? "已审阅" : "待复核"} />
            </View>
          </If>
        </FocusableRow>
        <View
          style={{
            position: "absolute",
            right: 5,
            top: 0,
            bottom: 0,
            justifyContent: "center",
          }}
        >
          <RowActionMenu
            id={"overviewFileMenu-" + f().path}
            popup={s.popup}
            accessibilityLabel={"更多操作 · " + f().path}
            reveal={showMenu()}
            onFocusChange={(focused) => menuFocused.set(focused)}
            items={[
              { label: t("copy"), onSelect: () => void s.copy(f().path) },
              s.externalToolsAvailable ? { label: "在编辑器中打开", onSelect: () => void s.openExternal("editor", undefined, f().path) } : null,
              s.capabilities.discard ? { type: "separator" as const } : null,
              s.capabilities.discard
                ? {
                    label: "撤销改动",
                    destructive: true,
                    disabled: !!s.discardBlockReason(f()) || !!s.busy(),
                    tip: s.discardBlockReason(f()) ?? undefined,
                    onSelect: () => s.requestDiscard(f().path),
                  }
                : null,
            ]}
          />
        </View>
      </View>
    );
  }

  return (
    <FileList
      model={p}
      tree={tree()}
      searchActive={s.tab() === "changes"}
      reviewControls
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
            size={12}
            density="md"
            selected={conflictsOnly()}
            pressed={conflictsOnly()}
            color={conflictsOnly() ? c().statusConflictInk : c().ink2}
            style={{
              paddingHorizontal: toolbarTokens.buttonPadX,
              gap: toolbarTokens.iconGap,
              backgroundColor: conflictsOnly() ? c().statusConflictBg : "transparent",
              borderWidth: 1,
              borderColor: conflictsOnly() ? c().statusConflictBorder : "transparent",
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
