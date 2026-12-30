import { patchRanges } from "../ui/patchRanges";
import { createConfirmFocus } from "../ui/inputs";
import { Collapse, delayedLoading, interactionTransition } from "../ui/motion";
import { hasTextPatch, type DiffContent } from "../contracts/diff";
import { formatHeadSummary, pathOf, splitGitPath, type Change, type FileStatus, type ServiceResult } from "../contracts/git";
import { cleanup, computed, effect, keymap, linkedSignal, Text, untracked, View, signal, windowSize, type JSX, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import {
  palette as c,
  controlSize,
  diffMetrics,
  dim,
  fill,
  row,
  scalePx,
  scaledControlHeight,
  scaledDiffLineHeight,
  tabular,
  textScale,
  textToken,
  toolbarTokens,
} from "../design/theme";
import { shortcutBinding, shortcutLabel } from "../design/shortcuts";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import {
  Badge,
  Banner,
  Btn,
  buildSearchDecorations,
  CodeDiffView,
  createCopyFeedback,
  DiffPreview,
  DiffSplitHeaderSkeleton,
  DiffStat,
  FocusableRow,
  Icon,
  PanelHeader,
  RowActionMenu,
  Search,
  searchPatch,
  SectionHeading,
  Segmented,
  ToolbarCluster,
  ToolbarGroup,
  ToolbarSeparator,
  type DiffHunkBounds,
  type DiffPreviewState,
  type DiffSearchMatch,
  type DiffSearchScope,
  type DiffStats,
  type DiffViewRef,
  type RowActionItem,
} from "../ui/controls";

const willDeleteOnDiscard = (file?: FileStatus) =>
  !!file && (file.state.kind === "untracked" || file.state.index === "added");

function DiscardConfirmBanner(p: { focus: ReturnType<typeof createConfirmFocus>; s: State; path: string; willDelete?: boolean }) {
  return (
    <Banner tone="danger" style={{ ...row, flexWrap: "wrap", gap: 8 }}>
      <Text style={{ ...textToken("fileTitle", c().dangerInk), ...fill, minWidth: 180 }}>
        {p.willDelete ? "将永久删除该新增文件，此操作无法恢复。" : "将丢弃该文件的全部未提交改动（含已暂存部分），此操作无法恢复。"}
      </Text>
      <Btn id="cancelDiscard" controlRef={p.focus.cancel} label={t("cancel")} size={12} framed disabled={!!p.s.busy()} density="sm" style={{ backgroundColor: c().surface }} onPress={() => { p.s.cancelDiscard(); p.focus.restore(); }} />
      <Btn id="confirmDiscard" label="确认撤销" size={12} danger disabled={!!p.s.busy()} density="sm" onPress={() => void p.s.discardFile(p.path)} />
    </Banner>
  );
}

function PathButton(p: { s: State; path: string; compact: boolean; blocked?: boolean }) {
  const parts = computed(() => splitGitPath(p.path));
  const copyFeedback = createCopyFeedback();
  return (
    <FocusableRow
      id="diffPath"
      role="button"
      focusable={!!p.path}
      accessibilityLabel={"复制路径 " + p.path}
      tooltip={p.blocked ? p.path + " · 当前差异无法完整确认" : p.path || undefined}
      onPress={() => {
        if (!p.path) return;
        const path = p.path;
        void p.s.copy(path).then((ok) => { if (ok && path === p.path) copyFeedback.mark(); });
      }}
      style={{
        ...row,
        minHeight: dim.minTarget,
        paddingHorizontal: 6,
        paddingVertical: 3,
        marginLeft: -6,
        gap: 9,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        cursor: "default",
        flexShrink: 1,
        minWidth: p.path ? 120 : 0,
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={p.path ? { backgroundColor: c().hover } : undefined}
    >
      <View
        style={{
          width: 28,
          height: 28,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          backgroundColor: copyFeedback.copied() ? c().statusAddedBg : c().subToolbarBg,
          borderWidth: 1,
          borderColor: copyFeedback.copied() ? c().statusAddedBorder : c().lineSoft,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <Icon name={copyFeedback.copied() ? "check" : "document"} size={14} color={copyFeedback.copied() ? c().addInk : c().ink2} />
      </View>
      <View style={{ flexShrink: 1, minWidth: 0 }}>
        <Text style={{ ...textToken("repoAnchor", c().ink), numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
          {parts().name}
        </Text>
        <If when={!!parts().dir || !!p.blocked}>
          <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
            {p.blocked ? "无法完整确认" : parts().dir}
          </Text>
        </If>
      </View>
    </FocusableRow>
  );
}

type EmptyPatchHint = { title: string; detail?: string };
type ComparisonTabs = { options: readonly string[]; active: number; onSelect: (index: number) => void };
type ReviewAction = { label: string; reviewed: boolean; disabled: boolean; onPress: () => void };

function statusBannerLabel(status: Change["status"]): string {
  const labels: Record<string, string> = {
    A: "新增文件 · 展示完整内容",
    D: "已删除文件 · 展示删除前内容",
    R: "已重命名文件 · 展示改动内容",
    C: "已复制文件 · 展示改动内容",
    T: "类型变更文件 · 展示改动内容",
  };
  return labels[status] ?? "";
}
const statusBannerBg = (status: Change["status"]) =>
  status === "A"
    ? c().statusAddedBg
    : status === "D"
      ? c().statusDeletedBg
      : status === "R" || status === "C"
        ? c().statusRenamedBg
        : c().statusModifiedBg;
const statusBannerInk = (status: Change["status"]) =>
  status === "A"
    ? c().statusAddedInk
    : status === "D"
      ? c().statusDeletedInk
      : status === "R" || status === "C"
        ? c().statusRenamedInk
        : c().statusModifiedInk;

const diffNavButtonStyle = () => ({
  paddingHorizontal: 0,
  width: scaledControlHeight("md") - 4,
  height: scaledControlHeight("md") - 4,
  minHeight: scaledControlHeight("md") - 4,
  borderRadius: dim.radius - 1,
  borderWidth: 0,
  flexShrink: 0,
  boxShadow: undefined,
} as const);

const diffNavCountStyle = () => ({
  width: scalePx(toolbarTokens.countWidth),
  height: scaledControlHeight("md") - 2,
  alignItems: "center",
  justifyContent: "center",
  paddingHorizontal: 0,
} as const);

function DiffLayoutToggle(p: { split: () => boolean; onSelect: (split: boolean) => void }) {
  let splitBtn: ViewRef | null = null;
  let unifiedBtn: ViewRef | null = null;
  let unbind: (() => void) | undefined;
  function releaseKeys() {
    unbind?.();
    unbind = undefined;
  }
  cleanup(releaseKeys);
  function select(next: boolean) {
    if (p.split() !== next) p.onSelect(next);
    (next ? splitBtn : unifiedBtn)?.focus();
  }
  function bindKeys() {
    releaseKeys();
    const toggle = () => select(!p.split());
    unbind = keymap.bind(
      {
        ArrowRight: toggle,
        ArrowDown: toggle,
        ArrowLeft: toggle,
        ArrowUp: toggle,
        Home: () => select(true),
        End: () => select(false),
      },
      { forFocus: true },
    );
  }
  return (
    <View
      role="radiogroup"
      accessibilityLabel="差异视图布局"
      onFocusIn={bindKeys}
      onFocusOut={releaseKeys}
      style={{
        ...row,
        gap: 2,
        padding: 1,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().segTrackBorder,
        backgroundColor: c().segTrackBg,
        height: scaledControlHeight("md"),
        flexShrink: 0,
      }}
    >
      <Btn
        id="diffSplitView"
        controlRef={(el) => { splitBtn = el; }}
        role="radio"
        icon="split"
        accessibilityLabel={t("split")}
        accessibilityState={{ checked: p.split(), selected: p.split() }}
        tip="并排查看修改前后"
        selected={p.split()}
        pressed={p.split()}
        color={p.split() ? c().ink : c().ink3}
        style={{
          paddingHorizontal: 0,
          width: scaledControlHeight("md") - 2,
          height: scaledControlHeight("md") - 4,
          minHeight: scaledControlHeight("md") - 4,
          borderRadius: dim.radius - 1,
          borderWidth: p.split() ? 1 : 0,
          borderColor: p.split() ? c().segActiveBorder : "transparent",
          backgroundColor: p.split() ? c().segActiveBg : "transparent",
          boxShadow: p.split() ? c().segmentShadow : undefined,
          flexShrink: 0,
        }}
        onPress={() => select(true)}
      />
      <Btn
        id="diffUnifiedView"
        controlRef={(el) => { unifiedBtn = el; }}
        role="radio"
        icon="unified"
        accessibilityLabel={t("unified")}
        accessibilityState={{ checked: !p.split(), selected: !p.split() }}
        tip="统一查看修改前后"
        selected={!p.split()}
        pressed={!p.split()}
        color={!p.split() ? c().ink : c().ink3}
        style={{
          paddingHorizontal: 0,
          width: scaledControlHeight("md") - 2,
          height: scaledControlHeight("md") - 4,
          minHeight: scaledControlHeight("md") - 4,
          borderRadius: dim.radius - 1,
          borderWidth: !p.split() ? 1 : 0,
          borderColor: !p.split() ? c().segActiveBorder : "transparent",
          backgroundColor: !p.split() ? c().segActiveBg : "transparent",
          boxShadow: !p.split() ? c().segmentShadow : undefined,
          flexShrink: 0,
        }}
        onPress={() => select(false)}
      />
    </View>
  );
}

function DiffChrome(p: {
  s: State;
  path: string;
  fileStatus?: FileStatus;
  readOnly?: boolean;
  asking: boolean;
  switching?: boolean;
  showHeader?: boolean;
  comparisonTabs?: ComparisonTabs;
  isNonText?: boolean;
  reviewAction?: ReviewAction;
  headerExtra?: (paneWidth: () => number) => JSX.Element | null;
  overflowItems?: (paneWidth: () => number) => (RowActionItem | null | undefined)[];
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const s = p.s;
  const discardFocus = createConfirmFocus(() => p.asking);
  const measuredPaneWidth = signal(0);
  const paneWidth = computed(
    () => measuredPaneWidth() || Math.max(0, windowSize().width - (s.measured() ?? s.left())),
  );
  const scale = () => textScale();
  const hasTabs = () => !!p.comparisonTabs;
  const tabsInSecondaryBar = () =>
    hasTabs() && paneWidth() < (p.isNonText ? 560 : 780) * scale();
  // 窄窗把破坏性动作和分块撤销一起收入菜单，让出文件名和换行的位置。
  const discardInMenu = () => !p.readOnly && paneWidth() < 680 * scale();
  const inlineReview = computed(() => paneWidth() >= 580 * scale());
  const showReviewLabel = computed(() => paneWidth() >= 850 * scale());
  const stale = computed(() => !!p.reviewAction && s.review.status(p.path) === "stale");
  const reviewPrimary = computed(
    () => !!p.reviewAction && !p.reviewAction.reviewed && !stale() && !p.reviewAction.disabled && !p.switching,
  );
  const reviewTip = () =>
    (stale() ? "差异可能已变化，请重新审阅" : p.reviewAction?.label ?? "") + "（" + shortcutLabel("reviewFile") + "）";
  const discardBlocked = computed(() => s.discardBlockReason(p.fileStatus));
  const showConflictBadge = () => !p.readOnly && p.fileStatus?.state.kind === "unmerged";
  const allOverflowItems = computed<(RowActionItem | null | undefined)[]>(() => {
    const base = p.overflowItems ? p.overflowItems(paneWidth) : [];
    const items: (RowActionItem | null | undefined)[] = [...base];
    if (p.reviewAction && !inlineReview()) {
      items.unshift({
        id: "reviewFileMenuItem",
        label: stale() ? "重新审阅" : p.reviewAction.label,
        checked: p.reviewAction.reviewed,
        tip: reviewTip(),
        disabled: p.reviewAction.disabled || !!p.switching,
        onSelect: () => p.reviewAction?.onPress(),
      });
    }
    if (discardInMenu()) {
      if (items.some(Boolean)) items.push({ type: "separator" });
      items.push({
        id: "discardFileMenuItem",
        label: t("discard"),
        destructive: true,
        disabled: !!p.switching || !s.capabilities.discard || !!s.busy() || !!discardBlocked(),
        tip: discardBlocked() ?? undefined,
        onSelect: () => s.requestDiscard(p.path),
      });
    }
    return items;
  });
  if (!p.readOnly) {
    cleanup(keymap.bind({
      [shortcutBinding("reviewFile")]: () => {
        const action = p.reviewAction;
        if (action && !action.disabled && !p.switching && s.canUseReviewShortcuts()) action.onPress();
      },
    }, { when: "notEditing" }));
  }
  const showHeader = computed(() => p.showHeader !== false);
  const showInlineTabs = computed(() => hasTabs() && !tabsInSecondaryBar());
  const showSecondaryTabs = computed(() => tabsInSecondaryBar());
  const showInlineDiscard = computed(() => !p.readOnly && !discardInMenu());
  const showConflictBadgeComputed = computed(() => showConflictBadge());
  return (
    <View
      style={{ ...fill, backgroundColor: c().contentBg }}
      onMouseUp={() => s.activeSearchTarget.set("diff")}
      onFocusIn={() => s.activeSearchTarget.set("diff")}
      onLayout={(e) => {
        const next = e.bounds.size.width;
        if (next > 0 && Math.abs(next - measuredPaneWidth()) > 0.5) {
          measuredPaneWidth.set(next);
        }
      }}
    >
      <If when={showHeader()}>
        <>
          <PanelHeader style={{ overflow: "hidden", minHeight: scalePx(diffMetrics.headerMinHeight), paddingVertical: 2, gap: 0, borderColor: c().line, ...s.headerMotion }}>
            <PathButton s={s} path={p.path} compact={paneWidth() < 680 * scale()}
              blocked={!p.readOnly && !!p.fileStatus && !p.switching && !p.reviewAction} />
            <If when={showConflictBadgeComputed()}>
              <Badge label="冲突" tone="del" style={{ flexShrink: 0, marginLeft: 6 }} />
            </If>
            {p.headerExtra?.(paneWidth) ?? null}
            <ToolbarGroup testID="diffActionGroup" gap={6}>
              <If when={!!p.reviewAction && inlineReview()}>
                <Btn
                  id="reviewFile"
                  icon={stale() ? "refresh" : "check"}
                  label={showReviewLabel() ? (p.reviewAction!.reviewed ? "已审阅" : stale() ? "待复核" : "确认审阅") : undefined}
                  tip={reviewTip()}
                  accessibilityLabel={p.reviewAction!.label}
                  tintedMain={reviewPrimary()}
                  selected={p.reviewAction!.reviewed}
                  pressed={p.reviewAction!.reviewed}
                  disabled={p.reviewAction!.disabled || !!p.switching}
                  density="md"
                  weight={600}
                  color={p.reviewAction!.reviewed ? c().addInk : stale() ? c().warnInk : reviewPrimary() ? c().reviewCtaInk : c().ink}
                  style={{
                    paddingHorizontal: 0,
                    width: showReviewLabel() ? scalePx(90) : scaledControlHeight("md"),
                    gap: toolbarTokens.iconGap,
                    flexShrink: 0,
                    borderWidth: 1,
                    borderColor:
                      p.reviewAction!.disabled || p.switching
                        ? c().disabledBorder
                        : p.reviewAction!.reviewed
                          ? c().statusAddedBorder
                          : stale()
                            ? c().warnBorder
                            : reviewPrimary()
                              ? c().reviewCtaBorder
                              : c().secondaryBtnBorder,
                    boxShadow: undefined,
                    borderRadius: toolbarTokens.radius,
                    backgroundColor:
                      p.reviewAction!.disabled || p.switching
                        ? c().disabledBg
                        : p.reviewAction!.reviewed
                          ? c().statusAddedBg
                          : stale()
                            ? c().warnBg
                            : reviewPrimary()
                              ? c().reviewCtaBg
                              : c().secondaryBtnBg,
                  }}
                  hoverStyle={
                    p.reviewAction!.reviewed
                      ? { backgroundColor: c().statusAddedBg, borderColor: c().statusAddedInk }
                      : stale()
                        ? { backgroundColor: c().warnBg, borderColor: c().warnInk }
                        : reviewPrimary()
                          ? { backgroundColor: c().reviewCtaHover, borderColor: c().accentBorder }
                          : !p.reviewAction!.disabled && !p.switching
                            ? { backgroundColor: c().secondaryBtnHover, borderColor: c().lineStrong }
                            : undefined
                  }
                  activeStyle={
                    p.reviewAction!.reviewed
                      ? { backgroundColor: c().statusAddedBorder, borderColor: c().statusAddedInk, boxShadow: undefined }
                      : stale()
                        ? { backgroundColor: c().warnBorder, borderColor: c().warnInk, boxShadow: undefined }
                        : reviewPrimary()
                          ? { backgroundColor: c().reviewCtaActive, borderColor: c().accentBorder, boxShadow: undefined }
                          : { backgroundColor: c().pressed, borderColor: c().lineStrong, boxShadow: undefined }
                  }
                  onPress={() => p.reviewAction?.onPress()}
                />
              </If>
              <If when={showInlineTabs()}>
                <Segmented
                  accessibilityLabel="差异比较范围"
                  options={p.comparisonTabs!.options}
                  active={p.comparisonTabs!.active}
                  onSelect={p.comparisonTabs!.onSelect}
                />
              </If>
              <If when={showInlineDiscard()}>
                <Btn
                  id="discardFile"
                  controlRef={discardFocus.trigger}
                  label={t("discard")}
                  tip={discardBlocked() ?? undefined}
                  disabled={!!p.switching || !s.capabilities.discard || !!s.busy() || !!discardBlocked()}
                  subtle
                  hoverDanger
                  size={12}
                  color={c().ink2}
                  density="md"
                  style={{ flexShrink: 0, paddingHorizontal: 9 }}
                  onPress={() => s.requestDiscard(p.path)}
                />
              </If>
              <RowActionMenu
                id="diffHeaderOverflow"
                popup={s.popup}
                accessibilityLabel="更多差异视图操作"
                items={allOverflowItems()}
              />
            </ToolbarGroup>
          </PanelHeader>
          <If when={showSecondaryTabs()}>
            <View
              testID="diffComparisonSubbar"
              style={{
                ...row,
                height: scalePx(34),
                paddingHorizontal: dim.pad,
                gap: 8,
                backgroundColor: c().subToolbarBg,
                borderBottomWidth: 1,
                borderColor: c().lineSoft,
              }}
            >
              <Segmented
                accessibilityLabel="差异比较范围"
                options={p.comparisonTabs!.options}
                active={p.comparisonTabs!.active}
                onSelect={p.comparisonTabs!.onSelect}
              />
            </View>
          </If>
        </>
      </If>
      <Collapse open={p.asking}>
        <DiscardConfirmBanner focus={discardFocus} s={s} path={p.path} willDelete={willDeleteOnDiscard(p.fileStatus)} />
      </Collapse>
      {p.children}
    </View>
  );
}

export function Diff(p: {
  s: State; file?: Change; truncated?: boolean; fileStatus?: FileStatus; labels?: string[];
  readOnly?: boolean; switching?: boolean; fullContext?: boolean; canExpandContext?: boolean;
  onToggleFullContext?: () => void;
  comparisonTabs?: ComparisonTabs;
  reviewAction?: ReviewAction;
  onDiscardHunk?: (index: number) => void;
}) {
  const s = p.s,
    stats = signal<DiffStats>({ added: 0, deleted: 0, hunks: 0 });
  const hasFile = computed(() => !!p.file);
  const fileKey = computed(() => (p.file ? pathOf(p.file) : ""));
  const peerFiles = computed(() =>
    p.readOnly ? s.logState.files().map(pathOf) : s.overviewFiles().map((item) => item.path),
  );
  const peerIndex = computed(() => {
    const current = fileKey();
    return current ? peerFiles().indexOf(current) : -1;
  });
  const canStepFile = (delta: -1 | 1) => {
    const idx = peerIndex();
    const list = peerFiles();
    return idx >= 0 && idx + delta >= 0 && idx + delta < list.length;
  };
  const stepFile = (delta: -1 | 1) => {
    if (!canStepFile(delta)) return;
    const idx = peerIndex();
    const nextPath = peerFiles()[idx + delta];
    if (!nextPath) return;
    if (p.readOnly) s.logState.path.set(nextPath);
    else s.selected.set(nextPath);
  };
  const activeHunk = linkedSignal<number | null>(() => {
    fileKey();
    return null;
  });
  const hunkBounds = linkedSignal<DiffHunkBounds[]>(() => {
    fileKey();
    return [];
  });
  const scrollY = linkedSignal(() => {
    fileKey();
    return 0;
  });
  const contentHeight = linkedSignal(() => {
    fileKey();
    return 0;
  });
  const patchFilePath = linkedSignal<string | null>(() => {
    fileKey();
    return null;
  });
  const viewportHeight = signal(0);
  const diffBodyWidth = signal(0);
  const diffActiveSide = signal<"old" | "new" | null>(null);
  const hoveredHunk = signal<number | null>(null);
  const searchOpen = signal(false);
  const searchFocus = signal(false);
  const searchQuery = signal("");
  const searchScope = signal<DiffSearchScope>("both");
  const searchCaseSensitive = signal(false);
  const searchWholeWord = signal(false);
  const searchRegex = signal(false);
  const searchMatchIndex = linkedSignal(() => {
    fileKey();
    searchQuery();
    searchScope();
    searchCaseSensitive();
    searchWholeWord();
    searchRegex();
    return 0;
  });
  let diffRef: DiffViewRef | undefined;
  let hunkSyncTimer: ReturnType<typeof setTimeout> | undefined;
  let hunkOpSeq = 0;
  cleanup(() => {
    if (hunkSyncTimer !== undefined) clearTimeout(hunkSyncTimer);
  });
  function syncPatchPath(ref: DiffViewRef) {
    void ref.files().then(
      (list) => {
        if (ref === diffRef) patchFilePath.set(list[0]?.path ?? "");
      },
      () => undefined,
    );
  }
  function syncCurrentHunk(ref: DiffViewRef) {
    if (hunkSyncTimer !== undefined) clearTimeout(hunkSyncTimer);
    hunkSyncTimer = setTimeout(() => {
      hunkSyncTimer = undefined;
      if (ref !== diffRef) return;
      const seq = ++hunkOpSeq;
      void ref.currentHunk().then(
        (idx) => {
          if (ref === diffRef && seq === hunkOpSeq) activeHunk.set(idx);
        },
        () => undefined,
      );
    }, 60);
  }
  function navigateHunk(dir: "prev" | "next") {
    s.activeSearchTarget.set("diff");
    const ref = diffRef;
    if (!ref || stats().hunks <= 0) return;
    if (hunkSyncTimer !== undefined) {
      clearTimeout(hunkSyncTimer);
      hunkSyncTimer = undefined;
    }
    const seq = ++hunkOpSeq;
    const promise = dir === "next" ? ref.nextHunk() : ref.previousHunk();
    void promise.then(
      (idx) => {
        if (ref === diffRef && seq === hunkOpSeq) activeHunk.set(idx);
      },
      () => undefined,
    );
  }
  // 复制、编辑、局部撤销共享 Git 的 @@ 范围。导航使用 NSH 变更编号，
  // 仅两种编号一一对应时才允许从导航推断当前 Git 范围。
  const headers = computed(() => patchRanges(p.file?.patch ?? ""));
  const hunkCount = computed(() => stats().hunks);
  const activeRange = computed(() => headers().length === hunkCount() ? activeHunk() : null);
  const hasHunks = computed(() => hunkCount() > 0);
  const hunkLabel = computed(() => {
    const total = hunkCount();
    const idx = activeHunk();
    return idx !== null && idx >= 0 && idx < total ? `${idx + 1}/${total}` : `${total} 处`;
  });
  const activeHunkRect = computed(() => {
    if (hunkCount() <= 1) return null;
    const idx = activeHunk();
    if (idx === null) return null;
    const hit = hunkBounds().find((item) => item.index === idx);
    if (!hit) return null;
    const top = hit.bounds.origin.y - scrollY();
    const height = hit.bounds.size.height;
    const vh = viewportHeight();
    if (height <= 0 || top + height <= 0 || (vh > 0 && top >= vh)) return null;
    return { top, height };
  });
  const showLoading = delayedLoading(() => !!p.switching);
  const asking = computed(() => !p.readOnly && !!fileKey() && s.discardTarget() === fileKey());
  const supportsSplit = computed(() => !!p.file && supportsSplitDiff(p.file.status));
  const split = computed(() => supportsSplit() && s.pref().split);
  const isExpanded = computed(() => (p.onToggleFullContext ? !!p.fullContext : false));
  const canExpand = computed(() => p.onToggleFullContext ? !!p.canExpandContext : false);
  const searchResult = computed(() => {
    const patch = p.file?.patch ?? "";
    if (!searchOpen() || !searchQuery()) return null;
    return searchPatch(patch, searchQuery(), {
      scope: searchScope(),
      caseSensitive: searchCaseSensitive(),
      wholeWord: searchWholeWord(),
      regex: searchRegex(),
    });
  });
  const searchMatches = computed(() => searchResult()?.matches ?? []);
  const searchInvalidRegex = computed(() => searchResult()?.invalidRegex ?? null);
  const searchPlaceholder = computed(() => {
    if (!split()) return "搜索差异内容";
    const sc = searchScope();
    if (sc === "old") return "搜索修改前";
    if (sc === "new") return "搜索修改后";
    return "搜索修改前与修改后";
  });
  const searchFloatRight = computed(() => {
    if (split() && searchScope() === "old" && diffBodyWidth() > 0) {
      return Math.round(diffBodyWidth() / 2) + 12;
    }
    return 12;
  });
  const searchFloatMaxWidth = computed(() => {
    const w = diffBodyWidth();
    if (w <= 0) return 440;
    const available = split() ? Math.round(w / 2) - 24 : w - 24;
    return Math.max(260, Math.min(480, available));
  });
  const activeSearchIndex = computed(() => {
    const list = searchMatches();
    if (!list.length) return -1;
    const raw = searchMatchIndex();
    return ((raw % list.length) + list.length) % list.length;
  });
  const searchDecorations = computed(() => {
    const list = searchMatches();
    if (!list.length) return [];
    return buildSearchDecorations(
      list,
      activeSearchIndex(),
      searchScope(),
      patchFilePath(),
      {
        match: { backgroundColor: c().searchMatchBg, borderRadius: 2 },
        active: { backgroundColor: c().searchActiveBg, borderRadius: 2 },
        activeLine: { backgroundColor: c().accentSoft },
      },
    );
  });
  function scrollToMatch(match: DiffSearchMatch) {
    const ref = diffRef;
    const res = searchResult();
    if (!ref || !res) return;
    const rowHeight = scaledDiffLineHeight(s.codeFontSize());
    const sepHeight = Math.max(rowHeight + diffMetrics.hunkHeaderExtra, scalePx(diffMetrics.hunkHeaderMinHeight));
    const rowIdx = split() ? match.splitRow : match.unifiedRow;
    const totalRows = split() ? res.totalSplitRows : res.totalUnifiedRows;
    const estimatedTotal = res.totalSeparators * sepHeight + totalRows * rowHeight;
    let rawY = match.separatorsBefore * sepHeight + rowIdx * rowHeight;
    const actualTotal = contentHeight();
    if (s.pref().wrap && actualTotal > 0 && estimatedTotal > 0) {
      rawY = (rawY / estimatedTotal) * actualTotal;
    }
    const vh = viewportHeight();
    const targetY = Math.max(0, Math.round(rawY - (vh > 0 ? vh / 2 : 120) + rowHeight / 2));
    ref.setScrollOffset({ x: 0, y: targetY });
  }
  function stepSearch(delta: 1 | -1) {
    const list = searchMatches();
    if (!list.length) return;
    const next = (activeSearchIndex() + delta + list.length) % list.length;
    searchMatchIndex.set(next);
    scrollToMatch(list[next]);
  }
  function openSearch(preferredScope?: DiffSearchScope) {
    if (preferredScope) {
      searchScope.set(preferredScope);
    } else if (split()) {
      searchScope.set(diffActiveSide() ?? "new");
    } else {
      const st = p.file?.status;
      searchScope.set(st === "D" ? "old" : st === "A" ? "new" : "both");
    }
    searchOpen.set(true);
    searchFocus.set(false);
    queueMicrotask(() => searchFocus.set(true));
  }
  function closeSearch() {
    searchOpen.set(false);
    searchFocus.set(false);
  }
  let lastDiffSearchSeq = untracked(() => s.diffSearchRequestSeq());
  effect(() => {
    const seq = s.diffSearchRequestSeq();
    if (seq !== lastDiffSearchSeq) {
      lastDiffSearchSeq = seq;
      if (hasFile()) openSearch();
    }
  });
  effect(() => {
    if (!searchOpen()) return;
    cleanup(
      keymap.bind(
        {
          escape: () => {
            closeSearch();
          },
          enter: () => {
            stepSearch(1);
          },
          "shift+enter": () => {
            stepSearch(-1);
          },
        },
        { when: "always" },
      ),
    );
  });
  effect(() => {
    if (!searchOpen()) return;
    const list = searchMatches();
    if (!list.length) return;
    scrollToMatch(list[0]);
  });
  // 代码字号变化时按比例校正滚动位置并重新同步当前差异块位置，确保缩放后阅读锚点稳定。
  let lastCodeRowHeight = untracked(() => scaledDiffLineHeight(s.codeFontSize()));
  effect(() => {
    const nextRowHeight = scaledDiffLineHeight(s.codeFontSize());
    if (nextRowHeight === lastCodeRowHeight) return;
    const prevRowHeight = lastCodeRowHeight;
    lastCodeRowHeight = nextRowHeight;
    const ref = diffRef;
    if (!ref) return;
    const currentTop = untracked(() => scrollY());
    if (currentTop > 0 && prevRowHeight > 0) {
      const scaledTop = Math.max(0, Math.round((currentTop / prevRowHeight) * nextRowHeight));
      queueMicrotask(() => {
        if (ref === diffRef) ref.setScrollOffset({ x: 0, y: scaledTop });
      });
    }
    if (untracked(() => stats().hunks > 0)) {
      syncCurrentHunk(ref);
    }
  });
  // 相同文件切换上下文时，保持首个可见改动与视口上沿的距离。
  // 原生布局就绪后只校正一次。切文件、切比较层或改动内容变化时放弃校正。
  let restoreContext: ((bounds: DiffHunkBounds[]) => void) | undefined;
  function toggleExpand() {
    restoreContext = undefined;
    const ref = diffRef;
    const top = scrollY();
    const previous = hunkBounds();
    const anchor = previous.find(({ bounds }) =>
      bounds.origin.y + bounds.size.height > top && bounds.origin.y < top + viewportHeight(),
    );
    if (ref && anchor && !p.truncated && !p.switching) {
      const source = p.file;
      const scope = p.readOnly ? s.logState.info() : s.overview();
      const mode = p.comparisonTabs?.active;
      const expanded = isExpanded();
      restoreContext = (bounds) => {
        if (p.file === source || p.switching) return;
        restoreContext = undefined;
        if (ref !== diffRef || p.truncated || expanded === isExpanded() ||
            scope !== (p.readOnly ? s.logState.info() : s.overview()) ||
            mode !== p.comparisonTabs?.active || bounds.length !== previous.length) return;
        const next = bounds.find((hit) => hit.index === anchor.index);
        if (!next) return;
        ref.setScrollOffset({ x: 0, y: Math.max(0, top + next.bounds.origin.y - anchor.bounds.origin.y) });
      };
    }
    p.onToggleFullContext?.();
  }
  cleanup(
    keymap.bind(
      {
        [shortcutBinding("diffContext")]: () => {
          if (canExpand()) toggleExpand();
        },
        [shortcutBinding("diffPrevHunk")]: () => {
          navigateHunk("prev");
        },
        [shortcutBinding("diffNextHunk")]: () => {
          navigateHunk("next");
        },
      },
      { when: "notEditing" },
    ),
  );

  // 窄栏下保留一键换行。比较范围内联时，给三段选择器留出空间。
  const inlineWrap = (width: number) => {
    const available = width / textScale();
    return available >= 580 && (!p.comparisonTabs || available < 780 || available >= 1100);
  };

  function content() {
    const f = () => p.file!;
    const currentPatch = () => f().patch;
    // 切换文件时重建原生差异视图，避免沿用上一份补丁的高亮状态。
    function renderPatch(path: string) {
      diffRef = undefined;
      restoreContext = undefined;
      hunkOpSeq++;
      if (!path) return null;
      function copyBlock(index: number) {
        const header = headers()[index];
        if (!header || p.switching || p.truncated || path !== fileKey()) return;
        const block = currentPatch().slice(header.index, headers()[index + 1]?.index);
        void s.copy(block, path + " · 差异块 " + (index + 1));
      }
      return (
        <View
          testID="diffViewport"
          style={{ ...fill, overflow: "hidden" }}
          onLayout={(e) => {
            const w = e.bounds.size.width;
            if (w > 0 && Math.abs(w - diffBodyWidth()) > 0.5) diffBodyWidth.set(w);
          }}
          onPressDown={(e) => {
            s.activeSearchTarget.set("diff");
            if (split() && diffBodyWidth() > 0) {
              diffActiveSide.set(e.position.x < diffBodyWidth() / 2 ? "old" : "new");
            } else {
              diffActiveSide.set(null);
            }
          }}
          onMouseUp={(e) => {
            s.activeSearchTarget.set("diff");
            if (split() && diffBodyWidth() > 0) {
              diffActiveSide.set(e.position.x < diffBodyWidth() / 2 ? "old" : "new");
            } else {
              diffActiveSide.set(null);
            }
          }}
        >
          <CodeDiffView
            diffRef={(ref) => {
              diffRef = ref;
              syncPatchPath(ref);
            }}
            fontSize={s.codeFontSize()}
            decorations={searchDecorations()}
            onStatsChange={(next) => {
              stats.set(next);
              if (diffRef) syncPatchPath(diffRef);
              if (next.hunks <= 0) activeHunk.set(null);
              else if (diffRef) syncCurrentHunk(diffRef);
            }}
            onScroll={(e) => {
              scrollY.set(e.offset.y);
              contentHeight.set(e.contentSize.height);
              viewportHeight.set(e.size.height);
              if (diffRef && stats().hunks > 0) syncCurrentHunk(diffRef);
            }}
            onHunkBoundsChange={(bounds) => {
              hunkBounds.set(bounds);
              restoreContext?.(bounds);
            }}
            patch={currentPatch()}
            renderSeparator={(sep) => (
              <View
                onMouseEnter={() => hoveredHunk.set(sep.gap)}
                onMouseLeave={() => {
                  if (hoveredHunk() === sep.gap) hoveredHunk.set(null);
                }}
                style={{
                  ...row,
                  height: Math.max(
                    scaledDiffLineHeight(s.codeFontSize()) + diffMetrics.hunkHeaderExtra,
                    scalePx(diffMetrics.hunkHeaderMinHeight),
                  ),
                  paddingHorizontal: dim.pad,
                  backgroundColor: c().diffHunkBg,
                  borderTopWidth: 1,
                  borderBottomWidth: 1,
                  borderColor: c().diffHunkBorder,
                  gap: 8,
                }}
              >
                <Text style={{ ...fill, ...textToken("monoStrong", c().diffHunkInk), numberOfLines: 1 }}>
                  {headers()[sep.gap]?.label ?? sep.header}
                </Text>
                <View
                  style={{
                    ...row,
                    gap: 2,
                    flexShrink: 0,
                    opacity: hoveredHunk() === sep.gap ? 1 : 0.72,
                    ...interactionTransition("hover", "opacity"),
                  }}
                >
                  <If when={!!p.onDiscardHunk && !!headers()[sep.gap]}>
                    <Btn
                      id={"discardHunk-" + sep.gap}
                      icon="undo"
                      density="xs"
                      hoverDanger
                      accessibilityLabel={"撤销代码块 " + (sep.gap + 1)}
                      tip="撤销此范围内的所有未暂存更改…"
                      color={c().ink3}
                      disabled={p.switching || p.truncated || !!s.busy()}
                      style={{ paddingHorizontal: 0 }}
                      onPress={() => {
                        if (!p.switching && !p.truncated && path === fileKey()) p.onDiscardHunk?.(sep.gap);
                      }}
                    />
                  </If>
                  <If when={s.externalToolsAvailable && !p.readOnly}>
                    <Btn
                      id={"openHunk-" + sep.gap}
                      icon="document"
                      density="xs"
                      accessibilityLabel={"在编辑器中打开差异块 " + (sep.gap + 1)}
                      tip="在编辑器中打开此处"
                      color={c().ink3}
                      disabled={p.switching}
                      style={{ paddingHorizontal: 0 }}
                      onPress={() => {
                        if (p.switching || path !== fileKey()) return;
                        void s.openExternal("editor", undefined, path, headers()[sep.gap]?.line);
                      }}
                    />
                  </If>
                  <Btn
                    id={"copyHunk-" + sep.gap}
                    icon="copy"
                    density="xs"
                    accessibilityLabel={"复制差异块 " + (sep.gap + 1)}
                    tip={p.truncated ? "差异已截断，无法复制完整差异块" : "复制此差异块"}
                    color={c().ink3}
                    disabled={p.truncated || p.switching || !headers()[sep.gap]}
                    style={{ paddingHorizontal: 0 }}
                    onPress={() => copyBlock(sep.gap)}
                  />
                  {canExpand() && !isExpanded() && (p.onToggleFullContext || sep.gap > 0) ? (
                    <Btn
                      label="展开省略的上下文"
                      color={c().ink3}
                      size={12}
                      density="xs"
                      onPress={toggleExpand}
                    />
                  ) : null}
                </View>
              </View>
            )}
            language={path}
            layout={split() ? "split" : "unified"}
            softWrap={s.pref().wrap}
          />
          <If when={!!activeHunkRect()}>
            <View
              testID="diffActiveHunkHighlight"
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: activeHunkRect()?.top ?? 0,
                height: activeHunkRect()?.height ?? 0,
                borderTopWidth: 1,
                borderBottomWidth: 1,
                borderColor: c().lineSoft,
                pointerEvents: "none",
              }}
            >
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: 2,
                  backgroundColor: c().selectionBar,
                  opacity: 0.85,
                  pointerEvents: "none",
                }}
              />
            </View>
          </If>
          <If when={searchOpen()}>
            <View
              testID="diffSearchBar"
              onMouseUp={() => s.activeSearchTarget.set("diff")}
              style={{
                position: "absolute",
                top: 8,
                right: searchFloatRight(),
                maxWidth: searchFloatMaxWidth(),
                ...row,
                paddingHorizontal: 8,
                paddingVertical: 4,
                gap: 4,
                borderRadius: dim.radiusMd,
                borderCurve: "continuous",
                borderWidth: 1,
                borderColor: searchInvalidRegex() ? c().delInk : c().lineStrong,
                backgroundColor: c().overlayBg,
                boxShadow: c().overlayShadow,
              }}
              focusWithinStyle={{
                borderColor: searchInvalidRegex() ? c().delInk : c().focusRing,
              }}
            >
              <View style={{ ...fill, minWidth: 116 }}>
                <Search
                  id="diffSearchInput"
                  value={searchQuery}
                  focus={searchFocus()}
                  density="sm"
                  bare
                  invalid={!!searchInvalidRegex()}
                  hint={searchPlaceholder()}
                  accessibilityLabel={searchPlaceholder()}
                />
              </View>
              <Text
                testID="diffSearchCounter"
                style={{
                  ...textToken(
                    "captionStrong",
                    searchInvalidRegex() || (searchQuery() && searchMatches().length === 0)
                      ? c().delInk
                      : c().ink3,
                  ),
                  ...tabular,
                  paddingHorizontal: 3,
                  flexShrink: 0,
                }}
              >
                {!searchQuery()
                  ? ""
                  : searchInvalidRegex()
                    ? "正则错误"
                    : searchMatches().length > 0
                      ? `${activeSearchIndex() + 1}/${searchMatches().length}${searchResult()?.truncated ? "+" : ""}`
                      : "0/0"}
              </Text>
              <View style={{ width: 1, height: 14, backgroundColor: c().lineSoft, marginHorizontal: 1, flexShrink: 0 }} />
              <Btn
                id="diffSearchCase"
                label="Aa"
                size={12}
                density="xs"
                selected={searchCaseSensitive()}
                pressed={searchCaseSensitive()}
                color={searchCaseSensitive() ? c().accent : c().ink2}
                tip="区分大小写"
                accessibilityLabel="区分大小写"
                style={{
                  paddingHorizontal: 5,
                  borderRadius: dim.radiusSm,
                  backgroundColor: searchCaseSensitive() ? c().accentSoft : "transparent",
                  flexShrink: 0,
                }}
                onPress={() => searchCaseSensitive.set(!searchCaseSensitive())}
              />
              <Btn
                id="diffSearchWord"
                label="ab"
                size={12}
                density="xs"
                selected={searchWholeWord()}
                pressed={searchWholeWord()}
                color={searchWholeWord() ? c().accent : c().ink2}
                tip="全字匹配"
                accessibilityLabel="全字匹配"
                style={{
                  paddingHorizontal: 5,
                  borderRadius: dim.radiusSm,
                  backgroundColor: searchWholeWord() ? c().accentSoft : "transparent",
                  flexShrink: 0,
                }}
                onPress={() => searchWholeWord.set(!searchWholeWord())}
              />
              <Btn
                id="diffSearchRegex"
                label=".*"
                size={12}
                density="xs"
                selected={searchRegex()}
                pressed={searchRegex()}
                color={searchRegex() ? c().accent : c().ink2}
                tip="使用正则表达式"
                accessibilityLabel="使用正则表达式"
                style={{
                  paddingHorizontal: 5,
                  borderRadius: dim.radiusSm,
                  backgroundColor: searchRegex() ? c().accentSoft : "transparent",
                  flexShrink: 0,
                }}
                onPress={() => searchRegex.set(!searchRegex())}
              />
              <View style={{ width: 1, height: 14, backgroundColor: c().lineSoft, marginHorizontal: 1, flexShrink: 0 }} />
              <Btn
                id="diffSearchPrev"
                icon="up"
                density="xs"
                tip="上一个匹配（Shift+Enter）"
                accessibilityLabel="上一个匹配"
                disabled={searchMatches().length === 0}
                style={{ paddingHorizontal: 0, borderRadius: dim.radiusSm, flexShrink: 0 }}
                onPress={() => stepSearch(-1)}
              />
              <Btn
                id="diffSearchNext"
                icon="down"
                density="xs"
                tip="下一个匹配（Enter）"
                accessibilityLabel="下一个匹配"
                disabled={searchMatches().length === 0}
                style={{ paddingHorizontal: 0, borderRadius: dim.radiusSm, flexShrink: 0 }}
                onPress={() => stepSearch(1)}
              />
              <Btn
                id="diffSearchClose"
                icon="close"
                density="xs"
                tip="关闭搜索（Esc）"
                accessibilityLabel="关闭差异搜索"
                style={{ paddingHorizontal: 0, borderRadius: dim.radiusSm, flexShrink: 0 }}
                onPress={closeSearch}
              />
            </View>
          </If>
        </View>
      );
    }

    return (
      <DiffChrome
        s={s}
        path={fileKey()}
        fileStatus={p.fileStatus}
        readOnly={p.readOnly}
        asking={asking()}
        switching={p.switching}
        comparisonTabs={p.comparisonTabs}
        reviewAction={p.reviewAction}
        headerExtra={(paneWidth) => {
          const compactToggles = computed(
            () => paneWidth() < (p.comparisonTabs ? 1100 : 800) * textScale(),
          );
          const compactLayout = computed(() => paneWidth() < 420 * textScale());
          const compactLoading = computed(() => showLoading() && paneWidth() < 560 * textScale());
          const showHunkNav = computed(() => hasHunks() && paneWidth() >= 360 * textScale());
          const showHunkCounter = computed(() => hasHunks() && paneWidth() >= 520 * textScale());
          const showFileNav = computed(() => peerFiles().length > 1 && paneWidth() >= (p.comparisonTabs ? 1110 : 900) * textScale());
          const showSearchBtn = computed(() => paneWidth() >= 420 * textScale());
          const showSplitSegmented = computed(() => supportsSplit() && !compactLayout());
          const showExpandBtn = computed(() => canExpand() && !compactToggles());
          const showWrapBtn = computed(() => inlineWrap(paneWidth()));
          const pathHasSecondLine = computed(() => {
            const dir = splitGitPath(fileKey()).dir;
            const blocked = !p.readOnly && !!p.fileStatus && !p.switching && !p.reviewAction;
            return !!dir || blocked;
          });
          return (
            <View style={{ ...fill, ...row, gap: 0, minWidth: 0 }}>
              <View
                style={{
                  ...row,
                  gap: 6,
                  marginLeft: 10,
                  marginRight: 8,
                  paddingBottom: pathHasSecondLine() ? scalePx(17) : 0,
                  flexShrink: 0,
                }}
              >
                <If
                  when={compactLoading()}
                  else={
                    <>
                      <DiffStat
                        added={stats().added}
                        deleted={stats().deleted}
                        blocks={paneWidth() >= 760 * textScale()}
                      />
                      <If when={showLoading()}>
                        <Text role="status" accessibilityLiveRegion="polite" style={{ ...textToken("caption", c().ink2), flexShrink: 0 }}>
                          正在读取差异…
                        </Text>
                      </If>
                    </>
                  }
                >
                  <Text role="status" accessibilityLiveRegion="polite" style={{ ...textToken("caption", c().ink2), flexShrink: 0 }}>
                    读取中…
                  </Text>
                </If>
              </View>
              <View style={fill} />
              <If when={showSearchBtn()}>
                <ToolbarGroup testID="diffSearchGroup">
                  <Btn
                    id="diffSearchToggle"
                    icon="search"
                    density="md"
                    selected={searchOpen()}
                    pressed={searchOpen()}
                    tip={`搜索差异内容（${shortcutLabel("search")}）`}
                    accessibilityLabel="搜索差异内容"
                    style={{ paddingHorizontal: 0, width: scaledControlHeight("md"), flexShrink: 0 }}
                    onPress={() => (searchOpen() ? closeSearch() : openSearch())}
                  />
                </ToolbarGroup>
              </If>
              <If when={showSearchBtn() && (showFileNav() || showHunkNav() || showSplitSegmented() || showExpandBtn() || showWrapBtn())}>
                <ToolbarSeparator testID="diffSepSearchNav" compact={paneWidth() < 760 * textScale()} />
              </If>
              <If when={showFileNav() || showHunkNav()}>
                <ToolbarGroup testID="diffNavGroup" gap={6}>
                  <If when={showFileNav()}>
                    <ToolbarCluster testID="diffFileNav" tone="subtle" gap={1} paddingHorizontal={1}>
                      <Btn
                        id="diffPrevFile"
                        icon="left"
                        density="md"
                        tip={
                          peerIndex() > 0
                            ? `上一个文件（${peerIndex()}/${peerFiles().length}）`
                            : "已是第一个文件"
                        }
                        accessibilityLabel="上一个文件"
                        disabled={!canStepFile(-1)}
                        style={diffNavButtonStyle()}
                        onPress={() => stepFile(-1)}
                      />
                      <View style={diffNavCountStyle()}>
                        <Text
                          testID="diffFilePosition"
                          style={{
                            ...textToken("monoStrong", c().ink2),
                            textAlign: "center",
                            numberOfLines: 1,
                          }}
                        >
                          {peerIndex() + 1}/{peerFiles().length}
                        </Text>
                      </View>
                      <Btn
                        id="diffNextFile"
                        icon="right"
                        density="md"
                        tip={
                          peerIndex() >= 0 && peerIndex() < peerFiles().length - 1
                            ? `下一个文件（${peerIndex() + 2}/${peerFiles().length}）`
                            : "已是最后一个文件"
                        }
                        accessibilityLabel="下一个文件"
                        disabled={!canStepFile(1)}
                        style={diffNavButtonStyle()}
                        onPress={() => stepFile(1)}
                      />
                    </ToolbarCluster>
                  </If>
                  <If when={showHunkNav()}>
                    <ToolbarCluster testID="diffHunkNav" tone="subtle" gap={1} paddingHorizontal={1}>
                      <Btn
                        id="diffPrevHunk"
                        icon="up"
                        density="md"
                        tip={`上一处更改（${shortcutLabel("diffPrevHunk")}）`}
                        accessibilityLabel="上一处更改"
                        disabled={!!p.switching}
                        style={diffNavButtonStyle()}
                        onPress={() => navigateHunk("prev")}
                      />
                      <If when={showHunkCounter()}>
                        <View
                          testID={activeHunk() === null ? undefined : "diffHunkBadge-" + activeHunk()}
                          style={diffNavCountStyle()}
                        >
                          <Text
                            testID="diffHunkCounter"
                            style={{
                              ...textToken("monoStrong", c().ink2),
                              textAlign: "center",
                              numberOfLines: 1,
                            }}
                          >
                            {hunkLabel()}
                          </Text>
                        </View>
                      </If>
                      <Btn
                        id="diffNextHunk"
                        icon="down"
                        density="md"
                        tip={`下一处更改（${shortcutLabel("diffNextHunk")}）`}
                        accessibilityLabel="下一处更改"
                        disabled={!!p.switching}
                        style={diffNavButtonStyle()}
                        onPress={() => navigateHunk("next")}
                      />
                    </ToolbarCluster>
                  </If>
                </ToolbarGroup>
              </If>
              <If when={(showFileNav() || showHunkNav()) && (showSplitSegmented() || showExpandBtn() || showWrapBtn())}>
                <ToolbarSeparator testID="diffSepNavView" compact={paneWidth() < 760 * textScale()} />
              </If>
              <If when={showSplitSegmented() || showExpandBtn() || showWrapBtn()}>
                <ToolbarGroup testID="diffViewGroup" gap={4}>
                  <If when={showSplitSegmented()}>
                    <DiffLayoutToggle split={split} onSelect={(next) => s.save({ split: next })} />
                  </If>
                  <If when={showExpandBtn()}>
                    <Btn
                      id="toggleFullContext"
                      icon="expand"
                      accessibilityLabel={isExpanded() ? "恢复默认上下文" : "显示完整上下文"}
                      tip={`${isExpanded() ? "恢复默认上下文" : "显示完整上下文"}（${shortcutLabel("diffContext")}）`}
                      selected={isExpanded()}
                      pressed={isExpanded()}
                      density="md"
                      style={{ flexShrink: 0, paddingHorizontal: 0, width: scaledControlHeight("md") }}
                      onPress={toggleExpand}
                    />
                  </If>
                  <If when={showWrapBtn()}>
                    <Btn
                      id="diffWrapToggle"
                      icon="wrap"
                      accessibilityLabel={t("wrap")}
                      tip={`切换自动换行（${shortcutLabel("diffWrap")}）`}
                      selected={s.pref().wrap}
                      pressed={s.pref().wrap}
                      density="md"
                      style={{ paddingHorizontal: 0, width: scaledControlHeight("md"), flexShrink: 0 }}
                      onPress={() => s.save({ wrap: !s.pref().wrap })}
                    />
                  </If>
                </ToolbarGroup>
              </If>
              <If when={showSearchBtn() || showFileNav() || showHunkNav() || showSplitSegmented() || showExpandBtn() || showWrapBtn()}>
                <ToolbarSeparator testID="diffSepViewActions" compact={paneWidth() < 760 * textScale()} />
              </If>
            </View>
          );
        }}
        overflowItems={(paneWidth) => {
          const compactToggles = paneWidth() < (p.comparisonTabs ? 1100 : 800) * textScale();
          const compactLayout = paneWidth() < 420 * textScale();
          const compactHunkNav = paneWidth() < 360 * textScale();
          const compactFileNav = paneWidth() < (p.comparisonTabs ? 1110 : 900) * textScale();
          const items: (RowActionItem | null | undefined)[] = [];
          if (p.onDiscardHunk && activeRange() !== null) items.push({
            id: "discardActiveHunkMenuItem", label: "撤销当前代码块", destructive: true,
            disabled: !!p.switching || !!s.busy(),
            onSelect: () => { const index = activeRange(); if (index !== null && !p.switching) p.onDiscardHunk?.(index); },
          });
          if (s.externalToolsAvailable && !p.readOnly) items.push({
            id: "openDiffEditor", label: "在编辑器中打开", disabled: !!p.switching || !p.file,
            onSelect: () => {
              if (p.switching || !p.file) return;
              const index = activeRange();
              const line = index === null ? undefined : headers()[index]?.line;
              void s.openExternal("editor", undefined, pathOf(p.file), line);
            },
          });
          // 复制当前实际显示的补丁；截断预览必须明确标示，切换时禁止复制旧文件。
          items.push({
            id: "copyDiffMenuItem",
            label: p.truncated ? "复制已显示差异（已截断）" : "复制当前差异",
            disabled: !!p.switching || !p.file?.patch,
            onSelect: () => {
              const file = p.file;
              if (p.switching || !file?.patch) return;
              const truncated = p.truncated ? "（已截断）" : "";
              void s.copy(file.patch, `差异${truncated} · ${pathOf(file)}`);
            },
          });
          // 窄窗口下保留文件导航入口，与宽窗口使用相同的选择逻辑。
          if (peerFiles().length > 1 && compactFileNav) {
            items.push({
              id: "diffPrevFileMenuItem",
              label: "上一个文件",
              disabled: !canStepFile(-1),
              onSelect: () => stepFile(-1),
            }, {
              id: "diffNextFileMenuItem",
              label: "下一个文件",
              disabled: !canStepFile(1),
              onSelect: () => stepFile(1),
            });
          }
          if (compactLayout) {
            items.push({ type: "separator" });
            items.push({
              id: "diffSearchMenuItem",
              label: searchOpen() ? "关闭差异搜索" : "搜索差异内容",
              checked: searchOpen(),
              onSelect: () => (searchOpen() ? closeSearch() : openSearch()),
            });
            items.push({ type: "separator" });
          }
          if (hasHunks() && compactHunkNav) {
            items.push({
              id: "diffPrevHunkMenuItem",
              label: "上一处更改",
              disabled: !!p.switching,
              onSelect: () => navigateHunk("prev"),
            });
            items.push({
              id: "diffNextHunkMenuItem",
              label: "下一处更改",
              disabled: !!p.switching,
              onSelect: () => navigateHunk("next"),
            });
            items.push({ type: "separator" });
          }
          if (supportsSplit() && compactLayout) {
            items.push({
              id: "diffSplitMenuItem",
              label: t("split"),
              checked: split(),
              onSelect: () => s.save({ split: true }),
            });
            items.push({
              id: "diffUnifiedMenuItem",
              label: t("unified"),
              checked: !split(),
              onSelect: () => s.save({ split: false }),
            });
            items.push({ type: "separator" });
          }
          if (canExpand() && compactToggles) {
            items.push({
              id: "toggleFullContextMenuItem",
              label: isExpanded() ? "默认上下文" : "完整上下文",
              checked: isExpanded(),
              onSelect: toggleExpand,
            });
          }
          if (!inlineWrap(paneWidth())) {
            items.push({
              id: "toggleWrapMenuItem",
              label: t("wrap"),
              checked: s.pref().wrap,
              onSelect: () => s.save({ wrap: !s.pref().wrap }),
            });
          }
          return items;
        }}
      >
        <View style={fill}>
          <If
            when={split()}
            else={
              <If when={!!p.file && (p.file.status !== "M" || p.fileStatus?.state.kind === "unmerged")}>
                <View
                  style={{
                    ...row,
                    paddingHorizontal: 16,
                    height: controlSize.lg.height,
                    gap: 7,
                    backgroundColor:
                      p.fileStatus?.state.kind === "unmerged"
                        ? c().statusConflictBg
                        : statusBannerBg(p.file!.status),
                    borderBottomWidth: 1,
                    borderColor: c().lineSoft,
                  }}
                >
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor:
                        p.fileStatus?.state.kind === "unmerged"
                          ? c().statusConflictInk
                          : statusBannerInk(p.file!.status),
                    }}
                  />
                  <Text
                    style={textToken(
                      "captionStrong",
                      p.fileStatus?.state.kind === "unmerged"
                        ? c().statusConflictInk
                        : statusBannerInk(p.file!.status),
                    )}
                  >
                    {p.fileStatus?.state.kind === "unmerged"
                      ? "存在合并冲突 · 请先解决冲突"
                      : statusBannerLabel(p.file!.status)}
                  </Text>
                </View>
              </If>
            }
          >
            <View
              testID="diffCompareBar"
              style={{
                ...row,
                height: scalePx(diffMetrics.compareBarHeight),
                backgroundColor: c().subToolbarBg,
                borderBottomWidth: 1,
                borderColor: c().line,
              }}
            >
              {[0, 1].map((idx) => (
                <View
                  onMouseUp={() => {
                    s.activeSearchTarget.set("diff");
                    diffActiveSide.set(idx === 0 ? "old" : "new");
                  }}
                  style={{
                    ...row,
                    ...fill,
                    height: "100%",
                    paddingLeft: 14,
                    gap: 7,
                    borderLeftWidth: idx === 1 ? 1 : 0,
                    borderColor: c().diffSplitDivider,
                  }}
                >
                  <View
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 7,
                      backgroundColor: idx === 0 ? c().statusDeletedBg : c().statusAddedBg,
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: idx === 0 ? c().delBar : c().addBar,
                      }}
                    />
                  </View>
                  <Text style={{ ...textToken("captionStrong", c().ink2), fontWeight: 500, numberOfLines: 1 }}>
                    {(p.labels ?? ["修改前 · HEAD", "修改后 · 工作区"])[idx] ?? ""}
                  </Text>
                </View>
              ))}
            </View>
          </If>
          {renderPatch(fileKey())}
        </View>
      </DiffChrome>
    );
  }

  return (
    <View style={fill}>
      {hasFile() ? (
        content()
      ) : (
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12, padding: 36 }}>
          <Icon name="check" size={16} color={c().accent} />
          <View style={{ width: 24, height: 1, backgroundColor: c().lineStrong, marginVertical: 2 }} />
          <SectionHeading level={2} style={textToken("pageTitle", c().ink)}>
            {s.history() ? "暂无可预览的改动" : t("empty")}
          </SectionHeading>
          {!s.history() && s.overview()?.head ? (
            <Text style={{ ...textToken("caption", c().ink3), textAlign: "center" }}>
              {(() => {
                const head = s.overview()!.head;
                const summary = formatHeadSummary(head, true, false, false);
                if (head.kind === "unborn") return `当前分支 ${summary}`;
                if (head.kind === "detached") return `当前处于 ${summary}`;
                return `当前分支 · ${summary}`;
              })()}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}


function supportsSplitDiff(status: Change["status"]) {
  return status !== "A" && status !== "D";
}

export function Patch(p: {
  s: State; path: string; switching: boolean; fileStatus?: FileStatus; readOnly?: boolean;
  result?: ServiceResult<DiffContent>; retry: () => void; labels: string[]; emptyHint?: EmptyPatchHint;
  status?: Change["status"]; fullContext?: boolean; onToggleFullContext?: () => void;
  comparisonTabs?: ComparisonTabs;
  reviewAction?: ReviewAction;
  onDiscardHunk?: (index: number) => void;
  largeDiff?: boolean;
  largeDiffLoading?: boolean;
  onToggleLargeDiff?: () => void;
}) {
  const isReadOnly = computed(() => p.readOnly ?? p.s.history());
  const showRaw = createDiagnosticsToggle(() => p.result);
  const content = computed(() => p.result?.ok ? p.result.value : undefined);
  const diffError = computed(() => (p.result && !p.result.ok ? p.result.error : undefined));
  const status = () => p.status ?? "M";
  const canExpandContext = computed(() =>
    p.s.capabilities.diffContextExpand && !!p.onToggleFullContext && content()?.kind === "text" && status() !== "A" && status() !== "D",
  );
  const patch = computed(() => {
    const value = content();
    if (!value || !hasTextPatch(value)) return undefined;
    return { ...splitGitPath(p.path), path: p.path, checked: false, status: status(), patch: value.text };
  });
  const hasPatch = computed(() => !!patch());
  const asking = computed(() => !isReadOnly() && !!p.path && p.s.discardTarget() === p.path);
  const showPatchSkeleton = delayedLoading(() => !p.result);
  const previewState = (): DiffPreviewState => {
    if (!p.result) return showPatchSkeleton() ? { kind: "loading" } : { kind: "idle" };
    if (!p.result.ok) {
      const error = p.result.error;
      return {
        kind: "error",
        title: error.reason,
        detail: error.nextStep,
        action: (
          <View style={{ alignItems: "center", gap: 8, width: "100%", maxWidth: 520, paddingTop: 4 }}>
            <View style={{ ...row, gap: 8 }}>
              <Btn id="retryDiff" label="重新读取差异" framed onPress={p.retry} />
              {error.diagnostics ? (
                <Btn
                  id="toggleDiffDiagnostics"
                  label={showRaw() ? "收起原始输出" : "查看原始输出"}
                  framed
                  onPress={() => showRaw.set(!showRaw())}
                />
              ) : null}
            </View>
            <DiagnosticsBox open={showRaw()} text={error.diagnostics} style={{ width: "100%" }} />
          </View>
        ),
      };
    }
    const value = content();
    if (value?.kind === "text") {
      return {
        kind: "empty",
        title: p.emptyHint?.title ?? "没有文本行变化",
        detail: p.emptyHint?.detail,
      };
    }
    return { kind: "empty", title: value?.text ?? "" };
  };
  const stateHeader = () => (
    <>
      <Text
        tooltip={p.path}
        accessibilityLabel={p.path}
        style={{ ...textToken("caption", c().ink3), numberOfLines: 2, maxWidth: "85%", textOverflow: "ellipsis-middle", textAlign: "center" }}
      >
        {p.path}
      </Text>
      <View style={{ width: 22, height: 1, backgroundColor: c().lineStrong, marginVertical: 1 }} />
    </>
  );
  const isTruncated = computed(() => !!content()?.truncated);
  const isLoadingPatch = computed(() => !p.result);
  const effectiveSplit = computed(() => supportsSplitDiff(status()) && p.s.pref().split);
  const showHeader = computed(() => !!p.path);
  const showLoadingStatusBar = computed(
    () => isLoadingPatch() && !effectiveSplit() && (status() !== "M" || p.fileStatus?.state.kind === "unmerged"),
  );
  return (
    <View style={fill}>
      <If when={isTruncated() || !!p.largeDiff || !!p.largeDiffLoading}>
        <View style={{ ...row, gap: 8, flexWrap: "wrap", paddingHorizontal: dim.pad, paddingVertical: 6,
          backgroundColor: c().subToolbarBg, borderBottomWidth: 1, borderColor: c().lineSoft }}>
          <Text style={{ ...fill, ...textToken("caption", isTruncated() && !p.largeDiffLoading ? c().warnInk : c().ink3), minWidth: 140 }}
            role="status" accessibilityLiveRegion="polite">
            {p.largeDiffLoading ? "正在读取差异…" : isTruncated()
              ? p.largeDiff ? "差异超过 1 MiB，仅显示前部内容" : p.fullContext ? "完整上下文超过 128 KiB 预览上限，可能未包含文件后部改动" : "差异过长，仅显示前 128 KiB，统计仅包含预览部分"
              : diffError() ? "扩大预览读取失败" : "已加载扩大后的差异预览"}
          </Text>
          <If when={!!p.onToggleLargeDiff}>
            <Btn id="toggleLargeDiff" label={p.largeDiff ? p.largeDiffLoading ? "取消加载" : "恢复默认预览" : "加载更多差异"}
              tip={p.largeDiff ? "恢复 128 KiB 预览" : "按需加载，最大 1 MiB"} density="sm" size={12}
              framed disabled={!!p.largeDiffLoading && !p.largeDiff}
              onPress={() => p.onToggleLargeDiff?.()} />
          </If>
          <If when={!!p.fullContext && !!p.onToggleFullContext && isTruncated()}>
            <Btn id="collapseFullContext" label="收起上下文" size={12} framed density="sm"
              onPress={p.onToggleFullContext} />
          </If>
        </View>
      </If>
      {hasPatch() ? (
        <Diff
          s={p.s}
          file={patch()}
          truncated={isTruncated()}
          reviewAction={p.reviewAction}
          onDiscardHunk={p.onDiscardHunk}
          switching={p.switching}
          fileStatus={p.fileStatus}
          labels={p.labels}
          readOnly={isReadOnly()}
          fullContext={p.fullContext}
          canExpandContext={canExpandContext()}
          onToggleFullContext={p.onToggleFullContext}
          comparisonTabs={p.comparisonTabs}
        />
      ) : (
        <DiffChrome
          s={p.s}
          path={p.path}
          fileStatus={p.fileStatus}
          readOnly={isReadOnly()}
          asking={asking()}
          isNonText={!isLoadingPatch()}
          reviewAction={p.reviewAction}
          comparisonTabs={p.comparisonTabs}
          showHeader={showHeader()}
          headerExtra={() => <View style={fill} />}
        >
          <If when={isLoadingPatch() && effectiveSplit()}>
            <DiffSplitHeaderSkeleton labels={p.labels} />
          </If>
          <If when={showLoadingStatusBar()}>
            <View
              style={{
                ...row,
                paddingHorizontal: 16,
                height: controlSize.lg.height,
                gap: 7,
                backgroundColor:
                  p.fileStatus?.state.kind === "unmerged"
                    ? c().statusConflictBg
                    : statusBannerBg(status()),
                borderBottomWidth: 1,
                borderColor: c().lineSoft,
                flexShrink: 0,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor:
                    p.fileStatus?.state.kind === "unmerged"
                      ? c().statusConflictInk
                      : statusBannerInk(status()),
                }}
              />
              <Text
                style={textToken(
                  "captionStrong",
                  p.fileStatus?.state.kind === "unmerged"
                    ? c().statusConflictInk
                    : statusBannerInk(status()),
                )}
              >
                {p.fileStatus?.state.kind === "unmerged"
                  ? "存在合并冲突 · 请先解决冲突"
                  : statusBannerLabel(status())}
              </Text>
            </View>
          </If>
          <DiffPreview
            state={previewState}
            header={showHeader() ? undefined : stateHeader}
            layout={() => (effectiveSplit() ? "split" : "unified")}
          />
        </DiffChrome>
      )}
    </View>
  );
}
