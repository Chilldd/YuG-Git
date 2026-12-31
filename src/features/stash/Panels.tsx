import { createConfirmFocus } from "../../ui/inputs";
import { cleanup, computed, effect, Scroll, Text, untracked, View, type Signal, type ViewRef } from "nsh";
import { dim, fill, palette as c, row, scalePx, textToken } from "../../design/theme";
import {
  Collapse,
  animateNextLayout,
  createHighlightMotion,
  delayedLoading,
  interactionTransition,
  shouldAnimateListLayout,
} from "../../ui/motion";
import { createDiagnosticsToggle, DiagnosticsBox } from "../../ui/diagnostics";
import {
  Badge,
  Banner,
  bannerPalette,
  Btn,
  Check,
  DiffStat,
  EmptyState,
  FileListSkeleton,
  FocusableRow,
  FormField,
  Segmented,
  StashDetailSkeleton,
  StatusCodeMark,
  TextField,
} from "../../ui/controls";
import { DiffPreview, type DiffPreviewState } from "../../ui/diff";
import { createRowNavigation, createVirtualViewport, createVirtualWindow, VIRTUALIZE_MIN_ITEMS } from "../../ui/virtualWindow";

const stashEntryRowStep = () => scalePx(130);
const stashEntryCardHeight = () => stashEntryRowStep() - 4;
const STASH_ENTRY_LIST_FALLBACK_HEIGHT = 360;

export interface StashEntryView {
  index: number;
  reference: string;
  commitId: string;
  branch: string | null;
  message: string;
  createdAt: number;
  createdLabel: string;
}

export interface StashFileView {
  key: string;
  name: string;
  path: string;
  originalPath: string | null;
  status: string;
  source: "tracked" | "index" | "untracked";
}

export interface StashFeedbackView {
  tone: "success" | "warn" | "danger";
  title: string;
  detail?: string;
  paths?: string[];
}

export interface StashConfirmTargetView {
  kind: "pop" | "drop";
  entry: StashEntryView;
}

export interface StashPendingActionView {
  kind: "create" | "apply" | "pop" | "drop";
  commitId?: string;
}

export function StashCreateBar(p: {
  message: Signal<string>;
  includeUntracked: Signal<boolean>;
  focusMessage?: () => boolean;
  creating: () => boolean;
  busy: () => boolean;
  blocked: () => boolean;
  onCreate: () => void;
}) {
  const disabled = () => p.busy() || p.blocked();
  return (
    <View
      style={{
        ...row,
        flexWrap: "wrap",
        paddingHorizontal: 16,
        paddingVertical: 10,
        gap: 10,
        borderBottomWidth: 1,
        borderColor: c().line,
        backgroundColor: c().canvas,
      }}
    >
      <View style={{ ...fill, minWidth: 180 }}>
        <FormField label="暂存说明">
          {(field) => (
            <TextField
              accessibilityDescribedBy={field.accessibilityDescribedBy}
              id="stashMessageInput"
              accessibilityLabel={field.accessibilityLabel}
              value={p.message}
              focus={p.focusMessage?.()}
              hint="暂存说明（可选，留空由 Git 生成）"
              disabled={disabled()}
              submit={p.onCreate}
            />
          )}
        </FormField>
      </View>
      <View style={{ ...row, gap: 10, flexShrink: 0, alignSelf: "flex-end" }}>
        <Check
          label="包含未跟踪文件"
          caption="包含未跟踪文件"
          on={p.includeUntracked()}
          disabled={disabled()}
          toggle={() => p.includeUntracked.set(!p.includeUntracked())}
        />
        <Btn
          id="createStashBtn"
          main
          icon={p.creating() ? "refresh" : undefined}
          busy={p.creating()}
          label={p.creating() ? "正在暂存…" : "暂存当前改动"}
          density="lg"
          disabled={disabled()}
          onPress={p.onCreate}
        />
      </View>
    </View>
  );
}

export function StashFeedbackBar(p: {
  feedback: () => StashFeedbackView | undefined;
  onDismiss: () => void;
}) {
  return (
    <>
      {p.feedback() ? (
        <Banner tone={p.feedback()!.tone} reveal style={{ gap: 4 }}>
          <View style={{ ...row, gap: 8 }}>
            <Text style={{ ...fill, ...textToken("fileTitle", bannerPalette(p.feedback()!.tone).ink) }}>
              {p.feedback()!.title}
            </Text>
            <Btn
              label="关闭"
              size={12}
              framed
              density="xs"
              style={{ backgroundColor: c().surface }}
              onPress={p.onDismiss}
            />
          </View>
          {p.feedback()!.detail ? (
            <Text style={textToken("caption", c().ink2)}>{p.feedback()!.detail}</Text>
          ) : null}
          {p.feedback()!.paths?.length ? (
            <Text style={{ ...textToken("mono", c().dangerInk), userSelect: "text" }}>
              {p.feedback()!.paths!.join("    ")}
            </Text>
          ) : null}
        </Banner>
      ) : null}
    </>
  );
}

function StashConfirmBanner(p: {
  focus: ReturnType<typeof createConfirmFocus>;
  entry: StashEntryView;
  confirm?: StashConfirmTargetView;
  disabled: boolean;
  pendingAction: () => StashPendingActionView | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // 收起时沿用上一次的确认内容，让折叠区域保持原有高度直至关闭动画结束。
  const shown = computed<StashConfirmTargetView | undefined>(
    (previous: StashConfirmTargetView | undefined) => {
      const current = p.confirm;
      if (current) return current;
      return previous && previous.entry.commitId === p.entry.commitId ? previous : undefined;
    },
  );
  const kind = () => shown()?.kind;
  const isBusy = (target: "pop" | "drop") => {
    const pending = p.pendingAction();
    return !!pending && pending.kind === target && pending.commitId === p.entry.commitId;
  };
  const rowBusy = () => {
    const current = kind();
    return current ? isBusy(current) : false;
  };
  return (
    <Collapse open={!!p.confirm}>
      <Banner
        tone={kind() === "drop" ? "danger" : "warn"}
        busy={rowBusy()}
        style={{
          borderRadius: dim.radiusSm,
          borderWidth: 1,
          paddingHorizontal: 8,
          paddingVertical: 7,
          gap: 6,
        }}
      >
        {shown() ? (
          <>
            <Text
              style={textToken("captionStrong", kind() === "drop" ? c().dangerInk : c().warnInk)}
            >
              {kind() === "drop"
                ? `确认永久删除 ${p.entry.reference}？此操作无法撤销。`
                : `确认弹出 ${p.entry.reference}？将应用到工作区并移除该暂存记录。`}
            </Text>
            <View style={{ ...row, gap: 6, justifyContent: "flex-end" }}>
              <Btn
                controlRef={p.focus.cancel}
                label="取消"
                framed
                density="xs"
                disabled={p.disabled}
                style={{ backgroundColor: c().surface }}
                onPress={() => {
                  const focus = p.focus;
                  p.onCancel();
                  focus.restore();
                }}
              />
              {kind() === "drop" ? (
                <Btn
                  id="confirmDropStash"
                  danger
                  icon={rowBusy() ? "refresh" : undefined}
                  busy={rowBusy()}
                  label={rowBusy() ? "删除中…" : "确认删除"}
                  density="xs"
                  disabled={p.disabled}
                  onPress={p.onConfirm}
                />
              ) : (
                <Btn
                  id="confirmPopStash"
                  main
                  icon={rowBusy() ? "refresh" : undefined}
                  busy={rowBusy()}
                  label={rowBusy() ? "弹出中…" : "确认弹出"}
                  density="xs"
                  disabled={p.disabled}
                  onPress={p.onConfirm}
                />
              )}
            </View>
          </>
        ) : null}
      </Banner>
    </Collapse>
  );
}

export interface StashVisualFeedbackView {
  readonly id: number;
  readonly kind: string;
  readonly stashIds: readonly string[];
}

export function StashEntryList(p: {
  entries: () => StashEntryView[];
  loading: () => boolean;
  errorReason: () => string | undefined;
  selectedEntryCommitId: () => string | undefined;
  pendingAction: () => StashPendingActionView | undefined;
  confirmTarget: () => StashConfirmTargetView | undefined;
  visualFeedback?: () => StashVisualFeedbackView | undefined;
  busy: () => boolean;
  blocked: () => boolean;
  width?: number;
  onRetry: () => void;
  onSelect: (commitId: string) => void;
  onApply: (entry: StashEntryView) => void;
  onRequestPop: (entry: StashEntryView) => void;
  onRequestDrop: (entry: StashEntryView) => void;
  onConfirmAction: () => void;
  onCancelConfirm: () => void;
}) {
  const active = (entry: StashEntryView) => p.selectedEntryCommitId() === entry.commitId;
  const actionDisabled = () => p.busy() || p.blocked();
  const waiting = computed(() => !p.entries().length && p.loading());
  const showSkeleton = delayedLoading(waiting);
  const isRowBusy = (entry: StashEntryView, kind: "apply" | "pop" | "drop") => {
    const pending = p.pendingAction();
    return !!pending && pending.kind === kind && pending.commitId === entry.commitId;
  };
  const confirmingFor = (entry: StashEntryView) => {
    const target = p.confirmTarget();
    return target && target.entry.commitId === entry.commitId ? target : undefined;
  };
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  const win = createVirtualWindow(
    () => p.entries().length,
    stashEntryRowStep,
    scrollTop,
    () => viewportHeight() || STASH_ENTRY_LIST_FALLBACK_HEIGHT,
  );
  const nav = createRowNavigation(viewport, win, () => p.entries().length, stashEntryRowStep);
  const visibleEntries = computed(() => {
    const { start, end } = win();
    return p.entries().slice(start, end);
  });
  const virtualized = computed(() => p.entries().length > VIRTUALIZE_MIN_ITEMS);
  let listContainer: ViewRef | undefined;
  const entryKeys = computed(() => (virtualized() ? [] : p.entries().map((entry) => entry.commitId)));
  let prevEntryKeys: readonly string[] = [];
  let lastAnimatedStashChangeId = 0;
  effect(() => {
    const keys = entryKeys();
    const before = prevEntryKeys;
    prevEntryKeys = keys;
    const fb = untracked(() => p.visualFeedback?.());
    if (!fb || fb.id === lastAnimatedStashChangeId || fb.kind !== "stash") return;
    const diff = shouldAnimateListLayout(before, keys, { maxItems: VIRTUALIZE_MIN_ITEMS });
    if (!diff) return;
    lastAnimatedStashChangeId = fb.id;
    if (listContainer) {
      animateNextLayout({ target: listContainer, mode: "spring" });
    }
  });
  effect(() => {
    void p.entries();
    let mounted = true;
    cleanup(() => {
      mounted = false;
    });
    queueMicrotask(() => {
      if (!mounted) return;
      untracked(() => {
        if (scrollTop() !== 0) scrollTop.set(0);
      });
    });
  });

  function renderStashCard(entry: () => StashEntryView, slot: () => number) {
    const popFocus = createConfirmFocus(() => confirmingFor(entry())?.kind === "pop");
    const dropFocus = createConfirmFocus(() => confirmingFor(entry())?.kind === "drop");
    const highlightToken = computed(() => {
      const fb = p.visualFeedback?.();
      if (!fb || fb.kind !== "stash") return "";
      const commitId = entry().commitId;
      return fb.stashIds.includes(commitId) ? `${fb.id}:${commitId}` : "";
    });
    const cardHighlight = createHighlightMotion({
      token: highlightToken,
      active: () => highlightToken() !== "",
    });
    return (
      <View
        testID={"stashItem-" + entry().index}
        style={{
          position: "relative",
          padding: 10,
          minHeight: virtualized() ? stashEntryCardHeight() : undefined,
          marginBottom: 4,
          borderRadius: dim.radiusMd,
          borderCurve: "continuous",
          borderWidth: 1,
          borderColor: active(entry()) ? c().lineStrong : c().line,
          backgroundColor: active(entry()) ? c().selected : c().cardBg,
          gap: 6,
          ...interactionTransition("selection", "background-color, border-color"),
        }}
        hoverStyle={{ backgroundColor: active(entry()) ? c().selected : c().hover }}
      >
        <FocusableRow
          navigation={nav.bind(slot)}
          role="button"
          focusable
          selected={active(entry())}
          accessibilityLabel={`${entry().reference}，${entry().message || "无说明"}${entry().branch ? `，分支 ${entry().branch}` : ""}`}
          onPress={() => p.onSelect(entry().commitId)}
          style={{ gap: 4, borderRadius: dim.radiusSm }}
        >
          <View style={{ ...row, gap: 8, justifyContent: "space-between" }}>
            <Text style={textToken("monoStrong", c().accent)}>
              {entry().reference}
            </Text>
            <Text style={textToken("microMono", c().ink3)}>
              {entry().createdLabel}
            </Text>
          </View>
          <Text
            style={{
              ...textToken(active(entry()) ? "fileListSelected" : "fileList", active(entry()) ? c().ink : c().ink2),
              numberOfLines: 2,
            }}
          >
            {entry().message || "(无说明)"}
          </Text>
          {entry().branch ? (
            <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1 }}>
              分支 · {entry().branch}
            </Text>
          ) : null}
        </FocusableRow>
        <View style={{ ...row, gap: 4 }}>
          <Btn
            id={"applyStash-" + entry().index}
            icon={isRowBusy(entry(), "apply") ? "refresh" : undefined}
            busy={isRowBusy(entry(), "apply")}
            label={isRowBusy(entry(), "apply") ? "应用中…" : "应用"}
            framed
            density="xs"
            disabled={actionDisabled()}
            style={{ backgroundColor: c().canvas }}
            onPress={() => p.onApply(entry())}
          />
          <Btn
            controlRef={popFocus.trigger}
            id={"popStash-" + entry().index}
            icon={isRowBusy(entry(), "pop") ? "refresh" : undefined}
            busy={isRowBusy(entry(), "pop")}
            label={isRowBusy(entry(), "pop") ? "弹出中…" : "弹出"}
            framed
            density="xs"
            disabled={actionDisabled()}
            style={{ backgroundColor: c().canvas }}
            onPress={() => p.onRequestPop(entry())}
          />
          <View style={fill} />
          <Btn
            controlRef={dropFocus.trigger}
            id={"dropStash-" + entry().index}
            icon={isRowBusy(entry(), "drop") ? "refresh" : undefined}
            busy={isRowBusy(entry(), "drop")}
            label={isRowBusy(entry(), "drop") ? "删除中…" : "删除"}
            color={c().delInk}
            density="xs"
            disabled={actionDisabled()}
            onPress={() => p.onRequestDrop(entry())}
          />
        </View>
        <StashConfirmBanner
          focus={confirmingFor(entry())?.kind === "drop" ? dropFocus : popFocus}
          entry={entry()}
          confirm={confirmingFor(entry())}
          disabled={actionDisabled()}
          pendingAction={p.pendingAction}
          onCancel={p.onCancelConfirm}
          onConfirm={p.onConfirmAction}
        />
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            borderRadius: dim.radiusMd,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: c().successBorder,
            backgroundColor: c().successBg,
            opacity: cardHighlight.progress,
            pointerEvents: "none",
          }}
        />
      </View>
    );
  }

  return (
    <View
      style={{
        ...(p.width !== undefined ? { width: p.width, flexShrink: 0 } : fill),
        backgroundColor: c().contentBg,
        borderRightWidth: 1,
        borderColor: c().line,
      }}
    >
      {waiting() ? (
        <FileListSkeleton
          tree={false}
          selectable={false}
          animate={showSkeleton()}
          label="正在读取暂存记录"
          paddingTop={6}
          style={fill}
        />
      ) : p.errorReason() ? (
        <EmptyState
          tone="danger"
          label={p.errorReason()!}
          actionLabel="重试"
          onAction={p.onRetry}
          style={fill}
        />
      ) : !p.entries().length ? (
        <EmptyState illustration="archive" label="当前没有暂存记录" style={fill} />
      ) : (
        <Scroll
          ref={nav.attach}
          testID="stashEntryList"
          style={{ ...fill, padding: 8 }}
          smoothWheel
          onLayout={viewport.onLayout}
          onScroll={viewport.onScroll}
        >
          <View
            ref={(el) => {
              listContainer = el;
            }}
          >
            {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
            <If
              when={virtualized()}
              else={
                <Each of={p.entries()} key={(entry) => entry.commitId}>
                  {(entry, slot) => renderStashCard(entry, slot)}
                </Each>
              }
            >
              <Each of={visibleEntries()} key="index">
                {(entry, slot) => renderStashCard(entry, slot)}
              </Each>
            </If>
            {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
          </View>
        </Scroll>
      )}
    </View>
  );
}

export function StashDetailPanel(p: {
  scope?: string;
  selectedCommitId?: () => string;
  hasSelection: () => boolean;
  detailLoading: () => boolean;
  detailError?: () => { reason: string; nextStep?: string; diagnostics?: string | null } | undefined;
  onRetryDetail?: () => void;
  files: () => StashFileView[];
  selectedFileKey: () => string | undefined;
  selectedFilePath: () => string | undefined;
  onSelectFile: (key: string) => void;
  preview: () => DiffPreviewState;
  softWrap: () => boolean;
  codeFontSize?: () => number;
  layout?: () => "split" | "unified";
  onLayoutChange?: (layout: "split" | "unified") => void;
  canSplit?: () => boolean;
  diffStats?: () => { added: number; deleted: number };
  onStatsChange?: (stats: { added: number; deleted: number }) => void;
  fileListMaxHeight?: number;
}) {
  const active = (file: StashFileView) => p.selectedFileKey() === file.key;
  const showDetailSkeleton = delayedLoading(() => p.hasSelection() && p.detailLoading());
  const showRawDetail = createDiagnosticsToggle(() => p.detailError?.());
  const fileRowHeight = () => scalePx(28);
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  const win = createVirtualWindow(
    () => p.files().length,
    fileRowHeight,
    scrollTop,
    () => viewportHeight() || 136,
  );
  const nav = createRowNavigation(viewport, win, () => p.files().length, fileRowHeight);
  const visibleFiles = computed(() => {
    const { start, end } = win();
    return p.files().slice(start, end);
  });
  const effectiveLayout = () => (p.canSplit?.() && p.layout ? p.layout() : "unified");
  const isPatch = () => p.preview().kind === "patch";
  effect(() => {
    void p.files();
    let mounted = true;
    cleanup(() => {
      mounted = false;
    });
    queueMicrotask(() => {
      if (!mounted) return;
      untracked(() => {
        if (scrollTop() !== 0) scrollTop.set(0);
      });
    });
  });
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {!p.hasSelection() ? (
        <EmptyState label="选择左侧暂存记录以预览改动文件" style={fill} />
      ) : p.detailLoading() ? (
        <StashDetailSkeleton
          animate={showDetailSkeleton()}
          fileListMaxHeight={p.fileListMaxHeight}
          label="正在读取暂存详情"
        />
      ) : p.detailError?.() ? (
        <EmptyState
          tone="danger"
          label={p.detailError()!.reason || "暂存详情读取失败"}
          style={fill}
        >
          {p.detailError()!.nextStep ? (
            <Text style={{ ...textToken("caption", c().ink2), textAlign: "center", maxWidth: 420 }}>
              {p.detailError()!.nextStep}
            </Text>
          ) : null}
          <View style={{ ...row, gap: 8, paddingTop: 4 }}>
            {p.onRetryDetail ? (
              <Btn
                id="retryStashDetail"
                label="重新读取详情"
                framed
                density="sm"
                style={{ backgroundColor: c().surface }}
                onPress={p.onRetryDetail}
              />
            ) : null}
            {p.detailError()!.diagnostics ? (
              <Btn
                id="toggleStashDetailDiagnostics"
                label={showRawDetail() ? "收起原始输出" : "查看原始输出"}
                framed
                density="sm"
                style={{ backgroundColor: c().surface }}
                onPress={() => showRawDetail.set(!showRawDetail())}
              />
            ) : null}
          </View>
          <DiagnosticsBox
            open={showRawDetail()}
            text={p.detailError()!.diagnostics}
            style={{ width: "100%", maxWidth: 460 }}
          />
        </EmptyState>
      ) : (
        <View style={fill}>
          <View
            style={{
              borderBottomWidth: 1,
              borderColor: c().line,
              backgroundColor: c().subToolbarBg,
            }}
          >
            <Scroll
              ref={nav.attach}
              style={{ maxHeight: p.fileListMaxHeight ?? 148, padding: 6 }}
              smoothWheel
              onLayout={viewport.onLayout}
              onScroll={viewport.onScroll}
            >
              {!p.files().length ? (
                <Text style={{ ...textToken("caption", c().ink3), padding: 10 }}>该暂存无文件改动</Text>
              ) : (
                <>
                  {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
                  <Each of={visibleFiles()} key="index">
                    {(file, slot) => (
                      <FocusableRow
                        navigation={nav.bind(slot)}
                        id={"stashFile-" + file().name}
                        role="button"
                        focusable
                        selected={active(file())}
                        accessibilityLabel={file().originalPath ? `${file().originalPath} 重命名为 ${file().path}` : file().path}
                        tooltip={file().originalPath ? `${file().originalPath} → ${file().path}` : file().path}
                        onPress={() => p.onSelectFile(file().key)}
                        style={{
                          ...row,
                          height: fileRowHeight(),
                          paddingHorizontal: 8,
                          borderRadius: dim.radiusSm,
                          gap: 8,
                          backgroundColor: active(file()) ? c().selected : "transparent",
                          ...interactionTransition("selection", "background-color"),
                        }}
                        hoverStyle={{ backgroundColor: active(file()) ? c().selected : c().hover }}
                      >
                        <Text
                          style={{
                            ...fill,
                            ...textToken(active(file()) ? "fileListSelected" : "fileList", active(file()) ? c().ink : c().ink2),
                            numberOfLines: 1,
                            textOverflow: "ellipsis-middle",
                          }}
                        >
                          {file().originalPath ? `${file().originalPath} → ${file().path}` : file().path}
                        </Text>
                        {file().source === "untracked" ? (
                          <Badge label="未跟踪" tone="untracked" />
                        ) : file().source === "index" ? (
                          <Badge label="暂存区" tone="modified" />
                        ) : null}
                        <StatusCodeMark
                          label={file().status}
                          tone={file().status === "A" ? "add" : file().status === "D" ? "del" : "accent"}
                        />
                      </FocusableRow>
                    )}
                  </Each>
                  {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
                </>
              )}
            </Scroll>
          </View>
          {p.selectedFilePath?.() && isPatch() ? (
            <View
              style={{
                ...row,
                minHeight: scalePx(34),
                paddingHorizontal: 12,
                paddingVertical: 4,
                gap: 8,
                backgroundColor: c().subToolbarBg,
                borderBottomWidth: 1,
                borderColor: c().line,
              }}
            >
              <Text
                tooltip={p.selectedFilePath()}
                style={{
                  ...fill,
                  ...textToken("captionStrong", c().ink2),
                  numberOfLines: 1,
                  textOverflow: "ellipsis-middle",
                }}
              >
                {p.selectedFilePath()}
              </Text>
              {p.diffStats ? (
                <DiffStat added={p.diffStats().added} deleted={p.diffStats().deleted} />
              ) : null}
              {p.canSplit?.() && p.onLayoutChange ? (
                <Segmented
                  accessibilityLabel="暂存差异布局"
                  options={["并排", "统一"]}
                  active={effectiveLayout() === "split" ? 0 : 1}
                  onSelect={(i) => p.onLayoutChange!(i === 0 ? "split" : "unified")}
                />
              ) : null}
            </View>
          ) : null}
          <DiffPreview
            state={p.preview}
            language={p.selectedFilePath}
            layout={effectiveLayout}
            softWrap={p.softWrap}
            codeFontSize={p.codeFontSize}
            onStatsChange={p.onStatsChange}
            style={fill}
          />
        </View>
      )}
    </View>
  );
}
