import {
  Collapse,
  FadeLabel,
  animateNextLayout,
  createFadeMotion,
  createHighlightMotion,
  interactionTransition,
  motionDuration,
  motionOpacity,
} from "../ui/motion";
import { cleanup, computed, effect, keymap, signal, Text, untracked, View, windowSize, type JSX, type ViewRef } from "nsh";
import { palette as c, border, row, fill, font, monoFont, dim, scalePx, scaledControlHeight, tabular, textScale, typeScale } from "../design/theme";
import { shortcutBinding, shortcutLabel } from "../design/shortcuts";
import { Badge, Btn, createCopyFeedback, Flyout, FocusableRow, Icon, Kbd, TextArea } from "../ui/controls";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

const modes = ["commit", "push", "amend"] as const;
const SHORTCUT_MIN_PANEL = 268;
const PUSH_SHORTCUT_MIN_PANEL = 300;

export type LatestCommitSummary = {
  sha: string;
  subject: string;
  author?: string;
  date?: string;
  fullSha?: string;
};

function CommitModeMenu(props: { s: State; trigger: JSX.Element }) {
  const s = props.s;
  return (
    <Flyout label="提交操作" id="commit" open={s.popup} width={232} above end trigger={props.trigger}>
      {modes.map((m) => (
        <Btn
          label={t(m)}
          selected={s.commitMode() === m}
          disabled={
            !s.capabilities.commit ||
            (m === "push" && !s.capabilities.remoteSync) ||
            (m === "amend" && !s.commitGate.canAmend())
          }
          density="item"
          style={{ justifyContent: "flex-start" }}
          onPress={() => {
            s.setCommitMode(m);
            s.popup.set("");
          }}
        />
      ))}
    </Flyout>
  );
}

export function CommitPanel(props: { s: State; latestCommit?: LatestCommitSummary }) {
  const s = props.s;
  const mode = () => s.commitMode(),
    composing = signal(false),
    panelFocused = signal(false),
    blockReasonRef = signal<ViewRef | null>(null),
    latestCopy = createCopyFeedback();
  let panelRef: ViewRef | null = null;
  let latestCardRef: ViewRef | null = null;
  let cleanModeBtnRef: ViewRef | null = null;
  let focusToken = 0;
  cleanup(
    keymap.bind(
      {
        [shortcutBinding("commit")]: () => {
          if (panelFocused() && !composing()) s.submit();
        },
        [shortcutBinding("commitPush")]: () => {
          if (panelFocused() && !composing() && s.capabilities.commit && s.capabilities.remoteSync) {
            s.submit("push");
          }
        },
      },
      { when: "always" },
    ),
  );
  const totalCount = () => s.overviewFiles().length;
  const panelWidth = () => s.measured() ?? s.left();
  // 在小窗口放大系统文字时，至少为文件列表保留一整行和滚动空间。
  const compact = computed(() => windowSize().height < 500 * textScale());
  const showShortcut = computed(
    () => panelWidth() >= (mode() === "push" ? PUSH_SHORTCUT_MIN_PANEL : SHORTCUT_MIN_PANEL) * textScale(),
  );
  const committableCount = s.committableCount;
  const chosenCount = () => s.chosen().length;
  const selectionSummary = () => {
    const chosen = chosenCount();
    const committable = committableCount();
    const total = totalCount();
    return committable < total ? `已选 ${chosen}/${committable} · 共 ${total}` : `已选 ${chosen}/${total}`;
  };
  const cleanNative = () =>
    !!s.overview()?.isClean && s.overviewFiles().length === 0;
  // 结果未知或刷新失败时必须保留真实状态与阻断说明，不提前切换为「工作区干净」。
  const showCleanSummary = computed(() => cleanNative() && mode() !== "amend" && !s.submission.blocked());
  const isAmendMode = computed(() => mode() === "amend");
  const hasBlockReason = computed(() => !!s.commitGate.submitBlockReason());
  // 收起阻塞提示时保留最后一条文案，避免文字先消失造成高度瞬塌。
  const displayBlockReason = computed((prev?: string): string => s.commitGate.submitBlockReason() || prev || "");
  const latest = () => {
    const supplied = props.latestCommit;
    if (supplied) {
      return {
        sha: supplied.sha,
        fullSha: supplied.fullSha ?? supplied.sha,
        subject: supplied.subject,
        author: supplied.author,
        date: supplied.date,
      };
    }
    const head = s.overview()?.head;
    if (!head?.commit) return undefined;
    const headRow = s.logState.headCommitRow();
    if (headRow) {
      return {
        sha: headRow.sha,
        fullSha: headRow.fullSha,
        subject: headRow.subject,
        author: headRow.author,
        date: headRow.date,
      };
    }
    return {
      sha: head.commit.slice(0, 7),
      fullSha: head.commit,
      subject: "",
    };
  };
  const isSubmitting = () => {
    const kind = s.activeOperation()?.kind;
    return kind === "commit" || kind === "amend" || kind === "push" || s.submission.executing();
  };
  const isPushing = computed(() => s.activeOperation()?.kind === "push");
  const pushPendingRetry = computed(() => !!s.submission.report()?.retryPush);

  // 同仓库内从提交表单切换至干净工作区摘要（或反向恢复）时，局部动画化卡片高度与上方列表边界。
  let prevCleanState: boolean | undefined;
  let prevRepoId = "";
  effect(() => {
    const clean = showCleanSummary();
    const repoId = s.settledRepo();
    const sameRepo = prevRepoId !== "" && prevRepoId === repoId;
    const changed = prevCleanState !== undefined && prevCleanState !== clean;
    prevCleanState = clean;
    prevRepoId = repoId;
    if (!sameRepo || !changed) return;
    if (panelRef) {
      animateNextLayout({ target: panelRef, mode: "spring" });
    }
    // 表单输入框卸载切至干净态时，若焦点原本位于提交面板内，平滑迁移至可操作控件。
    if (clean && untracked(panelFocused)) {
      queueMicrotask(() => {
        if (!untracked(showCleanSummary)) return;
        if (latestCardRef) latestCardRef.focus();
        else cleanModeBtnRef?.focus();
      });
    }
  });

  // 持久卡片内容切换时原位轻柔渐入，连续切换从当前透明度恢复，避免闪暗。
  const contentMotion = createFadeMotion({
    value: () => `${showCleanSummary() ? "clean" : "form"}:${s.settledRepo()}`,
    duration: motionDuration.content,
    startOpacity: motionOpacity.contentStart,
  });

  // 刚确认的新提交在干净工作区摘要卡片中展示短时语义确认高亮，切仓或过期后自动消退。
  const latestCommitHighlightToken = computed(() => {
    if (!showCleanSummary()) return "";
    const change = s.visualChange();
    const cur = latest();
    if (!change || !cur) return "";
    if (change.kind !== "commit" && change.kind !== "amend" && change.kind !== "push") return "";
    const matched = change.targets.some((target) => target.type === "commit" && target.sha === cur.fullSha);
    return matched ? `${change.id}:${cur.fullSha}` : "";
  });
  const latestCardHighlight = createHighlightMotion({
    token: latestCommitHighlightToken,
    active: () => latestCommitHighlightToken() !== "",
  });

  const cleanHeading = computed(() => {
    if (isPushing()) return "本地已提交 · 正在推送…";
    if (pushPendingRetry()) return "本地已提交 · 推送待重试";
    return "工作区干净";
  });
  const cleanSubtitle = computed(() => {
    if (isPushing()) return "工作区无剩余改动";
    if (pushPendingRetry()) return "可在上方横幅重试推送";
    return "暂无未提交改动";
  });

  return (
    <View
      ref={(el) => {
        panelRef = el ?? null;
      }}
      onFocusIn={() => {
        focusToken++;
        panelFocused.set(true);
      }}
      onFocusOut={() => {
        const token = ++focusToken;
        queueMicrotask(() => {
          if (focusToken === token) panelFocused.set(false);
        });
      }}
      style={{ paddingHorizontal: dim.readerInset, paddingTop: compact() ? 3 : 8, paddingBottom: 2 }}
    >
      <View
        testID="commitPanelCard"
        style={{
          ...border(dim.radiusLg),
          borderColor: c().lineStrong,
          padding: compact() ? 6 : 12,
          backgroundColor: c().canvas,
          ...interactionTransition("field", "border-color"),
        }}
        focusWithinStyle={
          showCleanSummary()
            ? undefined
            : {
                borderColor: c().focusRing,
                outlineWidth: 1,
                outlineColor: c().focusRing,
                outlineOffset: 0,
              }
        }
      >
        <View style={{ opacity: contentMotion.opacity }}>
          <If
            when={showCleanSummary()}
            else={
              <View style={{ gap: compact() ? 2 : 7 }}>
                <View
                  style={{
                    ...row,
                    gap: 6,
                    paddingBottom: 2,
                  }}
                >
                  <Icon name="commit" size={16} color={chosenCount() ? c().accent : c().ink3} />
                  <FadeLabel value={selectionSummary()} style={{ flexShrink: 1, minWidth: 0 }}>
                    <Text
                      testID="commitSelectionCount"
                      style={{
                        ...font(typeScale.sm, chosenCount() > 0 ? c().accent : c().ink3), ...tabular,
                        fontWeight: 500,
                        numberOfLines: 1,
                      }}
                    >
                      {selectionSummary()}
                    </Text>
                  </FadeLabel>
                  <View style={fill} />
                  <If when={isAmendMode()}>
                    <Badge label="Amend 模式" tone="accent" size={typeScale.xs} />
                  </If>
                </View>
                <TextArea
                  id="message"
                  style={compact() ? { height: scalePx(28) } : undefined}
                  accessibilityLabel="提交说明"
                  accessibilityDescribedBy={hasBlockReason() ? blockReasonRef() : null}
                  value={s.draft}
                  onChange={s.submission.setMessage}
                  onCompositionChange={(next) => composing.set(next)}
                  readonly={s.commitGate.commitBusy() || !!s.submission.report()?.refresh}
                  placeholder={t("message")}
                />
                <Collapse open={hasBlockReason()}>
                  <View
                    ref={(el) => {
                      const next = hasBlockReason() ? (el ?? null) : null;
                      if (blockReasonRef() !== next) blockReasonRef.set(next);
                    }}
                    role="status"
                    accessibilityLiveRegion="polite"
                    style={{ ...row, gap: 6, paddingTop: 1 }}
                  >
                    <View
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: 2.5,
                        backgroundColor: c().warnInk,
                        flexShrink: 0,
                      }}
                    />
                    <Text
                      testID="commitBlockReason"
                      tooltip={displayBlockReason()}
                      style={{ ...font(typeScale.sm, c().ink2, "ui"), flexShrink: 1,
                        numberOfLines: compact() ? 1 : undefined }}
                    >
                      {displayBlockReason()}
                    </Text>
                  </View>
                </Collapse>
                <View style={{ ...row, justifyContent: "space-between", gap: 8 }}>
                  <View style={{ ...row, ...fill }}>
                    <If when={showShortcut()}>
                      <Kbd label={shortcutLabel(mode() === "push" ? "commitPush" : "commit")} />
                    </If>
                  </View>
                  <View
                    style={{
                      ...row,
                      backgroundColor: s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? c().ctaBg : c().surface,
                      borderRadius: dim.radius,
                      borderCurve: "continuous",
                      borderWidth: 1,
                      borderColor: s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? c().ctaBorder : c().lineStrong,
                      ...interactionTransition("field", "background-color, border-color"),
                    }}
                  >
                    <Btn
                      main={s.commitGate.canSubmit() && !s.commitGate.commitBusy()}
                      id="submit"
                      tip={s.commitGate.submitBlockReason() || "打开提交预览并确认"}
                      icon={isSubmitting() || s.submission.preparing() ? "refresh" : "commit"}
                      busy={isSubmitting() || s.submission.preparing()}
                      color={s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? undefined : c().ink3}
                      style={{
                        borderWidth: 0,
                        borderTopLeftRadius: dim.radius - 1,
                        borderBottomLeftRadius: dim.radius - 1,
                        borderTopRightRadius: 0,
                        borderBottomRightRadius: 0,
                        boxShadow: undefined,
                        height: scaledControlHeight("md"),
                      }}
                      label={s.commitGate.submitLabel()}
                      disabled={s.commitGate.commitBusy() || !s.commitGate.canSubmit()}
                      onPress={() => s.submit()}
                    />
                    <CommitModeMenu
                      s={s}
                      trigger={
                        <Btn
                          main={s.commitGate.canSubmit() && !s.commitGate.commitBusy()}
                          icon="down"
                          tip={s.capabilities.commit ? "更多提交方式" : "暂不支持其他提交方式"}
                          hasPopup
                          expanded={s.popup() === "commit"}
                          color={s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? undefined : c().ink2}
                          disabled={!s.capabilities.commit || s.commitGate.commitBusy() || s.submission.preparing()}
                          style={{
                            height: scaledControlHeight("md"),
                            width: scaledControlHeight("md"),
                            paddingHorizontal: 0,
                            borderWidth: 0,
                            borderTopLeftRadius: 0,
                            borderBottomLeftRadius: 0,
                            borderTopRightRadius: dim.radius - 1,
                            borderBottomRightRadius: dim.radius - 1,
                            boxShadow: undefined,
                            borderLeftWidth: 1,
                            borderColor: s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? c().ctaHi : c().line,
                          }}
                        />
                      }
                    />
                  </View>
                </View>
              </View>
            }
          >
            <View style={{ gap: 8 }}>
              <View style={{ ...row, gap: 8 }}>
                <If when={isPushing()}>
                  <Icon name="refresh" size={12} color={c().accent} busy />
                </If>
                <Text
                  testID="commitCleanHeading"
                  style={{
                    ...font(typeScale.body, pushPendingRetry() ? c().warnInk : c().ink2, "ui"),
                    fontWeight: 500,
                    numberOfLines: 1,
                  }}
                >
                  {cleanHeading()}
                </Text>
                <If when={panelWidth() >= SHORTCUT_MIN_PANEL * textScale() && !isPushing() && !pushPendingRetry()}>
                  <Text style={{ ...font(typeScale.sm, c().ink3, "ui"), numberOfLines: 1, flexShrink: 1 }}>
                    {cleanSubtitle()}
                  </Text>
                </If>
                <View style={fill} />
                <CommitModeMenu
                  s={s}
                  trigger={
                    <Btn
                      controlRef={(el) => {
                        cleanModeBtnRef = el ?? null;
                      }}
                      icon="down"
                      label="更多提交方式"
                      tip="更多提交方式"
                      hasPopup
                      expanded={s.popup() === "commit"}
                      framed
                      size={11.5}
                      density="dense"
                      disabled={!s.capabilities.commit || s.commitGate.commitBusy() || s.submission.preparing()}
                      style={{ backgroundColor: c().surface }}
                    />
                  }
                />
              </View>
              <If when={!!latest()}>
                <View style={{ position: "relative" }}>
                  <FocusableRow
                    id="latestCommitCard"
                    controlRef={(el) => {
                      latestCardRef = el ?? null;
                    }}
                    role="button"
                    focusable
                    accessibilityLabel={"复制最新提交 SHA " + latest()!.fullSha}
                    tooltip={"点击复制完整提交 SHA · " + latest()!.fullSha}
                    onPress={() => {
                      void s.copy(latest()!.fullSha);
                      latestCopy.mark();
                    }}
                    style={{
                      gap: 4,
                      padding: 8,
                      borderRadius: dim.radiusMd,
                      borderCurve: "continuous",
                      backgroundColor: c().surface,
                      ...interactionTransition("hover", "background-color"),
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
                      <View style={{ ...row, gap: 6 }}>
                        <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>最新提交</Text>
                        <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{latest()!.sha}</Text>
                      </View>
                      <If when={latestCopy.copied()}>
                        <View style={{ ...row, gap: 3 }}>
                          <Icon name="check" size={9.5} color={c().addInk} />
                          <Text style={{ ...font(10.5, c().addInk), fontWeight: 500 }}>已复制</Text>
                        </View>
                      </If>
                    </View>
                    <If when={!!latest()!.subject}>
                      <Text style={{ ...font(12.5, c().ink), fontWeight: 500, numberOfLines: 2 }}>
                        {latest()!.subject}
                      </Text>
                    </If>
                    <If when={!!(latest()!.author || latest()!.date)}>
                      <Text style={{ ...font(11.5, c().ink3), numberOfLines: 1, ...tabular }}>
                        {[latest()!.author, latest()!.date].filter(Boolean).join(" · ")}
                      </Text>
                    </If>
                  </FocusableRow>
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
                      opacity: latestCardHighlight.progress,
                      pointerEvents: "none",
                    }}
                  />
                </View>
              </If>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}
