import { computed, effect, Scroll, signal, Text, View, windowSize, type JSX, type ScrollRef, type ViewRef } from "nsh";
import type { State } from "../app/state";
import { palette as c, border, fill, row, font, monoFont, dim, tabular, scalePx, focusRingStyle } from "../design/theme";
import { Badge, Banner, Btn, FocusableRow, ModalDialog, type BannerTone } from "../ui/controls";
import {
  createVirtualListNavigation,
  createVirtualViewport,
  createVirtualWindow,
} from "../ui/virtualWindow";

const PREVIEW_FILE_ROW_BASE = 44;
const previewFileRowHeight = () => scalePx(PREVIEW_FILE_ROW_BASE);

function actionTone(action: string): "neutral" | "accent" | "add" | "del" {
  if (action === "新增" || action === "A") return "add";
  if (action === "删除" || action === "D") return "del";
  if (action === "修改" || action === "M") return "accent";
  return "neutral";
}

function InfoRow(p: { label: string; value: string; mono?: boolean; tip?: string }) {
  return (
    <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
      <Text style={{ ...font(11.5, c().ink3), fontWeight: 500, width: 64, flexShrink: 0, lineHeight: 17 }}>
        {p.label}
      </Text>
      <View
        style={{ ...row, ...fill, minWidth: 0 }}
        tooltip={p.tip}
      >
        <Text
          style={{
            ...(p.mono ? monoFont(12, c().ink) : font(12.5, c().ink)),
            lineHeight: 17,
            numberOfLines: p.mono ? 1 : 2,
            textOverflow: "ellipsis-middle",
          }}
        >
          {p.value}
        </Text>
      </View>
    </View>
  );
}

export function PreviewDialog(props: { s: State }) {
  const { preview, cancel, executing } = props.s.submission;
  const submitting = () =>
    executing() ||
    props.s.busy() === "commit" ||
    props.s.busy() === "amend" ||
    props.s.busy() === "push";
  const dialogTitle = () => {
    const p = preview();
    if (!p) return "";
    if (p.amend) return `追加到上次提交 (Amend) · ${p.branch}`;
    if (p.mode === "push") return `提交并推送到 ${p.branch}`;
    return `提交到 ${p.branch}`;
  };
  const confirmLabel = () => {
    const p = preview();
    if (submitting()) {
      if (p?.amend) return "正在追加提交…";
      if (p?.mode === "push") return "正在提交并推送…";
      return "正在提交…";
    }
    if (!p) return "确认提交";
    if (p.amend) return "确认追加提交";
    if (p.mode === "push") return "确认提交并推送";
    return "确认提交";
  };
  const headLabel = () => {
    const p = preview();
    if (!p) return "";
    if (p.amend) return p.head ? `原提交 ${p.head.slice(0, 7)}（${p.head}）` : "原提交";
    return p.head ?? "首次提交";
  };
  const dialogDescription = () => {
    const p = preview();
    if (!p) return undefined;
    const countText = p.amend && p.files.length === 0 ? "仅修改提交说明" : `共 ${p.files.length} 个文件`;
    return `${p.root}，${countText}`;
  };
  const bodyMaxHeight = () =>
    Math.max(120, Math.min(320, windowSize().height - dim.overlayMargin * 2 - (preview()?.rewritePublishedWarning ? 171 : 121)));
  const viewport = createVirtualViewport();
  let scroller: ScrollRef | undefined;
  let filesContainer: ViewRef | undefined;
  let cancelButton: ViewRef | undefined;
  effect(() => {
    if (!preview()) return;
    cancelButton?.focus();
  });
  const filesTop = signal(0);
  const previewFiles = computed(() => preview()?.files ?? []);
  const previewWindow = createVirtualWindow(
    () => previewFiles().length,
    previewFileRowHeight,
    () => Math.max(0, viewport.scrollTop() - filesTop()),
    () => viewport.viewportHeight() || bodyMaxHeight(),
  );
  const nav = createVirtualListNavigation({
    count: () => previewFiles().length,
    rowStep: previewFileRowHeight,
    viewport,
    virtualWindow: previewWindow,
    scrollRef: () => scroller,
    containerRef: () => filesContainer,
    offset: () => filesTop(),
    viewportHeight: () => viewport.viewportHeight() || bodyMaxHeight(),
    resetKey: () => preview(),
  });
  const visiblePreviewFiles = computed(() => {
    const { start, end } = previewWindow();
    return previewFiles().slice(start, end);
  });
  return (
    <ModalDialog
      testID="commitPreview"
      role="alertdialog"
      title={dialogTitle() || confirmLabel()}
      description={dialogDescription()}
      open={!!preview()}
      autoFocus={false}
      onOpenChange={(e) => { if (!e.open && !submitting()) cancel(); }}
      surfaceStyle={{ width: 520, gap: 14 }}
    >
      {preview()?.rewritePublishedWarning ? (
        <View
          style={{
            ...border(dim.radiusMd),
            borderColor: c().warnBorder,
            backgroundColor: c().warnBg,
            paddingHorizontal: 12,
            paddingVertical: 8,
          }}
        >
          <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500, lineHeight: 18 }}>
            上次提交可能已推送至远端，追加将改写提交历史
          </Text>
        </View>
      ) : null}
      <Scroll
        ref={(el) => {
          scroller = el;
        }}
        style={{ maxHeight: bodyMaxHeight(), flexShrink: 1, minHeight: 0 }}
        smoothWheel
        onLayout={viewport.onLayout}
        onScroll={viewport.onScroll}
      >
        <View style={{ gap: 12 }}>
          <View
            style={{
              ...border(dim.radiusMd),
              borderColor: c().lineSoft,
              backgroundColor: c().canvas,
              paddingHorizontal: 12,
              paddingVertical: 10,
              gap: 7,
            }}
          >
            <InfoRow label="仓库" value={preview()?.root ?? ""} mono tip={preview()?.root} />
            <InfoRow label="分支" value={preview()?.branch ?? ""} />
            <InfoRow
              label={preview()?.amend ? "原提交" : "基于提交"}
              value={headLabel()}
              tip={headLabel()}
            />
          </View>
          <View style={{ gap: 5 }}>
            <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>提交说明</Text>
            <View
              style={{
                ...border(dim.radiusMd),
                borderColor: c().lineSoft,
                backgroundColor: c().surface,
                paddingHorizontal: 10,
                paddingVertical: 8,
              }}
            >
              <Text style={{ ...font(13.5, c().ink), lineHeight: 19 }}>{preview()?.message}</Text>
            </View>
          </View>
          <View
            style={{ gap: 6 }}
            onLayout={(e) => {
              const y = Math.max(0, e.bounds.origin.y);
              if (y !== filesTop()) filesTop.set(y);
            }}
          >
            <View style={{ ...row, justifyContent: "space-between", gap: 8 }}>
              <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>变更文件</Text>
              <Text style={{ ...font(12, c().ink2), ...tabular }}>
                {preview()?.amend && preview()?.files.length === 0
                  ? "仅修改提交说明（不改动文件）"
                  : `已选 ${preview()?.files.length ?? 0} 个文件`}
              </Text>
            </View>
            {preview()?.files.length ? (
              <View
                ref={(el) => {
                  filesContainer = el;
                }}
                role="listbox"
                accessibilityLabel="变更文件列表"
                focusable={previewFiles().length > 0}
                onFocus={nav.onContainerFocus}
                onBlur={nav.onContainerBlur}
                focusVisibleStyle={focusRingStyle()}
                style={{
                  ...border(dim.radiusMd),
                  borderColor: c().lineSoft,
                  backgroundColor: c().canvas,
                  overflow: "hidden",
                }}
              >
                {previewWindow().topSpacer > 0 ? (
                  <View style={{ height: previewWindow().topSpacer }} />
                ) : null}
                {visiblePreviewFiles().map((f, offset) => {
                  const index = previewWindow().start + offset;
                  const rowId = "previewFile-" + f.path;
                  return (
                    <FocusableRow
                      id={rowId}
                      rowRef={nav.rowRef(index)}
                      role="option"
                      focusable
                      accessibilityLabel={`${f.action} ${f.originalPath ? `${f.originalPath} → ${f.path}` : f.path}`}
                      onPress={() => nav.focusRow(index)}
                      onFocus={() => nav.onRowFocus(index)}
                      onBlur={() => nav.onRowBlur(index)}
                      style={{
                        ...row,
                        gap: 8,
                        height: previewFileRowHeight(),
                        paddingHorizontal: 10,
                        paddingVertical: scalePx(6),
                        borderTopWidth: index === 0 ? 0 : 1,
                        borderColor: c().lineSoft,
                      }}
                    >
                      <Badge label={f.action} tone={actionTone(f.action)} size={10.5} style={{ flexShrink: 0 }} />
                      <View style={{ ...fill, gap: scalePx(1) }}>
                        {f.originalPath ? (
                          <Text
                            style={{
                              ...monoFont(11, c().ink3),
                              lineHeight: 14,
                              numberOfLines: 1,
                              textOverflow: "ellipsis-middle",
                            }}
                          >
                            {f.originalPath} →
                          </Text>
                        ) : null}
                        <Text
                          style={{
                            ...monoFont(12, c().ink),
                            lineHeight: 16,
                            numberOfLines: 1,
                            textOverflow: "ellipsis-middle",
                          }}
                        >
                          {f.path}
                        </Text>
                      </View>
                    </FocusableRow>
                  );
                })}
                {previewWindow().bottomSpacer > 0 ? (
                  <View style={{ height: previewWindow().bottomSpacer }} />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      </Scroll>
      <View style={{ ...row, justifyContent: "flex-end", gap: 10 }}>
        <Btn
          label="取消"
          framed
          disabled={submitting()}
          buttonRef={(node) => {
            cancelButton = node;
          }}
          onPress={cancel}
        />
        <Btn
          id="confirmCommit"
          label={confirmLabel()}
          icon={submitting() ? "refresh" : undefined}
          busy={submitting()}
          disabled={submitting() || !!props.s.busy()}
          main
          onPress={() => void props.s.confirmCommit()}
        />
      </View>
    </ModalDialog>
  );
}

export function OperationStatusBanner(props: {
  tone: BannerTone;
  label?: string;
  busy?: boolean;
  reveal?: boolean;
  title: string;
  details?: string;
  copyValue?: string;
  copyLabel?: string;
  copyId?: string;
  onCopy?: (value: string) => void;
  actions?: JSX.Element | (JSX.Element | null)[];
  overflow?: JSX.Element | null;
}) {
  return (
    <Banner
      tone={props.tone}
      label={props.label}
      busy={props.busy}
      reveal={props.reveal}
      style={{ ...row, gap: 12 }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text style={{ ...font(13, c().ink), fontWeight: 600 }}>{props.title}</Text>
        {props.details ? (
          <Scroll style={{ maxHeight: 76 }} smoothWheel>
            <Text style={monoFont(12, c().ink2)}>{props.details}</Text>
          </Scroll>
        ) : null}
      </View>
      {props.copyValue && props.onCopy ? (
        <Btn
          id={props.copyId ?? "copyStatusSha"}
          label={props.copyLabel ?? "复制提交 SHA"}
          tip={props.copyLabel ?? "复制提交 SHA"}
          size={12}
          framed
          density="sm"
          style={{ backgroundColor: c().surface }}
          onPress={() => props.onCopy?.(props.copyValue ?? "")}
        />
      ) : null}
      {props.actions}
      {props.overflow ?? null}
    </Banner>
  );
}

export function CommitReport(props: { s: State; overflow?: JSX.Element | null }) {
  const s = props.s;
  const result = s.submission.report;
  const title = () => {
    const r = result();
    if (!r) return "";
    return r.title + (r.refresh ? " · 刷新失败" : "");
  };
  const details = () => [result()?.details, result()?.refreshDetails].filter(Boolean).join("\n");
  return (
    <OperationStatusBanner
      tone={result()?.tone ?? "warn"}
      title={title()}
      details={details()}
      copyValue={result()?.commitId}
      copyId="copyCommitReportSha"
      copyLabel="复制提交 SHA"
      onCopy={(value) => void s.copy(value)}
      overflow={props.overflow}
      actions={
        <>
          {result()?.retryPush ? (
            <Btn
              id="retryPush"
              label="重试推送"
              main
              disabled={!!s.busy() || s.refreshing()}
              onPress={() => void s.retryPushAfterCommit()}
            />
          ) : null}
          <Btn label="查看历史" framed onPress={() => s.setHistory(true)} />
          {result()?.refresh ? (
            <Btn label="重新读取" framed disabled={s.refreshing() || !!s.busy()} onPress={() => void s.refresh()} />
          ) : (
            <Btn label={result()?.review ? "已人工核对" : "关闭提示"} framed onPress={s.submission.dismiss} />
          )}
        </>
      }
    />
  );
}
