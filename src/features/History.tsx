import {
  createFadeMotion,
  createHighlightMotion,
  delayedLoading,
  interactionTransition,
  motionDuration,
  motionFeedback,
  motionOpacity,
} from "../ui/motion";
import { Animated, cleanup, computed, effect, fontScale, Scroll, Text, View, signal, untracked, windowSize, type JSX, type ScrollRef } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { shortSha, splitCommitMessage, type GitError } from "../contracts/git";
import { border, dim, fill, measureTextWidth, palette as c, row, scaledDim, tabular, textScale, textToken, toolbarTokens } from "../design/theme";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { createIncrementalGraphLayout, HistoryGraph } from "../ui/historyGraph";
import type { IconName } from "../ui/icons";
import { createRowNavigation, createVirtualViewport, createVirtualWindow } from "../ui/virtualWindow";
import {
  Badge,
  Banner,
  Btn,
  createCopyFeedback,
  EmptyState,
  Flyout,
  FocusableRow,
  HISTORY_GRAPH_MIN_WIDTH,
  HistoryListSkeleton,
  historyVisibleColumns,
  Icon,
  PageHeader,
  PanelHeader,
  Search,
  SectionHeading,
  Select,
  type SelectItem,
} from "../ui/controls";

type HistoryRefItem = {
  kind: "head" | "current" | "branch" | "remote" | "tag";
  label: string;
  tooltip: string;
  accessibilityLabel: string;
  tone: "head" | "current" | "branch" | "remote" | "tag";
  icon?: IconName;
};

const HISTORY_REF_VISIBLE_MAX = 3;

const CONVENTIONAL_COMMIT_RE =
  /^(feat|fix|refactor|docs|test|chore|perf|style|build|ci|revert)(?:\(([^)\r\n]+)\))?(!)?:\s+(.+)$/;

type ParsedConventionalCommit = {
  type: string;
  scope?: string;
  breaking: boolean;
  subject: string;
};

function parseConventionalCommit(subject: string): ParsedConventionalCommit | null {
  const match = CONVENTIONAL_COMMIT_RE.exec(subject.trim());
  if (!match) return null;
  return {
    type: match[1]!,
    scope: match[2],
    breaking: !!match[3],
    subject: match[4]!,
  };
}

function commitTypeColors(type: string) {
  const t = c();
  if (type === "feat") return { bg: t.commitFeatBg, ink: t.commitFeatInk };
  if (type === "fix") return { bg: t.commitFixBg, ink: t.commitFixInk };
  return { bg: t.commitOtherBg, ink: t.commitOtherInk };
}

function authorInitial(author: string): string {
  const trimmed = author.trim();
  if (!trimmed) return "?";
  const first = Array.from(trimmed)[0] ?? "?";
  return /[a-z]/.test(first) ? first.toUpperCase() : first;
}

function historyRefItems(
  isHead: boolean,
  branches: readonly string[],
  tags: readonly string[],
  currentBranch: string | null,
  localBranches: ReadonlySet<string>,
): HistoryRefItem[] {
  const items: HistoryRefItem[] = [];
  if (isHead) {
    items.push({
      kind: "head",
      label: "HEAD",
      tooltip: "当前 HEAD",
      accessibilityLabel: "HEAD",
      tone: "head",
    });
  }
  for (const name of branches) {
    if (name === currentBranch) {
      items.push({
        kind: "current",
        label: name,
        tooltip: "当前分支 " + name,
        accessibilityLabel: "当前分支 " + name,
        tone: "current",
        icon: "branch",
      });
    } else if (localBranches.has(name) || !name.includes("/")) {
      items.push({
        kind: "branch",
        label: name,
        tooltip: "分支 " + name,
        accessibilityLabel: "分支 " + name,
        tone: "branch",
        icon: "branch",
      });
    } else {
      items.push({
        kind: "remote",
        label: name,
        tooltip: "远程分支 " + name,
        accessibilityLabel: "远程分支 " + name,
        tone: "remote",
        icon: "branch",
      });
    }
  }
  for (const name of tags) {
    items.push({
      kind: "tag",
      label: name,
      tooltip: "标签 " + name,
      accessibilityLabel: "标签 " + name,
      tone: "tag",
      icon: "tag",
    });
  }
  return items;
}

export function History(props: { s: State; h: State["logState"] }) {
  const s = props.s,
    h = props.h;
  const showRaw = createDiagnosticsToggle(() => h.pageError());
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  let scroller: ScrollRef | undefined;
  const graphLayout = createIncrementalGraphLayout(h.commits);
  // 翻页也会改变 pending，只有没有可显示行时才允许替换滚动容器。
  const waiting = computed(() => !h.commits().length && h.pending());
  const showListSkeleton = delayedLoading(waiting);
  const listContextKey = computed(() => {
    const currentScope = h.scope();
    const currentBranch = currentScope === "branch" ? (h.branch() ?? "") : "";
    return `${s.settledRepo()}\0${currentScope}\0${currentBranch}\0${h.query().trim()}`;
  });
  let lastListContextKey = untracked(listContextKey);
  effect(() => {
    const skeleton = waiting();
    const contextKey = listContextKey();
    const contextChanged = contextKey !== lastListContextKey;
    lastListContextKey = contextKey;
    if (!skeleton && !contextChanged) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
      if (untracked(scrollTop) !== 0) scrollTop.set(0);
      if (contextChanged && !untracked(waiting)) {
        scroller?.scrollTo({ y: 0, animated: false });
      }
    });
  });
  const rowHeight = computed(() => scaledDim.row());
  const paneWidth = signal(0);
  const paneHeight = signal(0);
  const listWidth = computed(() => paneWidth() || Math.max(0, windowSize().width - (s.measured() ?? s.left())));
  const columnScale = () => textScale();
  const focusSearch = signal(false);
  let lastSearchSeq = untracked(() => s.searchRequestSeq());
  effect(() => {
    const seq = s.searchRequestSeq();
    if (seq !== lastSearchSeq) {
      lastSearchSeq = seq;
      if (s.tab() === "history") {
        focusSearch.set(false);
        queueMicrotask(() => focusSearch.set(true));
      }
    }
  });
  // 窄窗优先隐藏作者、日期、SHA 等辅助列，把空间留给提交说明；文本缩放按比例提前收起。
  const columns = computed(() => historyVisibleColumns(listWidth(), columnScale()));
  const showAuthor = () => columns().showAuthor;
  const showDate = () => columns().showDate;
  const showSha = () => columns().showSha;
  const win = createVirtualWindow(
    () => h.commits().length,
    rowHeight,
    scrollTop,
    viewportHeight,
  );
  const nav = createRowNavigation(viewport, win, () => h.commits().length, rowHeight);
  const visibleCommits = computed(() => {
    const { start, end } = win();
    return h.commits().slice(start, end);
  });
  const historyVisualState = computed(() => {
    const change = s.visualChange();
    if (!change) return null;
    if (
      change.kind !== "commit" &&
      change.kind !== "amend" &&
      change.kind !== "merge" &&
      change.kind !== "update" &&
      change.kind !== "pull" &&
      change.kind !== "push" &&
      change.kind !== "fetch" &&
      change.kind !== "switch" &&
      change.kind !== "create"
    ) {
      return null;
    }
    const shas = new Set<string>();
    const refs = new Set<string>();
    for (const target of change.targets) {
      if (target.type === "commit") shas.add(target.sha);
      else if (target.type === "ref") refs.add(target.name);
    }
    if (shas.size === 0 && refs.size === 0) return null;
    return { id: change.id, shas, refs };
  });
  // 仅当受影响提交或引用出现在当前可见历史切片时才触发一次短时高亮，不强制滚动也不因翻页重播。
  const historyHighlightToken = computed(() => {
    const state = historyVisualState();
    if (!state) return "";
    const headSha = s.overview()?.head.commit ?? "";
    const visible = visibleCommits();
    for (const commit of visible) {
      if (state.shas.has(commit.fullSha)) return `${listContextKey()}\0${state.id}`;
      if (state.refs.has("HEAD") && headSha && commit.fullSha === headSha) {
        return `${listContextKey()}\0${state.id}`;
      }
      if (commit.refs.some((ref) => state.refs.has(ref))) {
        return `${listContextKey()}\0${state.id}`;
      }
    }
    return "";
  });
  const historyHighlight = createHighlightMotion({
    token: historyHighlightToken,
    active: () => historyHighlightToken() !== "",
  });
  const rowHighlightOpacity = Animated.multiply(
    historyHighlight.progress,
    motionFeedback.rowHighlightMaxOpacity,
  );
  const activeHighlightShas = computed<ReadonlySet<string>>(() => {
    const state = historyVisualState();
    return state ? state.shas : new Set<string>();
  });
  const activeHighlightRefs = computed<ReadonlySet<string>>(() => {
    const state = historyVisualState();
    return state ? state.refs : new Set<string>();
  });
  let lastHighlightContext = untracked(listContextKey);
  effect(() => {
    const nextContext = listContextKey();
    if (nextContext !== lastHighlightContext) {
      lastHighlightContext = nextContext;
      historyHighlight.reset();
    }
  });
  const graphWidth = computed(() => Math.max(28, 22 + graphLayout().maxLane * 16));

  const listActive = () => s.activeSearchTarget() === "list";
  const currentBranchName = () => {
    const head = s.overview()?.head;
    return head?.kind === "branch" ? head.branch : null;
  };
  const localBranchNames = computed(() => new Set((s.overview()?.branches ?? []).map((branch) => branch.name)));
  const scopeItems = computed<SelectItem[]>(() => {
    const branchNames = s.overview()?.branches.map((b) => b.name) ?? [];
    return [
      { value: "scope:currentHead", title: "当前分支" },
      { value: "scope:allBranches", title: "全部分支" },
      ...branchNames.map((name) => ({ value: `branch:${name}`, title: name, group: "本地分支" })),
    ];
  });
  const scopeValue = computed(() => {
    if (h.scope() === "allBranches") return "scope:allBranches";
    if (h.scope() === "branch" && h.branch()) return `branch:${h.branch()}`;
    return "scope:currentHead";
  });
  return (
    <View
      style={{ ...fill, backgroundColor: c().historyBg }}
      onMouseUp={() => s.activeSearchTarget.set("list")}
      onFocusIn={() => s.activeSearchTarget.set("list")}
      onLayout={(e) => {
        const nextW = e.bounds.size.width;
        const nextH = e.bounds.size.height;
        if (nextW > 0 && Math.abs(nextW - paneWidth()) > 0.5) paneWidth.set(nextW);
        if (nextH > 0 && Math.abs(nextH - paneHeight()) > 0.5) paneHeight.set(nextH);
      }}
    >
      <PageHeader testID="historyHeader" paddingHorizontal={14}>
        <View style={{ width: 296, maxWidth: "46%", flexShrink: 1, minWidth: 160 }}>
          <Search
            value={h.query}
            focus={focusSearch()}
            id="historySearch"
            density="md"
            hint="过滤提交…（信息 / 作者 / SHA）"
            accessibilityLabel="搜索提交历史"
          />
        </View>
        <View style={fill} />
        <Select
          id="historyScopeSelect"
          accessibilityLabel="历史范围"
          items={scopeItems()}
          value={scopeValue()}
          width={136}
          density="md"
          disabled={!s.capabilities.historyFilter}
          onChange={(val) => {
            if (val === "scope:allBranches") h.setScope("allBranches", null);
            else if (val.startsWith("branch:")) h.setScope("branch", val.slice("branch:".length));
            else h.setScope("currentHead", null);
          }}
        />
        <If when={h.commits().length > 0}>
          <Text
            testID="historyCount"
            style={{ ...textToken("captionStrong", c().ink3), ...tabular, flexShrink: 0 }}
          >
            {h.next() != null ? `${h.commits().length}+ 条` : `${h.commits().length} 条`}
          </Text>
        </If>
      </PageHeader>
      {waiting() ? (
        <HistoryListSkeleton
          testID={showListSkeleton() ? "historyListSkeleton" : "historyListPlaceholder"}
          label="正在读取历史"
          width={listWidth()}
          height={Math.max(0, (paneHeight() || s.log()) - scaledDim.subbar())}
          animate={showListSkeleton()}
        />
      ) : (
        <Scroll
          ref={(el) => {
            scroller = el;
            nav.attach(el);
          }}
          testID="historyListScroll"
          style={{ ...fill, paddingVertical: 4 }}
          smoothWheel
          onLayout={viewport.onLayout}
          onScroll={(e) => {
            viewport.onScroll(e);
            if (h.next() != null && !h.pageError() && e.offset.y + e.size.height >= e.contentSize.height - 80) h.more();
          }}
        >
          <View style={{ flexDirection: "row", paddingHorizontal: 12 }}>
            <View style={{ width: graphWidth() }}>
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              <HistoryGraph
                layout={graphLayout()}
                start={win().start}
                end={win().end}
                width={graphWidth()}
                activeSha={h.current()?.fullSha}
                headSha={s.overview()?.head.commit ?? undefined}
                highlightShas={activeHighlightShas()}
                highlightProgress={historyHighlight.progress}
                highlightPulse={historyHighlight.pulse}
                rowHeight={rowHeight()}
              />
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
            </View>
            <View style={fill}>
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              <Each of={visibleCommits()} key="index">
                {(item, offset) => {
                  const index = () => win().start + offset();
                  const active = () => h.current()?.fullSha === item().fullSha;
                  const lane = () => graphLayout().lanes[index()] ?? item().lane;
                  const isHead = () =>
                    !!s.overview()?.head.commit && item().fullSha === s.overview()!.head.commit;
                  const summary = () => h.commitSummary(item().fullSha);
                  const branchRefs = () => summary()?.branches ?? item().refs;
                  const tagRefs = () => summary()?.tags ?? [];
                  const refs = computed(() =>
                    historyRefItems(isHead(), branchRefs(), tagRefs(), currentBranchName(), localBranchNames()),
                  );
                  const visibleRefLimit = () => (listWidth() >= 760 ? 4 : HISTORY_REF_VISIBLE_MAX);
                  const visibleRefs = computed(() => refs().slice(0, visibleRefLimit()));
                  const hiddenRefs = computed(() => refs().slice(visibleRefLimit()));
                  const hasRefs = computed(() => refs().length > 0);
                  const hasHiddenRefs = computed(() => hiddenRefs().length > 0);
                  const refLabels = () => refs().map((ref) => ref.accessibilityLabel);
                  const topologyLabel = () => {
                    const parents = item().parents;
                    if (parents.length === 0) return "根提交";
                    if (parents.length > 1) {
                      return `合并提交，${parents.length} 个父提交（${parents.map((sha) => shortSha(sha)).join("、")}）`;
                    }
                    return `父提交 ${shortSha(parents[0])}`;
                  };
                  const rowLabel = () => {
                    const cur = item();
                    return [
                      cur.subject,
                      refLabels().length ? refLabels().join("、") : null,
                      `轨道 ${lane() + 1}`,
                      topologyLabel(),
                      cur.author,
                      cur.time,
                      cur.sha,
                    ]
                      .filter(Boolean)
                      .join("，");
                  };
                  const isHighlightedRow = () => {
                    const shas = activeHighlightShas();
                    const refsSet = activeHighlightRefs();
                    if (shas.size === 0 && refsSet.size === 0) return false;
                    if (shas.has(item().fullSha)) return true;
                    if (isHead() && refsSet.has("HEAD")) return true;
                    return branchRefs().some((ref) => refsSet.has(ref));
                  };
                  const rowBackground = () =>
                    active() ? (listActive() ? c().commitSelectedBg : c().commitSelectedInactiveBg) : "transparent";
                  const parsed = computed(() => parseConventionalCommit(item().subject));
                  const subjectDisplay = () => (parsed() ? parsed()!.subject : item().subject);
                  // 引用区先满足提交说明所需宽度，仅在行内还有余量时展开；说明过长时收窄引用区并截断徽标。
                  const refsMaxWidth = computed(() => {
                    const fixed: number[] = [];
                    if (parsed()) {
                      const typeLabel = parsed()!.type + (parsed()!.breaking ? "!" : "");
                      fixed.push(Math.ceil(measureTextWidth(typeLabel, "badge")) + 14);
                    }
                    if (parsed()?.scope) {
                      fixed.push(Math.ceil(measureTextWidth(`(${parsed()!.scope})`, "caption")) + 2);
                    }
                    if (showAuthor()) fixed.push(120);
                    if (showDate()) fixed.push(Math.max(74, Math.ceil(measureTextWidth(item().time, "caption")) + 2));
                    if (showSha()) fixed.push(Math.max(56, Math.ceil(measureTextWidth(item().sha, "mono")) + 2));
                    const subjectWidth =
                      Math.ceil(measureTextWidth(subjectDisplay(), active() ? "fileListSelected" : "fileList")) + 4;
                    const children = fixed.length + 1 + (hasRefs() ? 1 : 0);
                    const rowWidth = listWidth() - 24 - graphWidth();
                    const fixedWidth = fixed.reduce((sum, value) => sum + value, 0);
                    return Math.max(72, Math.floor(rowWidth - 18 - fixedWidth - 8 * (children - 1) - subjectWidth));
                  });
                  // 同类分支徽标共用同一最大宽度限制：短名保持自然宽度，长名在同一上限处截断，避免被按比例挤成短残片。
                  const refBadgeMaxWidth = computed(() => {
                    const visible = visibleRefs();
                    const flexibleCount = visible.filter((ref) => ref.kind !== "head").length;
                    if (flexibleCount === 0) return refsMaxWidth();
                    const headWidth = visible.some((ref) => ref.kind === "head")
                      ? Math.ceil(measureTextWidth("HEAD", "badge")) + 14
                      : 0;
                    const overflowWidth = hasHiddenRefs()
                      ? Math.ceil(measureTextWidth("+" + hiddenRefs().length, "microMono")) + 16
                      : 0;
                    const gaps = 4 * Math.max(0, visible.length + (hasHiddenRefs() ? 1 : 0) - 1);
                    const available = refsMaxWidth() - headWidth - overflowWidth - gaps;
                    return Math.max(0, Math.floor(available / flexibleCount));
                  });
                  return (
                    <View style={{ position: "relative" }}>
                      <FocusableRow
                        navigation={nav.bind(offset)}
                        id={"historyRow-" + item().fullSha}
                        role="button"
                        focusable
                        selected={active()}
                        accessibilityLabel={rowLabel()}
                        onPress={() => {
                          h.sha.set(item().fullSha);
                        }}
                        style={{
                          ...row,
                          minHeight: rowHeight(),
                          height: rowHeight(),
                          gap: 8,
                          paddingLeft: 8,
                          paddingRight: 10,
                          borderTopRightRadius: dim.radius,
                          borderBottomRightRadius: dim.radius,
                          borderCurve: "continuous",
                          backgroundColor: rowBackground(),
                          ...interactionTransition("selection", "background-color"),
                        }}
                        hoverStyle={{ backgroundColor: active() ? rowBackground() : c().hover }}
                      >
                        <If when={!!parsed()}>
                          <View
                            style={{
                              paddingHorizontal: 6,
                              height: 19,
                              borderRadius: dim.radiusSm,
                              backgroundColor: commitTypeColors(parsed()!.type).bg,
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            <Text
                              style={{
                                ...textToken("badge", commitTypeColors(parsed()!.type).ink),
                                numberOfLines: 1,
                              }}
                            >
                              {parsed()!.type + (parsed()!.breaking ? "!" : "")}
                            </Text>
                          </View>
                        </If>
                        <If when={!!parsed()?.scope}>
                          <Text
                            style={{
                              ...textToken("caption", c().ink3),
                              flexShrink: 0,
                              numberOfLines: 1,
                            }}
                          >
                            {`(${parsed()!.scope})`}
                          </Text>
                        </If>
                        <Text
                          testID={"historySubject-" + item().fullSha}
                          style={{
                            ...fill,
                            ...textToken(active() ? "fileListSelected" : "fileList", c().ink),
                            numberOfLines: fontScale() > 1.15 ? 2 : 1,
                          }}
                        >
                          {parsed() ? parsed()!.subject : item().subject}
                        </Text>
                        <If when={hasRefs()}>
                          <View
                            testID={"historyRefs-" + item().fullSha}
                            style={{
                              ...row,
                              gap: 4,
                              minWidth: 0,
                              flexShrink: 0,
                              maxWidth: refsMaxWidth(),
                            }}
                          >
                            <Each of={visibleRefs()} key="index">
                              {(ref) => {
                                const isHighlightedRef = () => {
                                  const refsSet = activeHighlightRefs();
                                  if (refsSet.size === 0) return false;
                                  return ref().kind === "head"
                                    ? refsSet.has("HEAD")
                                    : refsSet.has(ref().label);
                                };
                                return (
                                  <View style={{ position: "relative", minWidth: 0, flexShrink: ref().kind === "head" ? 0 : 1, maxWidth: ref().kind === "head" ? undefined : refBadgeMaxWidth() }}>
                                    <Badge
                                      testID={
                                        ref().kind === "head"
                                          ? "historyRef-head"
                                          : (ref().kind === "tag" ? "historyRef-tag-" : "historyRef-branch-") + ref().label
                                      }
                                      label={ref().label}
                                      icon={ref().icon}
                                      tone={ref().tone}
                                      bordered
                                      tooltip={ref().tooltip}
                                      accessibilityLabel={ref().accessibilityLabel}
                                      style={{
                                        minWidth: 0,
                                        flexShrink: ref().kind === "head" ? 0 : 1,
                                        paddingHorizontal: 6,
                                        paddingVertical: 1.5,
                                      }}
                                    />
                                    <If when={isHighlightedRef()}>
                                      <View
                                        style={{
                                          position: "absolute",
                                          top: 0,
                                          left: 0,
                                          right: 0,
                                          bottom: 0,
                                          borderRadius: dim.radiusSm,
                                          borderCurve: "continuous",
                                          borderWidth: 1,
                                          borderColor: c().accentBorder,
                                          backgroundColor: c().accentSoft,
                                          opacity: historyHighlight.progress,
                                          pointerEvents: "none",
                                        }}
                                      />
                                    </If>
                                  </View>
                                );
                              }}
                            </Each>
                            <If when={hasHiddenRefs()}>
                              <Badge
                                testID={"historyRef-overflow-" + item().sha}
                                label={"+" + hiddenRefs().length}
                                tone="neutral"
                                mono
                                bordered
                                tooltip={hiddenRefs()
                                  .map((ref) => ref.tooltip)
                                  .join(" · ")}
                                accessibilityLabel={`另有 ${hiddenRefs().length} 个引用：${hiddenRefs()
                                  .map((ref) => ref.accessibilityLabel)
                                  .join("、")}`}
                                style={{
                                  flexShrink: 0,
                                  paddingHorizontal: 7,
                                  paddingVertical: 2,
                                  backgroundColor: "transparent",
                                  borderColor: c().line,
                                }}
                              />
                            </If>
                          </View>
                        </If>
                        <If when={showAuthor()}>
                          <View
                            style={{ ...row, gap: 6, minWidth: 74, maxWidth: 120, flexShrink: 1 }}
                          >
                            <View
                              style={{
                                width: 20,
                                height: 20,
                                borderRadius: 10,
                                backgroundColor: c().avatarBg,
                                alignItems: "center",
                                justifyContent: "center",
                                flexShrink: 0,
                              }}
                            >
                              <Text style={{ ...textToken("badge", c().avatarInk), numberOfLines: 1 }}>
                                {authorInitial(item().author)}
                              </Text>
                            </View>
                            <Text
                              testID={"historyAuthor-" + item().fullSha}
                              style={{ ...textToken("caption", c().ink2), flexShrink: 1, numberOfLines: 1 }}
                            >
                              {item().author}
                            </Text>
                          </View>
                        </If>
                        <If when={showDate()}>
                          <Text
                            testID={"historyDate-" + item().fullSha}
                            style={{ ...textToken("caption", c().ink3), ...tabular, minWidth: 74, textAlign: "right", flexShrink: 0 }}
                          >
                            {item().time}
                          </Text>
                        </If>
                        <If when={showSha()}>
                          <Text
                            testID={"historySha-" + item().fullSha}
                            style={{ ...textToken("mono", active() ? c().accent : c().ink3), minWidth: 56, textAlign: "right", flexShrink: 0 }}
                          >
                            {item().sha}
                          </Text>
                        </If>
                      </FocusableRow>
                      <If when={isHighlightedRow()}>
                        <View
                          style={{
                            position: "absolute",
                            top: 1,
                            left: 0,
                            right: 0,
                            bottom: 1,
                            borderRadius: dim.radius,
                            borderCurve: "continuous",
                            borderWidth: 1,
                            borderColor: c().accentBorder,
                            backgroundColor: c().accentSoft,
                            opacity: rowHighlightOpacity,
                            pointerEvents: "none",
                          }}
                        />
                      </If>
                    </View>
                  );
                }}
              </Each>
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
              <If when={!h.commits().length && !h.pending() && !h.pageError()}>
                <EmptyState
                  illustration="history"
                  label={h.query() ? "没有匹配的提交" : "暂无提交"}
                  actionLabel={h.query() ? "重置筛选" : undefined}
                  onAction={h.query() ? () => h.query.set("") : undefined}
                  style={{ padding: 28 }}
                />
              </If>
            </View>
          </View>
          {h.pending() && h.commits().length ? (
            <View style={{ ...row, gap: 6, paddingHorizontal: 14, paddingVertical: 10 }}>
              <Icon name="refresh" size={12} color={c().ink3} busy />
              <Text role="status" accessibilityLiveRegion="polite" style={textToken("caption", c().ink3)}>
                正在读取历史…
              </Text>
            </View>
          ) : null}
          {h.pageError() ? (
            <Banner tone="danger" style={{ gap: 6 }}>
              <View style={{ ...row, gap: 10 }}>
                <View style={{ ...fill, gap: 2 }}>
                  <Text style={textToken("fileTitle", c().dangerInk)}>
                    {h.pageError()!.reason}
                  </Text>
                  {h.pageError()!.nextStep ? (
                    <Text style={textToken("caption", c().ink2)}>
                      {h.pageError()!.nextStep}
                    </Text>
                  ) : null}
                </View>
                {h.pageError()!.diagnostics ? (
                  <Btn
                    id="toggleHistoryDiagnostics"
                    label={showRaw() ? "收起原始输出" : "查看原始输出"}
                    size={12}
                    framed
                    density="sm" style={{ backgroundColor: c().surface }}
                    onPress={() => showRaw.set(!showRaw())}
                  />
                ) : null}
                <Btn
                  id="retryHistory"
                  label="重试加载历史"
                  size={12}
                  framed
                  density="sm" style={{ backgroundColor: c().surface }}
                  onPress={h.more}
                />
              </View>
              <DiagnosticsBox open={showRaw()} text={h.pageError()!.diagnostics} />
            </Banner>
          ) : null}
          {!h.pending() && !h.pageError() && h.scanTruncated() ? (
            <Text
              testID="historyScanTruncated"
              role="status"
              accessibilityLiveRegion="polite"
              style={{ ...textToken("caption", c().ink3), paddingHorizontal: 14, paddingVertical: 8 }}
            >
              已达到 50,000 条提交扫描上限，请缩小搜索范围或按分支筛选
            </Text>
          ) : null}
          {!h.pending() && !h.pageError() && h.next() != null ? (
            <View style={{ paddingHorizontal: 12, paddingVertical: 10 }}>
              <Btn
                id="loadMoreHistory"
                label="加载更多提交"
                size={12}
                framed
                density="sm"
                style={{ backgroundColor: c().surface }}
                onPress={h.more}
              />
            </View>
          ) : null}
        </Scroll>
      )}
    </View>
  );
}

export function CommitContextBar(props: { s: State }) {
  const h = props.s.logState;
  const barWidth = signal(0);
  const summaryMotion = createFadeMotion({
    value: () => h.current()?.fullSha ?? "",
    duration: motionDuration.historyDetail,
    startOpacity: motionOpacity.detailStart,
  });
  const shaCopy = createCopyFeedback();
  const msgCopy = createCopyFeedback();
  const metaMaxHeight = () =>
    Math.min(360, Math.max(120, windowSize().height - dim.overlayMargin * 2 - 140));
  const fullMessage = computed(() => {
    const current = h.current();
    if (!current) return "";
    const detailInfo = h.info();
    if (detailInfo && detailInfo.commit.id === current.fullSha) {
      return detailInfo.commit.message;
    }
    return h.currentSummary()?.message ?? current.subject;
  });
  const message = computed(() => splitCommitMessage(fullMessage()));
  const parsed = computed(() => parseConventionalCommit(message().subject));
  const hasCurrent = computed(() => !!h.current());
  const hasBody = computed(() => !!message().body);
  const hasRefs = computed(() => (h.current()?.refs.length ?? 0) > 0);
  const showAuthorMeta = () => barWidth() === 0 || barWidth() >= 640 * textScale();
  const showDateMeta = () => barWidth() === 0 || barWidth() >= 780 * textScale();
  return (
    <View
      onLayout={(e) => {
        const next = e.bounds.size.width;
        if (next > 0 && Math.abs(next - barWidth()) > 0.5) barWidth.set(next);
      }}
    >
      <If when={hasCurrent()}>
        <View
          testID="historyCommitCard"
          style={{
            ...row,
            opacity: summaryMotion.opacity,
            minHeight: Math.round(36 * textScale()),
            paddingHorizontal: dim.pad,
            paddingVertical: 4,
            gap: 8,
            backgroundColor: c().subToolbarBg,
            borderBottomWidth: 1,
            borderColor: c().lineSoft,
          }}
        >
          <If when={!!parsed()}>
            <View
              style={{
                paddingHorizontal: 6,
                height: 19,
                borderRadius: dim.radiusSm,
                backgroundColor: commitTypeColors(parsed()!.type).bg,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  ...textToken("badge", commitTypeColors(parsed()!.type).ink),
                  numberOfLines: 1,
                }}
              >
                {parsed()!.type + (parsed()!.breaking ? "!" : "")}
              </Text>
            </View>
          </If>
          <If when={!!parsed()?.scope}>
            <Text style={{ ...textToken("caption", c().ink3), flexShrink: 0, numberOfLines: 1 }}>
              {`(${parsed()!.scope})`}
            </Text>
          </If>
          <FocusableRow
            role="button"
            focusable
            accessibilityLabel={`复制提交说明：${fullMessage() || "(无提交说明)"}`}
            tooltip={fullMessage() ? `${fullMessage()}\n点击复制提交说明` : "点击复制提交说明"}
            onPress={() => {
              void props.s.copy(fullMessage());
              msgCopy.mark();
            }}
            style={{
              ...row,
              ...fill,
              gap: 6,
              paddingHorizontal: 4,
              paddingVertical: 2,
              marginLeft: -4,
              borderRadius: dim.radiusSm,
              borderCurve: "continuous",
              ...interactionTransition("hover", "background-color"),
            }}
            hoverStyle={{ backgroundColor: c().hover }}
          >
            <Text
              style={{
                ...fill,
                ...textToken("fileTitle", c().ink),
                numberOfLines: 1,
              }}
            >
              {parsed() ? parsed()!.subject : (message().subject || "(无提交说明)")}
            </Text>
            <If when={msgCopy.copied()}>
              <View style={{ ...row, gap: 3, flexShrink: 0 }}>
                <Icon name="check" size={10} color={c().addInk} />
                <Text style={textToken("captionStrong", c().addInk)}>已复制</Text>
              </View>
            </If>
          </FocusableRow>
          <If when={showAuthorMeta()}>
            <View style={{ ...row, gap: 6, flexShrink: 0 }}>
              <Text style={{ ...textToken("caption", c().ink2), numberOfLines: 1 }}>
                {h.current()!.author}
              </Text>
              <If when={showDateMeta()}>
                <>
                  <Text style={textToken("caption", c().ink3)}>·</Text>
                  <Text style={{ ...textToken("caption", c().ink3), ...tabular, numberOfLines: 1 }}>
                    {h.current()!.date}
                  </Text>
                </>
              </If>
            </View>
          </If>
          <Btn
            id="copyCommitSha"
            accessibilityLabel={"复制提交 " + h.current()!.sha}
            tip="复制完整提交 SHA"
            density="xs"
            style={{
              paddingHorizontal: 6,
              gap: 4,
              flexShrink: 0,
              backgroundColor: c().segTrackBg,
              borderRadius: dim.radiusSm,
            }}
            onPress={() => {
              void props.s.copy(h.current()!.fullSha);
              shaCopy.mark();
            }}
          >
            <View style={{ ...row, gap: 3 }}>
              <If when={shaCopy.copied()}>
                <Icon name="check" size={9.5} color={c().addInk} />
              </If>
              <Text style={{ ...textToken("monoStrong", shaCopy.copied() ? c().addInk : c().ink2), numberOfLines: 1 }}>
                {shaCopy.copied() ? "已复制" : h.current()!.sha}
              </Text>
            </View>
          </Btn>
          <View style={{ ...row, gap: 4, flexShrink: 0 }}>
            <Flyout
              label="提交元数据"
              id="commitMeta"
              open={props.s.popup}
              end
              width={360}
              trigger={
                <Btn
                  id="commitMetaDetail"
                  label="详情"
                  tip="查看完整提交元数据"
                  hasPopup
                  expanded={props.s.popup() === "commitMeta"}
                  density="xs"
                  size={12}
                  style={{ paddingHorizontal: 7 }}
                />
              }
            >
              <View style={{ gap: 8 }}>
                <SectionHeading level={3} style={textToken("sectionTitle", c().ink)}>
                  提交元数据
                </SectionHeading>
                <Scroll style={{ maxHeight: metaMaxHeight() }} smoothWheel>
                  <View style={{ gap: 14, paddingRight: 4 }}>
                    <View style={{ gap: 6 }}>
                      <Text style={textToken("fileListSelected", c().ink)}>
                        {message().subject || "(无提交说明)"}
                      </Text>
                      <If when={hasBody()}>
                        <Text style={textToken("prose", c().ink2)}>{message().body}</Text>
                      </If>
                    </View>
                    <View style={{ gap: 6, borderTopWidth: 1, borderColor: c().lineSoft, paddingTop: 10 }}>
                      <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
                        <Text style={{ ...textToken("captionStrong", c().ink3), width: 48, flexShrink: 0 }}>作者：</Text>
                        <Text style={{ ...fill, ...textToken("caption", c().ink) }}>{h.current()!.author}</Text>
                      </View>
                      <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
                        <Text style={{ ...textToken("captionStrong", c().ink3), width: 48, flexShrink: 0 }}>时间：</Text>
                        <Text style={{ ...fill, ...textToken("mono", c().ink2) }}>{h.current()!.date}</Text>
                      </View>
                      <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
                        <Text style={{ ...textToken("captionStrong", c().ink3), width: 48, flexShrink: 0 }}>SHA：</Text>
                        <Text style={{ ...fill, ...textToken("mono", c().ink2), userSelect: "text" }}>
                          {h.current()!.fullSha}
                        </Text>
                      </View>
                      <If when={hasRefs()}>
                        <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
                          <Text style={{ ...textToken("captionStrong", c().ink3), width: 48, flexShrink: 0 }}>引用：</Text>
                          <Text style={{ ...fill, ...textToken("mono", c().ink2) }}>
                            {h.current()!.refs.join("、")}
                          </Text>
                        </View>
                      </If>
                    </View>
                  </View>
                </Scroll>
                <View
                  style={{
                    ...row,
                    justifyContent: "flex-end",
                    gap: 6,
                    paddingTop: 8,
                    borderTopWidth: 1,
                    borderColor: c().line,
                  }}
                >
                  <Btn
                    icon={shaCopy.copied() ? "check" : "copy"}
                    label={shaCopy.copied() ? "已复制" : "复制 SHA"}
                    color={shaCopy.copied() ? c().addInk : undefined}
                    framed
                    density="xs"
                    onPress={() => {
                      void props.s.copy(h.current()!.fullSha);
                      shaCopy.mark();
                      props.s.popup.set("");
                    }}
                  />
                </View>
              </View>
            </Flyout>
            {props.s.revertAvailable ? (
              <Btn
                id="revertCommit"
                label="回退"
                density="xs"
                size={12}
                tip={props.s.canRevertCommit() ? undefined : "需要干净工作树和普通非合并提交"}
                disabled={!props.s.canRevertCommit()}
                hoverStyle={{ backgroundColor: c().delBg }}
                activeStyle={{ backgroundColor: c().delHi }}
                onPress={props.s.requestRevertCommit}
              />
            ) : null}
          </View>
        </View>
      </If>
    </View>
  );
}

export function SidebarHistoryDetailError(props: { s: State; error: GitError; footer?: JSX.Element | null }) {
  const h = props.s.logState;
  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: dim.barInset, gap: 8, borderColor: c().lineSoft }}>
        <SectionHeading level={2} style={{ ...textToken("sectionTitle", c().ink), numberOfLines: 1 }}>
          变更文件
        </SectionHeading>
      </PanelHeader>
      <EmptyState
        testID="sidebarHistoryDetailError"
        tone="danger"
        divider={false}
        label="提交文件读取失败"
        style={{ ...fill, paddingHorizontal: 20 }}
        actionId="retrySidebarHistoryDetail"
        actionLabel="重试读取"
        onAction={h.retryDetail}
      >
        <Text style={{ ...textToken("caption", c().ink2), textAlign: "center" }}>
          {props.error.reason}
        </Text>
      </EmptyState>
      {props.footer ?? null}
    </View>
  );
}
