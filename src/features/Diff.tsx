import { Collapse, delayedLoading, interactionTransition } from "../ui/motion";
import { hasTextPatch, type DiffContent } from "../contracts/diff";
import { formatHeadSummary, pathOf, splitGitPath, type Change, type FileStatus, type ServiceResult } from "../contracts/git";
import { cleanup, computed, keymap, Text, View, signal, windowSize, type JSX } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, controlSize, font, monoFont, dim, row, fill, scalePx, textScale } from "../design/theme";
import { shortcutBinding, shortcutLabel } from "../design/shortcuts";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import {
  Badge,
  Banner,
  Btn,
  CodeDiffView,
  createCopyFeedback,
  DiffPreview,
  DiffStat,
  DiffTruncatedNotice,
  FocusableRow,
  Icon,
  PanelHeader,
  RowActionMenu,
  SectionHeading,
  Segmented,
  type DiffPreviewState,
  type RowActionItem,
} from "../ui/controls";

const willDeleteOnDiscard = (file?: FileStatus) =>
  !!file && (file.state.kind === "untracked" || file.state.index === "added");

function DiscardConfirmBanner(p: { s: State; path: string; willDelete?: boolean }) {
  return (
    <Banner tone="danger" style={{ ...row, flexWrap: "wrap", gap: 8 }}>
      <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500, ...fill, minWidth: 180 }}>
        {p.willDelete ? "将永久删除该新增文件，此操作无法恢复。" : "将丢弃该文件的全部未提交改动（含已暂存部分），此操作无法恢复。"}
      </Text>
      <Btn label={t("cancel")} size={12} framed disabled={!!p.s.busy()} density="sm" style={{ backgroundColor: c().surface }} onPress={() => p.s.cancelDiscard()} />
      <Btn id="confirmDiscard" label="确认撤销" size={12} danger disabled={!!p.s.busy()} density="sm" onPress={() => void p.s.discardFile(p.path)} />
    </Banner>
  );
}

function PathButton(p: { s: State; path: string; maxShrink?: boolean }) {
  const parts = () => splitGitPath(p.path);
  const copyFeedback = createCopyFeedback();
  return (
    <FocusableRow
      id="diffPath"
      role="button"
      focusable={!!p.path}
      accessibilityLabel={"复制路径 " + p.path}
      tooltip={p.path || undefined}
      onPress={() => {
        if (!p.path) return;
        void p.s.copy(p.path);
        copyFeedback.mark();
      }}
      style={{
        ...row,
        minHeight: dim.minTarget,
        paddingHorizontal: 5,
        paddingVertical: 3,
        marginLeft: -5,
        gap: 6,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        cursor: p.path ? "pointer" : "default",
        flexShrink: 1,
        minWidth: p.path ? Math.round(120 * textScale()) : 0,
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={p.path ? { backgroundColor: c().hover } : undefined}
    >
      <Text style={{ ...monoFont(12, c().ink3), lineHeight: scalePx(17), numberOfLines: 1, textOverflow: "ellipsis-middle", flexShrink: 1 }}>
        {parts().dir ? parts().dir + "/" : ""}
        <Text style={{ fontSize: 13, lineHeight: scalePx(17), color: c().ink, fontWeight: 600 }}>{parts().name}</Text>
      </Text>
      {copyFeedback.copied() ? (
        <View style={{ ...row, gap: 3, flexShrink: 0 }}>
          <Icon name="check" size={10} color={c().addInk} />
          <Text style={{ ...font(11, c().addInk), fontWeight: 500, numberOfLines: 1 }}>已复制</Text>
        </View>
      ) : null}
    </FocusableRow>
  );
}

type EmptyPatchHint = { title: string; detail?: string };
type ComparisonTabs = { options: readonly string[]; active: number; onSelect: (index: number) => void };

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
const statusBannerBg = (status: Change["status"]) => (status === "A" ? c().addBg : status === "D" ? c().delBg : c().warnBg);
const statusBannerInk = (status: Change["status"]) => (status === "A" ? c().addInk : status === "D" ? c().delInk : c().warnInk);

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
  headerExtra?: (paneWidth: () => number) => JSX.Element | null;
  overflowItems?: (paneWidth: () => number) => (RowActionItem | null | undefined)[];
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const s = p.s;
  const measuredPaneWidth = signal(0);
  const paneWidth = computed(
    () => measuredPaneWidth() || Math.max(0, windowSize().width - (s.measured() ?? s.left())),
  );
  const scale = () => textScale();
  const hasTabs = () => !!p.comparisonTabs;
  const tabsInSecondaryBar = () =>
    hasTabs() && paneWidth() < (p.isNonText ? 560 : 780) * scale();
  const discardInMenu = () => !p.readOnly && paneWidth() < 560 * scale();
  const discardBlocked = computed(() => s.discardBlockReason(p.fileStatus));
  const showConflictBadge = () => !p.readOnly && p.fileStatus?.state.kind === "unmerged";
  const allOverflowItems = computed<(RowActionItem | null | undefined)[]>(() => {
    const base = p.overflowItems ? p.overflowItems(paneWidth) : [];
    const items: (RowActionItem | null | undefined)[] = [...base];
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
  const showHeader = computed(() => p.showHeader !== false);
  const showInlineTabs = computed(() => hasTabs() && !tabsInSecondaryBar());
  const showSecondaryTabs = computed(() => tabsInSecondaryBar());
  const showInlineDiscard = computed(() => !p.readOnly && !discardInMenu());
  const showConflictBadgeComputed = computed(() => showConflictBadge());
  return (
    <View
      style={{ ...fill, backgroundColor: c().canvas }}
      onLayout={(e) => {
        const next = e.bounds.size.width;
        if (next > 0 && Math.abs(next - measuredPaneWidth()) > 0.5) {
          measuredPaneWidth.set(next);
        }
      }}
    >
      <If when={showHeader()}>
        <>
          <PanelHeader style={{ overflow: "hidden" }}>
            <PathButton s={s} path={p.path} />
            <If when={showConflictBadgeComputed()}>
              <Badge label="冲突" tone="del" size={10.5} style={{ flexShrink: 0 }} />
            </If>
            {p.headerExtra?.(paneWidth) ?? null}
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
                label={t("discard")}
                tip={discardBlocked() ?? undefined}
                disabled={!!p.switching || !s.capabilities.discard || !!s.busy() || !!discardBlocked()}
                size={12}
                color={c().delInk}
                density="sm"
                style={{ paddingHorizontal: 9, flexShrink: 0 }}
                onPress={() => s.requestDiscard(p.path)}
              />
            </If>
            <RowActionMenu
              id="diffHeaderOverflow"
              accessibilityLabel="更多差异视图操作"
              items={allOverflowItems()}
            />
          </PanelHeader>
          <If when={showSecondaryTabs()}>
            <View
              testID="diffComparisonSubbar"
              style={{
                ...row,
                height: scalePx(34),
                paddingHorizontal: dim.pad,
                gap: 8,
                backgroundColor: c().chrome,
                borderBottomWidth: 1,
                borderColor: c().line,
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
        <DiscardConfirmBanner s={s} path={p.path} willDelete={willDeleteOnDiscard(p.fileStatus)} />
      </Collapse>
      {p.children}
    </View>
  );
}

export function Diff(p: {
  s: State; file?: Change; fileStatus?: FileStatus; labels?: string[];
  readOnly?: boolean; switching?: boolean; fullContext?: boolean; canExpandContext?: boolean;
  onToggleFullContext?: () => void; comparisonTabs?: ComparisonTabs;
}) {
  const s = p.s,
    stats = signal({ added: 0, deleted: 0 });
  const hasFile = computed(() => !!p.file);
  const showLoading = delayedLoading(() => !!p.switching);
  const fileKey = computed(() => (p.file ? pathOf(p.file) : ""));
  const asking = computed(() => !p.readOnly && !!fileKey() && s.discardTarget() === fileKey());
  const supportsSplit = computed(() => !!p.file && p.file.status !== "A" && p.file.status !== "D");
  const split = computed(() => supportsSplit() && s.pref().split);
  const isExpanded = computed(() => (p.onToggleFullContext ? !!p.fullContext : false));
  const canExpand = computed(() => p.onToggleFullContext ? !!p.canExpandContext : false);
  function toggleExpand() {
    p.onToggleFullContext?.();
  }
  cleanup(
    keymap.bind(
      {
        [shortcutBinding("diffContext")]: () => {
          if (canExpand()) toggleExpand();
        },
      },
      { when: "notEditing" },
    ),
  );

  function content() {
    const f = () => p.file!;
    const currentPatch = () => f().patch;
    // 切换文件时重建原生差异视图，避免沿用上一份补丁的高亮状态。
    function renderPatch(path: string) {
      if (!path) return null;
      // 同一份补丁的所有分隔行共享标题，避免逐行扫描整个文件。
      const headers = computed(() => currentPatch().match(/^@@.*$/gm));
      return (
        <CodeDiffView
          onStatsChange={(next) => stats.set(next)}
          patch={currentPatch()}
          renderSeparator={(sep) => (
            <View
              style={{
                ...row,
                height: Math.max(dim.line + 4, 28),
                paddingHorizontal: 16,
                backgroundColor: c().chrome,
                borderTopWidth: 1,
                borderBottomWidth: 1,
                borderColor: c().lineSoft,
                gap: 10,
              }}
            >
              <Text style={{ ...fill, ...monoFont(11.5, c().ink3), numberOfLines: 1 }}>
                {headers()?.[sep.gap] ?? sep.header}
              </Text>
              {canExpand() && !isExpanded() && (p.onToggleFullContext || sep.gap > 0) ? (
                <Btn
                  label="展开省略的上下文"
                  size={11.5}
                  density="xs"
                  onPress={toggleExpand}
                />
              ) : null}
            </View>
          )}
          language={path}
          layout={split() ? "split" : "unified"}
          softWrap={s.pref().wrap}
        />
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
        headerExtra={(paneWidth) => {
          const compactToggles = computed(
            () => paneWidth() < (p.comparisonTabs ? 780 : 580) * textScale(),
          );
          const compactLayout = computed(() => paneWidth() < 420 * textScale());
          const compactLoading = computed(() => showLoading() && paneWidth() < 560 * textScale());
          const showSplitSegmented = computed(() => supportsSplit() && !compactLayout());
          const showExpandBtn = computed(() => canExpand() && !compactToggles());
          const showWrapBtn = computed(() => !compactToggles());
          return (
            <>
              <If
                when={compactLoading()}
                else={
                  <>
                    <DiffStat added={stats().added} deleted={stats().deleted} />
                    <If when={showLoading()}>
                      <Text role="status" accessibilityLiveRegion="polite" style={{ ...font(12, c().ink2), flexShrink: 0 }}>
                        正在读取差异…
                      </Text>
                    </If>
                  </>
                }
              >
                <Text role="status" accessibilityLiveRegion="polite" style={{ ...font(11.5, c().ink2), flexShrink: 0 }}>
                  读取中…
                </Text>
              </If>
              <View style={fill} />
              <If when={showSplitSegmented()}>
                <Segmented
                  accessibilityLabel="差异视图布局"
                  options={[t("split"), t("unified")]}
                  active={split() ? 0 : 1}
                  onSelect={(i) => s.save({ split: i === 0 })}
                />
              </If>
              <If when={showExpandBtn()}>
                <Btn
                  id="toggleFullContext"
                  icon="expand"
                  label={isExpanded() ? "默认上下文" : "完整上下文"}
                  tip={`切换上下文行数（${shortcutLabel("diffContext")}）`}
                  size={12}
                  selected={isExpanded()}
                  pressed={isExpanded()}
                  density="sm"
                  style={{ paddingHorizontal: 9, flexShrink: 0 }}
                  onPress={toggleExpand}
                />
              </If>
              <If when={showWrapBtn()}>
                <Btn
                  label={t("wrap")}
                  tip={`切换自动换行（${shortcutLabel("diffWrap")}）`}
                  size={12}
                  selected={s.pref().wrap}
                  pressed={s.pref().wrap}
                  density="sm"
                  style={{ paddingHorizontal: 9, flexShrink: 0 }}
                  onPress={() => s.save({ wrap: !s.pref().wrap })}
                />
              </If>
            </>
          );
        }}
        overflowItems={(paneWidth) => {
          const compactToggles = paneWidth() < (p.comparisonTabs ? 780 : 580) * textScale();
          const compactLayout = paneWidth() < 420 * textScale();
          const items: (RowActionItem | null | undefined)[] = [];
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
          if (compactToggles) {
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
              <If when={!!p.file && p.file.status !== "M"}>
                <View
                  style={{
                    ...row,
                    paddingHorizontal: 16,
                    height: controlSize.lg.height,
                    gap: 7,
                    backgroundColor: statusBannerBg(p.file!.status),
                    borderBottomWidth: 1,
                    borderColor: c().lineSoft,
                  }}
                >
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: statusBannerInk(p.file!.status),
                    }}
                  />
                  <Text style={{ ...font(12, statusBannerInk(p.file!.status)), fontWeight: 500 }}>
                    {statusBannerLabel(p.file!.status)}
                  </Text>
                </View>
              </If>
            }
          >
            <View
              style={{
                ...row,
                height: controlSize.md.height,
                backgroundColor: c().chrome,
                borderBottomWidth: 1,
                borderColor: c().line,
              }}
            >
              {[0, 1].map((idx) => (
                <View
                  style={{
                    ...row,
                    ...fill,
                    height: "100%",
                    paddingLeft: 16,
                    gap: 6,
                    borderLeftWidth: idx === 1 ? 1 : 0,
                    borderColor: c().line,
                  }}
                >
                  <View
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: 3,
                      backgroundColor: idx === 0 ? c().delBar : c().addBar,
                    }}
                  />
                  <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>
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
          <SectionHeading level={2} style={{ ...font(16.5, c().ink), fontWeight: 500, letterSpacing: -0.2 }}>
            {s.history() ? "暂无可预览的改动" : t("empty")}
          </SectionHeading>
          {!s.history() && s.overview()?.head ? (
            <Text style={{ ...font(12, c().ink3), textAlign: "center" }}>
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


export function Patch(p: {
  s: State; path: string; switching: boolean; fileStatus?: FileStatus; readOnly?: boolean;
  result?: ServiceResult<DiffContent>; retry: () => void; labels: string[]; emptyHint?: EmptyPatchHint;
  status?: Change["status"]; fullContext?: boolean; onToggleFullContext?: () => void;
  comparisonTabs?: ComparisonTabs;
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
        style={{ ...monoFont(11.5, c().ink3), numberOfLines: 2, maxWidth: "85%", textOverflow: "ellipsis-middle", textAlign: "center" }}
      >
        {p.path}
      </Text>
      <View style={{ width: 22, height: 1, backgroundColor: c().lineStrong, marginVertical: 1 }} />
    </>
  );
  const isTruncated = computed(() => !!content()?.truncated);
  return (
    <View style={fill}>
      <If when={isTruncated()}>
        <DiffTruncatedNotice
          message={
            p.fullContext && p.onToggleFullContext
              ? "完整上下文超过 128 KiB 预览上限，可能未包含文件后部改动"
              : undefined
          }
          action={
            p.fullContext && p.onToggleFullContext ? (
              <Btn
                id="collapseFullContext"
                label="收起上下文"
                size={12}
                framed
                density="sm"
                style={{ backgroundColor: c().surface }}
                onPress={p.onToggleFullContext}
              />
            ) : undefined
          }
        />
      </If>
      {hasPatch() ? (
        <Diff
          s={p.s}
          file={patch()}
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
          isNonText
          comparisonTabs={p.comparisonTabs}
          showHeader={!isReadOnly() && !!p.path}
          headerExtra={() => <View style={fill} />}
        >
          <DiffPreview state={previewState} header={stateHeader} />
        </DiffChrome>
      )}
    </View>
  );
}
