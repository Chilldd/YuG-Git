import { computed, Scroll, signal, Text, View, windowSize, type JSX } from "nsh";
import type { State } from "../app/state";
import { palette as c, focusRingStyle, border, fill, row, font, monoFont, dim, scalePx, tabular } from "../design/theme";
import { Badge, Banner, Btn, ModalDialog, type BannerTone, type ControlFocusBinder } from "../ui/controls";
import { retainSnapshot } from "../ui/motion";
import { createRowNavigation, createVirtualViewport, createVirtualWindow, VIRTUALIZE_MIN_ITEMS, VIRTUALIZE_OVERSCAN } from "../ui/virtualWindow";

const previewFileRowStep = () => scalePx(44);

function actionTone(action: string): "neutral" | "modified" | "add" | "del" | "renamed" | "untracked" {
  if (action === "新增" || action === "A") return "add";
  if (action === "删除" || action === "D") return "del";
  if (action === "修改" || action === "M") return "modified";
  if (action === "重命名" || action === "移动" || action === "R") return "renamed";
  if (action === "未跟踪" || action === "?") return "untracked";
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
  // 保留最近一次提交预览快照，确保 180ms 退场动画期间文案、文件列表与警告条不瞬间清空塌陷。
  const display = retainSnapshot(preview);
  const submitting = () =>
    executing() ||
    props.s.busy() === "commit" ||
    props.s.busy() === "amend" ||
    props.s.busy() === "push";
  const dialogTitle = () => {
    const p = display();
    if (!p) return "";
    if (p.amend) return `追加到上次提交 (Amend) · ${p.branch}`;
    if (p.mode === "push") return `提交并推送到 ${p.branch}`;
    return `提交到 ${p.branch}`;
  };
  const confirmLabel = () => {
    const p = display();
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
    const p = display();
    if (!p) return "";
    if (p.amend) return p.head ? `原提交 ${p.head.slice(0, 7)}（${p.head}）` : "原提交";
    return p.head ?? "首次提交";
  };
  const dialogDescription = () => {
    const p = display();
    if (!p) return undefined;
    const countText = p.amend && p.files.length === 0 ? "仅修改提交说明" : `共 ${p.files.length} 个文件`;
    return `${p.root}，${countText}`;
  };
  const bodyMaxHeight = () =>
    Math.max(120, Math.min(320, windowSize().height - dim.overlayMargin * 2 - (display()?.rewritePublishedWarning ? 171 : 121)));
  const viewport = createVirtualViewport();
  const filesTop = signal(0);
  const previewFiles = computed(() => display()?.files ?? []);
  const previewWindow = createVirtualWindow(
    () => previewFiles().length,
    previewFileRowStep,
    () => {
      // 预览行含路径、重命名和状态。让原生滚动连续移动，仅在跨过半个预渲染区后
      // 才更新整组槽位。两端至少保留一半缓冲，键盘导航仍用实际滚动位置。
      const y = Math.max(0, viewport.scrollTop() - filesTop());
      const step = previewFileRowStep() * VIRTUALIZE_OVERSCAN;
      return Math.round(y / step) * step;
    },
    () => viewport.viewportHeight() || bodyMaxHeight(),
  );
  const nav = createRowNavigation(viewport, previewWindow, () => previewFiles().length, previewFileRowStep, filesTop);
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
      onOpenChange={(e) => { if (!e.open && !submitting()) cancel(); }}
      surfaceStyle={{ width: 520, gap: 14 }}
    >
      {display()?.rewritePublishedWarning ? (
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
        ref={nav.attach}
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
            <InfoRow label="仓库" value={display()?.root ?? ""} mono tip={display()?.root} />
            <InfoRow label="分支" value={display()?.branch ?? ""} />
            <InfoRow
              label={display()?.amend ? "原提交" : "基于提交"}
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
              <Text style={{ ...font(13.5, c().ink), lineHeight: 19 }}>{display()?.message}</Text>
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
                {display()?.amend && display()?.files.length === 0
                  ? "仅修改提交说明（不改动文件）"
                  : `已选 ${display()?.files.length ?? 0} 个文件`}
              </Text>
            </View>
            {display()?.files.length ? (
              <View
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
                <Each of={visiblePreviewFiles()} key="index">
                  {(f, offset) => {
                    const navigation = nav.bind(offset);
                    return (
                      <View
                        ref={navigation.controlRef}
                        focusable={previewFiles().length > VIRTUALIZE_MIN_ITEMS}
                        onFocus={navigation.onFocus}
                        onBlur={navigation.onBlur}
                        accessibilityLabel={f().action + " " + f().path}
                        focusVisibleStyle={focusRingStyle()}
                        style={{
                          ...row,
                          gap: 8,
                          height: previewFileRowStep(),
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderTopWidth: previewWindow().start + offset() === 0 ? 0 : 1,
                          borderColor: c().lineSoft,
                        }}
                      >
                        <Badge label={f().action} tone={actionTone(f().action)} size={10.5} style={{ flexShrink: 0 }} />
                        <View style={{ ...fill, gap: 1 }}>
                          {f().originalPath ? (
                            <Text
                              style={{
                                ...monoFont(11, c().ink3),
                                numberOfLines: 1,
                                textOverflow: "ellipsis-middle",
                              }}
                            >
                              {f().originalPath} →
                            </Text>
                          ) : null}
                          <Text
                            style={{
                              ...monoFont(12, c().ink),
                              numberOfLines: 1,
                              textOverflow: "ellipsis-middle",
                            }}
                          >
                            {f().path}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
                {previewWindow().bottomSpacer > 0 ? (
                  <View style={{ height: previewWindow().bottomSpacer }} />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      </Scroll>
      <View style={{ ...row, justifyContent: "flex-end", gap: 10 }}>
        <Btn label="取消" framed disabled={submitting()} onPress={cancel} />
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
  focusControl?: ControlFocusBinder;
}) {
  return (
    <Banner
      tone={props.tone}
      label={props.label}
      busy={props.busy}
      reveal={props.reveal}
      style={{ ...row, flexWrap: "wrap", gap: 8 }}
    >
      <View style={{ ...fill, minWidth: 180, gap: 4 }}>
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
          {...(props.focusControl?.(props.copyId ?? "copyStatusSha") ?? {})}
        />
      ) : null}
      {props.actions}
      {props.overflow ?? null}
    </Banner>
  );
}

export function CommitReport(props: { s: State; overflow?: JSX.Element | null; focusControl?: ControlFocusBinder }) {
  const s = props.s;
  const result = s.submission.report;
  const focus = (key: string) => props.focusControl?.(key) ?? {};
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
      focusControl={props.focusControl}
      actions={
        <>
          {result()?.retryPush ? (
            <Btn
              id="retryPush"
              label="重试推送"
              main
              disabled={!!s.busy() || s.refreshing()}
              onPress={() => void s.retryPushAfterCommit()}
              {...focus("retryPush")}
            />
          ) : null}
          <Btn label="查看历史" framed onPress={() => s.setHistory(true)} {...focus("commitHistory")} />
          {result()?.refresh ? (
            <Btn
              label="重新读取"
              framed
              disabled={s.refreshing() || !!s.busy()}
              onPress={() => void s.refresh()}
              {...focus("commitRefresh")}
            />
          ) : (
            <Btn
              label={result()?.review ? "已人工核对" : "关闭提示"}
              framed
              onPress={s.submission.dismiss}
              {...focus("commitDismiss")}
            />
          )}
        </>
      }
    />
  );
}
