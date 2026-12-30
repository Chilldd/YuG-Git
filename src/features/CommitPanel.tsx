import {
  FadeLabel,
  animateNextLayout,
  createFadeMotion,
  createHighlightMotion,
  interactionTransition,
  motionDuration,
  motionOpacity,
} from "../ui/motion";
import { cleanup, computed, effect, keymap, signal, Text, untracked, View, windowSize, type JSX, type ViewRef } from "nsh";
import { palette as c, row, fill, dim, scalePx, scaledControlHeight, space, tabular, textScale, textToken } from "../design/theme";
import { shortcutBinding, shortcutLabel } from "../design/shortcuts";
import { Badge, Btn, createCopyFeedback, Flyout, FocusableRow, Icon, Kbd, TextArea } from "../ui/controls";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

const modes = ["commit", "push", "amend"] as const;
const SHORTCUT_MIN_PANEL = 276;
const AMEND_SHORTCUT_MIN_PANEL = 316;
const PUSH_SHORTCUT_MIN_PANEL = 368;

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
  const showShortcut = computed(() => {
    const digits = String(s.chosen().length).length;
    const base =
      mode() === "push"
        ? PUSH_SHORTCUT_MIN_PANEL
        : mode() === "amend"
          ? AMEND_SHORTCUT_MIN_PANEL
          : SHORTCUT_MIN_PANEL;
    return panelWidth() >= (base + Math.max(0, digits - 1) * 7) * textScale();
  });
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
  const canSubmit = computed(() => s.commitGate.canSubmit() && !s.commitGate.commitBusy());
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
  // 提交/预览进行中保持主按钮外观与宽度稳定，只通过旋转图标与禁用态表达加载。
  const submitActive = computed(() => canSubmit() || isSubmitting() || !!s.submission.preparing());
  const submitMinWidth = () => {
    const digits = String(s.chosen().length).length;
    const base = mode() === "push" ? 132 : mode() === "amend" ? 116 : 98;
    return scalePx(base + Math.max(0, digits - 1) * 7);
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
      style={{
        paddingHorizontal: 8,
        paddingTop: compact() ? 4 : 6,
        paddingBottom: compact() ? 6 : 8,
      }}
    >
      <View
        testID="commitPanelCard"
        style={{
          backgroundColor: c().commitCardBg,
          borderWidth: 1,
          borderColor: c().commitCardBorder,
          borderRadius: dim.radiusLg,
          borderCurve: "continuous",
          boxShadow: c().surfaceShadow,
          paddingHorizontal: 11,
          paddingVertical: compact() ? 8 : 11,
          gap: compact() ? space.xs : space.sm,
          ...interactionTransition("field", "background-color, border-color"),
        }}
      >
        <View style={{ opacity: contentMotion.opacity }}>
          <If
            when={showCleanSummary()}
            else={
              <View
                style={{
                  gap: compact() ? space.sm : space.md,
                }}
              >
                {/* 顶部：标题 + 已选文件数 */}
                <View
                  style={{
                    ...row,
                    gap: space.sm,
                    minHeight: 20,
                  }}
                >
                  <Text
                    style={{
                      ...textToken("repoAnchor", c().ink),
                      numberOfLines: 1,
                    }}
                  >
                    提交
                  </Text>
                  <If when={isAmendMode()}>
                    <Badge label="Amend" tone="accent" />
                  </If>
                  <View style={fill} />
                  <FadeLabel value={selectionSummary()} style={{ flexShrink: 1, minWidth: 0 }}>
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1.5,
                        borderRadius: dim.radiusSm,
                        borderCurve: "continuous",
                        backgroundColor: chosenCount() > 0 ? c().reviewCtaBg : c().subToolbarBg,
                        borderWidth: 1,
                        borderColor: chosenCount() > 0 ? c().reviewCtaBorder : c().lineSoft,
                      }}
                    >
                      <Text
                        testID="commitSelectionCount"
                        style={{
                          ...textToken(chosenCount() > 0 ? "captionStrong" : "caption", chosenCount() > 0 ? c().reviewCtaInk : c().ink3),
                          ...tabular,
                          numberOfLines: 1,
                        }}
                      >
                        {selectionSummary()}
                      </Text>
                    </View>
                  </FadeLabel>
                </View>

                {/* 中部：内凹独立输入区，聚焦切纯白并亮起克制焦点环 */}
                <View
                  style={{
                    backgroundColor: c().commitInputBg,
                    borderWidth: 1,
                    borderColor: c().line,
                    borderRadius: dim.radius,
                    borderCurve: "continuous",
                    paddingHorizontal: 9,
                    paddingVertical: compact() ? 4 : 7,
                    ...interactionTransition("field", "border-color, background-color"),
                  }}
                  focusWithinStyle={{
                    backgroundColor: c().canvas,
                    borderColor: c().focusRing,
                    outlineWidth: 1,
                    outlineColor: c().focusRing,
                    outlineOffset: 0,
                  }}
                >
                  <TextArea
                    id="message"
                    style={compact() ? { height: scalePx(26), padding: 0 } : { height: scalePx(50), padding: 0 }}
                    accessibilityLabel="提交说明"
                    value={s.draft}
                    onChange={s.submission.setMessage}
                    onCompositionChange={(next) => composing.set(next)}
                    readonly={s.commitGate.commitBusy() || !!s.submission.report()?.refresh}
                    placeholder={t("message")}
                  />
                </View>

                {/* 底部：左侧快捷键提示，右侧统一主操作与提交方式拆分按钮 */}
                <View style={{ ...row, justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
                  <View style={{ ...row, ...fill, minHeight: dim.minTarget, overflow: "hidden" }}>
                    <If when={showShortcut()}>
                      <Kbd label={shortcutLabel(mode() === "push" ? "commitPush" : "commit")} />
                    </If>
                  </View>
                  <View
                    style={{
                      ...row,
                      backgroundColor: submitActive() ? c().ctaSoftBg : c().disabledBg,
                      borderRadius: dim.radius,
                      borderCurve: "continuous",
                      borderWidth: 1,
                      borderColor: submitActive() ? c().ctaSoftBorder : c().disabledBorder,
                      ...interactionTransition("field", "background-color, border-color"),
                    }}
                  >
                    <Btn
                      softMain={submitActive()}
                      id="submit"
                      tip={s.commitGate.submitBlockReason() || undefined}
                      icon={isSubmitting() || s.submission.preparing() ? "refresh" : "commit"}
                      busy={isSubmitting() || s.submission.preparing()}
                      color={submitActive() ? undefined : c().inkDisabled}
                      style={{
                        backgroundColor: "transparent",
                        borderWidth: 0,
                        minWidth: submitMinWidth(),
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
                          softMain={submitActive()}
                          icon="down"
                          tip={s.capabilities.commit ? "更多提交方式" : "暂不支持其他提交方式"}
                          hasPopup
                          expanded={s.popup() === "commit"}
                          color={submitActive() ? undefined : c().ink3}
                          disabled={!s.capabilities.commit || s.commitGate.commitBusy() || s.submission.preparing()}
                          style={{
                            backgroundColor: "transparent",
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
                            borderColor: submitActive() ? c().ctaHi : c().disabledBorder,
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
                    ...textToken("fileTitle", pushPendingRetry() ? c().warnInk : c().ink2),
                    numberOfLines: 1,
                  }}
                >
                  {cleanHeading()}
                </Text>
                <If when={panelWidth() >= SHORTCUT_MIN_PANEL * textScale() && !isPushing() && !pushPendingRetry()}>
                  <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1, flexShrink: 1 }}>
                    {cleanSubtitle()}
                  </Text>
                </If>
                <View style={fill} />
                <CommitModeMenu
                  s={s}
                  trigger={
                    <Btn
                      id="更多提交方式"
                      controlRef={(el) => {
                        cleanModeBtnRef = el ?? null;
                      }}
                      icon="down"
                      label="更多提交方式"
                      hasPopup
                      expanded={s.popup() === "commit"}
                      size={12}
                      density="dense"
                      disabled={!s.capabilities.commit || s.commitGate.commitBusy() || s.submission.preparing()}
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
                      borderRadius: dim.radius,
                      borderCurve: "continuous",
                      backgroundColor: c().surface,
                      ...interactionTransition("hover", "background-color"),
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
                      <View style={{ ...row, gap: 6 }}>
                        <Text style={textToken("captionStrong", c().ink3)}>最新提交</Text>
                        <Text style={{ ...textToken("mono", c().ink3), numberOfLines: 1 }}>{latest()!.sha}</Text>
                      </View>
                      <If when={latestCopy.copied()}>
                        <View style={{ ...row, gap: 3 }}>
                          <Icon name="check" size={10} color={c().addInk} />
                          <Text style={textToken("captionStrong", c().addInk)}>已复制</Text>
                        </View>
                      </If>
                    </View>
                    <If when={!!latest()!.subject}>
                      <Text style={{ ...textToken("fileTitle", c().ink), numberOfLines: 2 }}>
                        {latest()!.subject}
                      </Text>
                    </If>
                    <If when={!!(latest()!.author || latest()!.date)}>
                      <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1, ...tabular }}>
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
                      borderRadius: dim.radius,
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
