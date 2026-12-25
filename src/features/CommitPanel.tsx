import { interactionTransition } from "../ui/motion";
import { cleanup, computed, keymap, signal, Text, View, type JSX, type ViewRef } from "nsh";
import { palette as c, border, row, fill, font, monoFont, dim, controlSize, scaledControlHeight, tabular, textScale, typeScale } from "../design/theme";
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
  const showCleanSummary = computed(() => cleanNative() && mode() !== "amend");
  const isAmendMode = computed(() => mode() === "amend");
  const hasBlockReason = computed(() => !!s.commitGate.submitBlockReason());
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
  return (
    <View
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
      style={{ padding: 10, borderTopWidth: 1, borderColor: c().line }}
    >
      <If
        when={showCleanSummary()}
        else={
          <View
            style={{
              ...border(dim.radiusLg),
              borderColor: c().lineStrong,
              padding: 10,
              gap: 7,
              backgroundColor: c().canvas,
              boxShadow: c().cardShadow,
              ...interactionTransition("field", "border-color"),
            }}
            focusWithinStyle={{
              borderColor: c().focusRing,
              outlineWidth: 1,
              outlineColor: c().focusRing,
              outlineOffset: 0,
            }}
          >
            <View
              style={{
                ...row,
                justifyContent: "space-between",
                paddingBottom: 2,
              }}
            >
              <Text
                testID="commitSelectionCount"
                style={{
                  ...monoFont(typeScale.xs, chosenCount() > 0 ? c().ink2 : c().ink3, "ui"),
                  fontWeight: 500,
                  numberOfLines: 1,
                }}
              >
                {selectionSummary()}
              </Text>
              <If when={isAmendMode()}>
                <Badge label="Amend 模式" tone="accent" size={typeScale.xs} />
              </If>
            </View>
            <TextArea
              id="message"
              accessibilityLabel="提交说明"
              accessibilityDescribedBy={hasBlockReason() ? blockReasonRef() : null}
              value={s.draft}
              onChange={s.submission.setMessage}
              onCompositionChange={(next) => composing.set(next)}
              readonly={s.commitGate.commitBusy() || !!s.submission.report()?.refresh}
              placeholder={t("message")}
            />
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
                  boxShadow: s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? c().ctaShadow : undefined,
                  ...interactionTransition("field", "background-color, border-color"),
                }}
              >
                <Btn
                  main={s.commitGate.canSubmit() && !s.commitGate.commitBusy()}
                  id="submit"
                  tip={s.commitGate.submitBlockReason() || "打开提交预览并确认"}
                  icon={isSubmitting() || s.submission.preparing() ? "refresh" : "check"}
                  busy={isSubmitting() || s.submission.preparing()}
                  color={s.commitGate.canSubmit() && !s.commitGate.commitBusy() ? undefined : c().ink3}
                  style={{
                    borderWidth: 0,
                    borderTopLeftRadius: dim.radius - 1,
                    borderBottomLeftRadius: dim.radius - 1,
                    borderTopRightRadius: 0,
                    borderBottomRightRadius: 0,
                    boxShadow: undefined,
                    height: scaledControlHeight("sm"),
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
                        height: scaledControlHeight("sm"),
                        width: scaledControlHeight("sm"),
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
            <If when={hasBlockReason()}>
              <View
                ref={(el) => {
                  if (blockReasonRef() !== (el ?? null)) blockReasonRef.set(el ?? null);
                }}
                role="status"
                accessibilityLiveRegion="polite"
                style={{ ...row, gap: 6 }}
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
                  style={{ ...font(typeScale.xs, c().ink3, "ui"), flexShrink: 1 }}
                >
                  {s.commitGate.submitBlockReason()}
                </Text>
              </View>
            </If>
          </View>
        }
      >
        <View
          style={{
            ...border(dim.radiusLg),
            borderColor: c().lineStrong,
            padding: 10,
            gap: 8,
            backgroundColor: c().canvas,
            boxShadow: c().cardShadow,
          }}
        >
          <View style={{ ...row, gap: 8 }}>
            <Text style={{ ...font(typeScale.body, c().ink2, "ui"), fontWeight: 500 }}>工作区干净</Text>
            <If when={panelWidth() >= SHORTCUT_MIN_PANEL * textScale()}>
              <Text style={{ ...font(typeScale.sm, c().ink3, "ui"), numberOfLines: 1, flexShrink: 1 }}>
                暂无未提交改动
              </Text>
            </If>
            <View style={fill} />
            <CommitModeMenu
              s={s}
              trigger={
                <Btn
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
            <FocusableRow
              id="latestCommitCard"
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
          </If>
        </View>
      </If>
    </View>
  );
}
