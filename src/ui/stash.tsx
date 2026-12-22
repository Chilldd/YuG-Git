import { cleanup, computed, effect, Scroll, Text, untracked, View, type Signal } from "nsh";
import { dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import { feedback } from "./motion";
import {
  Badge,
  Banner,
  Btn,
  Check,
  EmptyState,
  FocusableRow,
  Skeleton,
  StatusCodeMark,
  TextField,
} from "./controls";
import { DiffPreview, type DiffPreviewState } from "./diff";
import { createVirtualViewport, createVirtualWindow, VIRTUALIZE_MIN_ITEMS } from "./virtualWindow";

const STASH_ENTRY_ROW_STEP = 130;
const STASH_ENTRY_CARD_HEIGHT = STASH_ENTRY_ROW_STEP - 4;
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

export interface StashDropTargetView {
  reference: string;
  message: string;
}

export function StashCreateBar(p: {
  message: Signal<string>;
  includeUntracked: Signal<boolean>;
  busy: () => boolean;
  blocked: () => boolean;
  onCreate: () => void;
}) {
  const disabled = () => p.busy() || p.blocked();
  return (
    <View
      style={{
        ...row,
        paddingHorizontal: 16,
        paddingVertical: 10,
        gap: 10,
        borderBottomWidth: 1,
        borderColor: c().line,
        backgroundColor: c().canvas,
      }}
    >
      <View style={fill}>
        <TextField
          id="stashMessageInput"
          accessibilityLabel="暂存说明"
          value={p.message}
          hint="暂存说明（可选）"
          disabled={disabled()}
          submit={p.onCreate}
        />
      </View>
      <View style={{ ...row, gap: 6, flexShrink: 0 }}>
        <Check
          label="包含未跟踪文件"
          on={p.includeUntracked()}
          disabled={disabled()}
          toggle={() => p.includeUntracked.set(!p.includeUntracked())}
        />
        <Text style={{ ...font(12, c().ink2), numberOfLines: 1 }}>包含未跟踪文件</Text>
      </View>
      <Btn
        id="createStashBtn"
        main
        label={p.busy() ? "处理中…" : "暂存当前改动"}
        density="lg"
        disabled={disabled()}
        onPress={p.onCreate}
      />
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
            <Text style={{ ...fill, ...font(12.5, c().ink), fontWeight: 500 }}>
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

export function StashDropConfirmBar(p: {
  target: () => StashDropTargetView | undefined;
  busy: () => boolean;
  blocked: () => boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      {p.target() ? (
        <Banner tone="danger" reveal style={{ ...row, gap: 10 }}>
          <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
            确定永久删除 {p.target()!.reference}（{p.target()!.message}）吗？此操作无法撤销。
          </Text>
          <Btn
            id="confirmDropStash"
            label="确认删除"
            framed
            color={c().delInk}
            density="sm"
            disabled={p.busy() || p.blocked()}
            style={{ backgroundColor: c().delBg, borderColor: c().delBar }}
            onPress={p.onConfirm}
          />
          <Btn
            label="取消"
            framed
            density="sm"
            disabled={p.busy() || p.blocked()}
            style={{ backgroundColor: c().surface }}
            onPress={p.onCancel}
          />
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
  busy: () => boolean;
  blocked: () => boolean;
  onRetry: () => void;
  onSelect: (commitId: string) => void;
  onApply: (entry: StashEntryView) => void;
  onPop: (entry: StashEntryView) => void;
  onRequestDrop: (entry: StashEntryView) => void;
}) {
  const active = (entry: StashEntryView) => p.selectedEntryCommitId() === entry.commitId;
  const actionDisabled = () => p.busy() || p.blocked();
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  const win = createVirtualWindow(
    () => p.entries().length,
    () => STASH_ENTRY_ROW_STEP,
    scrollTop,
    () => viewportHeight() || STASH_ENTRY_LIST_FALLBACK_HEIGHT,
  );
  const visibleEntries = computed(() => {
    const { start, end } = win();
    return p.entries().slice(start, end);
  });
  const virtualized = () => p.entries().length > VIRTUALIZE_MIN_ITEMS;
  effect(() => {
    void p.entries();
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
      untracked(() => {
        if (scrollTop() !== 0) scrollTop.set(0);
      });
    });
  });
  return (
    <View
      style={{
        width: 288,
        backgroundColor: c().chrome,
        borderRightWidth: 1,
        borderColor: c().line,
      }}
    >
      {p.loading() && !p.entries().length ? (
        <Skeleton />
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
          style={{ ...fill, padding: 8 }}
          smoothWheel
          onLayout={viewport.onLayout}
          onScroll={viewport.onScroll}
        >
          {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
          {visibleEntries().map((entry) => (
            <View
              testID={"stashItem-" + entry.index}
              style={{
                padding: 10,
                height: virtualized() ? STASH_ENTRY_CARD_HEIGHT : undefined,
                marginBottom: 4,
                borderRadius: dim.radiusMd,
                borderCurve: "continuous",
                borderWidth: 1,
                borderColor: active(entry) ? c().accentBorder : "transparent",
                backgroundColor: active(entry) ? c().selected : "transparent",
                gap: 6,
                ...feedback("row", "background-color, border-color"),
              }}
              hoverStyle={{ backgroundColor: active(entry) ? c().selected : c().hover }}
            >
              <FocusableRow
                role="button"
                focusable
                selected={active(entry)}
                accessibilityLabel={`${entry.reference}，${entry.message || "无说明"}${entry.branch ? `，分支 ${entry.branch}` : ""}`}
                onPress={() => p.onSelect(entry.commitId)}
                style={{ gap: 3, cursor: "pointer", borderRadius: dim.radiusSm }}
              >
                <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
                  <Text style={{ ...monoFont(11.5, c().accent), fontWeight: 600 }}>
                    {entry.reference}
                  </Text>
                  <Text style={{ ...monoFont(10.5, c().ink3), ...tabular }}>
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
                  <Text style={{ ...monoFont(10.5, c().ink3), numberOfLines: 1 }}>
                    分支 · {entry.branch}
                  </Text>
                ) : null}
              </FocusableRow>
              <View style={{ ...row, gap: 4 }}>
                <Btn
                  id={"applyStash-" + entry.index}
                  label="应用"
                  framed
                  density="xs"
                  disabled={actionDisabled()}
                  style={{ backgroundColor: c().canvas }}
                  onPress={() => p.onApply(entry)}
                />
                <Btn
                  id={"popStash-" + entry.index}
                  label="弹出"
                  framed
                  density="xs"
                  disabled={actionDisabled()}
                  style={{ backgroundColor: c().canvas }}
                  onPress={() => p.onPop(entry)}
                />
                <View style={fill} />
                <Btn
                  id={"dropStash-" + entry.index}
                  label="删除"
                  color={c().delInk}
                  density="xs"
                  disabled={actionDisabled()}
                  onPress={() => p.onRequestDrop(entry)}
                />
              </View>
            </View>
          ))}
          {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
        </Scroll>
      )}
    </View>
  );
}

export function StashDetailPanel(p: {
  hasSelection: () => boolean;
  detailLoading: () => boolean;
  detailErrorReason: () => string | undefined;
  files: () => StashFileView[];
  selectedFileKey: () => string | undefined;
  selectedFilePath: () => string | undefined;
  onSelectFile: (key: string) => void;
  preview: () => DiffPreviewState;
  softWrap: () => boolean;
}) {
  const active = (file: StashFileView) => p.selectedFileKey() === file.key;
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  const win = createVirtualWindow(
    () => p.files().length,
    () => 28,
    scrollTop,
    () => viewportHeight() || 136,
  );
  const visibleFiles = computed(() => {
    const { start, end } = win();
    return p.files().slice(start, end);
  });
  effect(() => {
    void p.files();
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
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
        <Skeleton code />
      ) : p.detailErrorReason() ? (
        <EmptyState
          tone="danger"
          label={p.detailErrorReason() || "暂存详情读取失败"}
          style={fill}
        />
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
              style={{ maxHeight: 148, padding: 6 }}
              smoothWheel
              onLayout={viewport.onLayout}
              onScroll={viewport.onScroll}
            >
              {!p.files().length ? (
                <Text style={{ ...font(12, c().ink3), padding: 10 }}>该暂存无文件改动</Text>
              ) : (
                <>
                  {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
                  {visibleFiles().map((file) => (
                    <FocusableRow
                      id={"stashFile-" + file.name}
                      role="button"
                      focusable
                      selected={active(file)}
                      accessibilityLabel={file.originalPath ? `${file.originalPath} 重命名为 ${file.path}` : file.path}
                      onPress={() => p.onSelectFile(file.key)}
                      style={{
                        ...row,
                        height: 28,
                        paddingHorizontal: 8,
                        borderRadius: dim.radiusSm,
                        gap: 8,
                        backgroundColor: active(file) ? c().selected : "transparent",
                        cursor: "pointer",
                        ...feedback("row", "background-color"),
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
                  ))}
                  {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
                </>
              )}
            </Scroll>
          </View>
          <DiffPreview
            state={p.preview}
            language={p.selectedFilePath}
            layout={() => "unified"}
            softWrap={p.softWrap}
          />
        </View>
      )}
    </View>
  );
}
