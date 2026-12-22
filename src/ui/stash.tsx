import { cleanup, computed, effect, Scroll, Text, untracked, View, type ScrollRef, type Signal, type ViewRef } from "nsh";
import { dim, fill, focusRingStyle, font, monoFont, palette as c, row, scalePx, tabular } from "../design/theme";
import { Collapse, delayedLoading, interactionTransition } from "./motion";
import { createDiagnosticsToggle, DiagnosticsBox } from "./diagnostics";
import {
  Badge,
  Banner,
  bannerPalette,
  Btn,
  Check,
  DiffStat,
  EmptyState,
  FocusableRow,
  Segmented,
  Skeleton,
  StatusCodeMark,
  TextField,
} from "./controls";
import { DiffPreview, type DiffPreviewState } from "./diff";
import {
  createVirtualListNavigation,
  createVirtualViewport,
  createVirtualWindow,
  VIRTUALIZE_MIN_ITEMS,
} from "./virtualWindow";

const STASH_ENTRY_ROW_STEP = 130;
const STASH_ENTRY_CARD_HEIGHT = STASH_ENTRY_ROW_STEP - 4;
const STASH_ENTRY_LIST_FALLBACK_HEIGHT = 360;
const stashEntryRowStep = () => scalePx(STASH_ENTRY_ROW_STEP);
const stashEntryCardHeight = () => scalePx(STASH_ENTRY_CARD_HEIGHT);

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
        <TextField
          id="stashMessageInput"
          accessibilityLabel="暂存说明"
          value={p.message}
          hint="暂存说明（可选）"
          disabled={disabled()}
          submit={p.onCreate}
        />
      </View>
      <View style={{ ...row, gap: 10, flexShrink: 0 }}>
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
            <Text style={{ ...fill, ...font(12.5, bannerPalette(p.feedback()!.tone).ink), fontWeight: 500 }}>
              {p.feedback()!.title}
            </Text>
            <Btn
              label="关闭"
              size={11.5}
              framed
              density="xs"
              style={{ backgroundColor: c().surface }}
              onPress={p.onDismiss}
            />
          </View>
          {p.feedback()!.detail ? (
            <Text style={{ ...font(12, c().ink2), lineHeight: 17 }}>{p.feedback()!.detail}</Text>
          ) : null}
          {p.feedback()!.paths?.length ? (
            <Text style={{ ...monoFont(11.5, c().dangerInk), lineHeight: 17, userSelect: "text" }}>
              {p.feedback()!.paths!.join("    ")}
            </Text>
          ) : null}
        </Banner>
      ) : null}
    </>
  );
}

export function StashEntryList(p: {
  entries: () => StashEntryView[];
  loading: () => boolean;
  errorReason: () => string | undefined;
  selectedEntryCommitId: () => string | undefined;
  pendingAction: () => StashPendingActionView | undefined;
  confirmTarget: () => StashConfirmTargetView | undefined;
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
  const showSkeleton = delayedLoading(() => p.loading() && !p.entries().length);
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
  let scroller: ScrollRef | undefined;
  let listContainer: ViewRef | undefined;
  const win = createVirtualWindow(
    () => p.entries().length,
    stashEntryRowStep,
    scrollTop,
    () => viewportHeight() || STASH_ENTRY_LIST_FALLBACK_HEIGHT,
  );
  const visibleEntries = computed(() => {
    const { start, end } = win();
    return p.entries().slice(start, end);
  });
  const selectedIndex = () => {
    const selected = p.selectedEntryCommitId();
    return selected ? p.entries().findIndex((entry) => entry.commitId === selected) : -1;
  };
  const nav = createVirtualListNavigation({
    count: () => p.entries().length,
    rowStep: stashEntryRowStep,
    viewport,
    virtualWindow: win,
    scrollRef: () => scroller,
    containerRef: () => listContainer,
    viewportHeight: () => viewportHeight() || STASH_ENTRY_LIST_FALLBACK_HEIGHT,
    selectedIndex,
    onIndex: (index) => {
      const entry = p.entries()[index];
      if (entry) p.onSelect(entry.commitId);
    },
    resetKey: () => p.entries(),
  });
  const virtualized = () => p.entries().length > VIRTUALIZE_MIN_ITEMS;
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
  return (
    <View
      style={{
        width: p.width ?? 288,
        flexShrink: 0,
        backgroundColor: c().chrome,
        borderRightWidth: 1,
        borderColor: c().line,
      }}
    >
      {showSkeleton() ? (
        <Skeleton />
      ) : p.loading() && !p.entries().length ? (
        <View style={fill} />
      ) : p.errorReason() ? (
        <EmptyState
          tone="danger"
          label={p.errorReason()!}
          actionLabel="重试"
          onAction={p.onRetry}
          style={fill}
        />
      ) : !p.entries().length ? (
        <EmptyState label="当前没有暂存记录" style={fill} />
      ) : (
        <Scroll
          testID="stashEntryList"
          ref={(el) => {
            scroller = el;
          }}
          style={{ ...fill, padding: 8 }}
          smoothWheel
          onLayout={viewport.onLayout}
          onScroll={viewport.onScroll}
        >
          <View
            ref={(el) => {
              listContainer = el;
            }}
            role="list"
            accessibilityLabel="暂存记录列表"
            focusable={p.entries().length > 0}
            onFocus={nav.onContainerFocus}
            onBlur={nav.onContainerBlur}
            focusVisibleStyle={focusRingStyle()}
          >
            {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
            {visibleEntries().map((entry, offset) => {
              const index = win().start + offset;
              const confirming = () => confirmingFor(entry);
              return (
                <View
                  testID={"stashItem-" + entry.index}
                  style={{
                    padding: scalePx(10),
                    height: virtualized() && !confirming() ? stashEntryCardHeight() : undefined,
                    marginBottom: scalePx(4),
                  borderRadius: dim.radiusMd,
                  borderCurve: "continuous",
                  borderWidth: 1,
                  borderColor: active(entry) ? c().accentBorder : "transparent",
                  backgroundColor: active(entry) ? c().selected : "transparent",
                  gap: scalePx(6),
                  ...interactionTransition("selection", "background-color, border-color"),
                }}
                hoverStyle={{ backgroundColor: active(entry) ? c().selected : c().hover }}
              >
                <FocusableRow
                  id={"stashEntry-" + entry.index}
                  rowRef={nav.rowRef(index)}
                  role="button"
                  focusable
                  selected={active(entry)}
                  accessibilityLabel={`${entry.reference}，${entry.message || "无说明"}${entry.branch ? `，分支 ${entry.branch}` : ""}`}
                  onPress={() => {
                    nav.focusRow(index);
                    p.onSelect(entry.commitId);
                  }}
                  onFocus={() => nav.onRowFocus(index)}
                  onBlur={() => nav.onRowBlur(index)}
                  style={{ gap: 3, cursor: "pointer", borderRadius: dim.radiusSm }}
                >
                  <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
                    <Text
                      style={{
                        ...monoFont(11.5, c().accent),
                        fontWeight: 600,
                      }}
                    >
                      {entry.reference}
                    </Text>
                    <Text
                      style={{
                        ...monoFont(10.5, c().ink3),
                        ...tabular,
                      }}
                    >
                      {entry.createdLabel}
                    </Text>
                  </View>
                  <Text
                    style={{
                      ...font(12.5, active(entry) ? c().ink : c().ink2),
                      fontWeight: active(entry) ? 500 : 400,
                      numberOfLines: 2,
                      lineHeight: 17,
                    }}
                  >
                    {entry.message || "(无说明)"}
                  </Text>
                  {entry.branch ? (
                    <Text
                      style={{
                        ...monoFont(10.5, c().ink3),
                        numberOfLines: 1,
                      }}
                    >
                      分支 · {entry.branch}
                    </Text>
                  ) : null}
                </FocusableRow>
                <View style={{ ...row, gap: 4 }}>
                  <Btn
                    id={"applyStash-" + entry.index}
                    icon={isRowBusy(entry, "apply") ? "refresh" : undefined}
                    busy={isRowBusy(entry, "apply")}
                    label={isRowBusy(entry, "apply") ? "应用中…" : "应用"}
                    framed
                    density="xs"
                    disabled={actionDisabled()}
                    style={{ backgroundColor: c().canvas }}
                    onPress={() => p.onApply(entry)}
                  />
                  <Btn
                    id={"popStash-" + entry.index}
                    icon={isRowBusy(entry, "pop") ? "refresh" : undefined}
                    busy={isRowBusy(entry, "pop")}
                    label={isRowBusy(entry, "pop") ? "弹出中…" : "弹出"}
                    framed
                    density="xs"
                    disabled={actionDisabled()}
                    style={{ backgroundColor: c().canvas }}
                    onPress={() => p.onRequestPop(entry)}
                  />
                  <View style={fill} />
                  <Btn
                    id={"dropStash-" + entry.index}
                    icon={isRowBusy(entry, "drop") ? "refresh" : undefined}
                    busy={isRowBusy(entry, "drop")}
                    label={isRowBusy(entry, "drop") ? "删除中…" : "删除"}
                    color={c().delInk}
                    density="xs"
                    disabled={actionDisabled()}
                    onPress={() => p.onRequestDrop(entry)}
                  />
                </View>
                <Collapse open={!!confirming()}>
                  {confirming() ? (
                    <Banner
                      tone={confirming()!.kind === "drop" ? "danger" : "warn"}
                      busy={isRowBusy(entry, confirming()!.kind)}
                      reveal
                      style={{
                        borderRadius: dim.radiusSm,
                        borderWidth: 1,
                        paddingHorizontal: 8,
                        paddingVertical: 7,
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{
                          ...font(
                            11.5,
                            confirming()!.kind === "drop" ? c().dangerInk : c().warnInk,
                          ),
                          lineHeight: 16,
                          fontWeight: 500,
                        }}
                      >
                        {confirming()!.kind === "drop"
                          ? `确认永久删除 ${entry.reference}？此操作无法撤销。`
                          : `确认弹出 ${entry.reference}？将应用到工作区并移除该暂存记录。`}
                      </Text>
                      <View style={{ ...row, gap: 6, justifyContent: "flex-end" }}>
                        <Btn
                          label="取消"
                          framed
                          density="xs"
                          disabled={actionDisabled()}
                          style={{ backgroundColor: c().surface }}
                          onPress={p.onCancelConfirm}
                        />
                        {confirming()!.kind === "drop" ? (
                          <Btn
                            id="confirmDropStash"
                            danger
                            icon={isRowBusy(entry, "drop") ? "refresh" : undefined}
                            busy={isRowBusy(entry, "drop")}
                            label={isRowBusy(entry, "drop") ? "删除中…" : "确认删除"}
                            density="xs"
                            disabled={actionDisabled()}
                            onPress={p.onConfirmAction}
                          />
                        ) : (
                          <Btn
                            id="confirmPopStash"
                            main
                            icon={isRowBusy(entry, "pop") ? "refresh" : undefined}
                            busy={isRowBusy(entry, "pop")}
                            label={isRowBusy(entry, "pop") ? "弹出中…" : "确认弹出"}
                            density="xs"
                            disabled={actionDisabled()}
                            onPress={p.onConfirmAction}
                          />
                        )}
                      </View>
                    </Banner>
                  ) : (
                    <View />
                  )}
                </Collapse>
                </View>
              );
            })}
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
  let scroller: ScrollRef | undefined;
  let listContainer: ViewRef | undefined;
  const win = createVirtualWindow(
    () => p.files().length,
    fileRowHeight,
    scrollTop,
    () => viewportHeight() || 136,
  );
  const visibleFiles = computed(() => {
    const { start, end } = win();
    return p.files().slice(start, end);
  });
  const nav = createVirtualListNavigation({
    count: () => p.files().length,
    rowStep: fileRowHeight,
    viewport,
    virtualWindow: win,
    scrollRef: () => scroller,
    containerRef: () => listContainer,
    viewportHeight: () => viewportHeight() || 136,
    selectedIndex: () => {
      const selected = p.selectedFileKey();
      return selected ? p.files().findIndex((file) => file.key === selected) : -1;
    },
    onIndex: (index) => {
      const file = p.files()[index];
      if (file) p.onSelectFile(file.key);
    },
    resetKey: () => {
      const files = p.files();
      return files.length ? `${files[0].key}:${files.length}` : "";
    },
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
        showDetailSkeleton() ? <Skeleton code /> : <View style={fill} />
      ) : p.detailError?.() ? (
        <EmptyState
          tone="danger"
          label={p.detailError()!.reason || "暂存详情读取失败"}
          style={fill}
        >
          {p.detailError()!.nextStep ? (
            <Text style={{ ...font(12, c().ink2), textAlign: "center", maxWidth: 420 }}>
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
              backgroundColor: c().chrome,
            }}
          >
            <Scroll
              ref={(el) => {
                scroller = el;
              }}
              style={{ maxHeight: p.fileListMaxHeight ?? 148, padding: 6 }}
              smoothWheel
              onLayout={viewport.onLayout}
              onScroll={viewport.onScroll}
            >
              <View
                ref={(el) => {
                  listContainer = el;
                }}
                role="list"
                accessibilityLabel="暂存文件列表"
                focusable={p.files().length > 0}
                onFocus={nav.onContainerFocus}
                onBlur={nav.onContainerBlur}
                focusVisibleStyle={focusRingStyle()}
              >
                {!p.files().length ? (
                  <Text style={{ ...font(12, c().ink3), padding: 10 }}>该暂存无文件改动</Text>
                ) : (
                  <>
                    {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
                    {visibleFiles().map((file, offset) => {
                      const index = win().start + offset;
                      return (
                        <FocusableRow
                          id={"stashFile-" + file.name}
                          rowRef={nav.rowRef(index)}
                      role="button"
                      focusable
                      selected={active(file)}
                      accessibilityLabel={file.originalPath ? `${file.originalPath} 重命名为 ${file.path}` : file.path}
                  onPress={() => {
                    nav.focusRow(index);
                    p.onSelectFile(file.key);
                  }}
                      onFocus={() => nav.onRowFocus(index)}
                      onBlur={() => nav.onRowBlur(index)}
                      style={{
                        ...row,
                        height: fileRowHeight(),
                        paddingHorizontal: 8,
                        borderRadius: dim.radiusSm,
                        gap: 8,
                        backgroundColor: active(file) ? c().selected : "transparent",
                        cursor: "pointer",
                        ...interactionTransition("selection", "background-color"),
                      }}
                      hoverStyle={{ backgroundColor: active(file) ? c().selected : c().hover }}
                    >
                      <Text
                        style={{
                          ...fill,
                          ...monoFont(12, active(file) ? c().ink : c().ink2),
                          fontWeight: active(file) ? 600 : 400,
                          numberOfLines: 1,
                          textOverflow: "ellipsis-middle",
                        }}
                      >
                        {file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}
                      </Text>
                      {file.source === "untracked" ? (
                        <Badge label="未跟踪" tone="add" size={10} />
                      ) : file.source === "index" ? (
                        <Badge label="暂存区" tone="accent" size={10} />
                      ) : null}
                      <StatusCodeMark
                        label={file.status}
                        tone={file.status === "A" ? "add" : file.status === "D" ? "del" : "accent"}
                      />
                        </FocusableRow>
                      );
                    })}
                    {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
                  </>
                )}
              </View>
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
                backgroundColor: c().chrome,
                borderBottomWidth: 1,
                borderColor: c().line,
              }}
            >
              <Text
                tooltip={p.selectedFilePath()}
                style={{
                  ...fill,
                  ...monoFont(11.5, c().ink2),
                  numberOfLines: 1,
                  textOverflow: "ellipsis-middle",
                }}
              >
                {p.selectedFilePath()}
              </Text>
              {p.diffStats ? (
                <DiffStat added={p.diffStats().added} deleted={p.diffStats().deleted} size={11.5} />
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
            onStatsChange={p.onStatsChange}
            style={fill}
          />
        </View>
      )}
    </View>
  );
}
