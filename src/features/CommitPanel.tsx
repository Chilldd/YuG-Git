import { feedback } from "../ui/motion";
import { cleanup, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { palette as c, border, row, fill, font, monoFont, dim, controlSize, tabular } from "../design/theme";
import { Badge, Btn, Flyout, Kbd } from "../ui/controls";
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

export function CommitPanel(props: { s: State; latestCommit?: LatestCommitSummary }) {
  const s = props.s;
  const mode = () => s.commitMode(),
    composing = signal(false);
  const demo = s.capabilities.demoControls;
  cleanup(
    keymap.bind(
      {
        "ctrl+enter": () => {
          if (!composing()) s.submit();
        },
        "ctrl+shift+enter": () => {
          if (!composing() && (demo || (s.capabilities.commit && s.capabilities.remoteSync))) {
            s.submit("push");
          }
        },
      },
      { when: "always" },
    ),
  );
  const totalCount = () => (demo ? s.files().length : s.overviewFiles().length);
  const panelWidth = () => s.measured() ?? s.left();
  const showShortcut = () =>
    panelWidth() >= (mode() === "push" ? PUSH_SHORTCUT_MIN_PANEL : SHORTCUT_MIN_PANEL);
  const committableCount = () =>
    demo ? s.files().length : s.overviewFiles().filter((f) => f.eligibility.allowed).length;
  const chosenCount = () => s.chosen().length;
  const selectionSummary = () => {
    const chosen = chosenCount();
    const committable = committableCount();
    const total = totalCount();
    return committable < total ? `已选 ${chosen}/${committable} · 共 ${total}` : `已选 ${chosen}/${total}`;
  };
  const canAmend = () =>
    demo || (s.overview()?.head.kind === "branch" && !s.overview()?.operation);
  const commitBusy = () => !!s.activeOperation()?.blocksCommit || s.submission.executing();
  const cleanNative = () =>
    !demo && !!s.overview()?.isClean && s.overviewFiles().length === 0;
  const showCleanSummary = () => cleanNative() && mode() !== "amend";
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
    if (demo) {
      const commit = s.data()?.commits[0];
      if (commit) {
        return {
          sha: commit.sha,
          fullSha: commit.fullSha,
          subject: commit.subject,
          author: commit.author,
          date: commit.date,
        };
      }
      return undefined;
    }
    const current = s.logState.current();
    if (current) {
      return {
        sha: current.sha,
        fullSha: current.fullSha,
        subject: current.subject,
        author: current.author,
        date: current.date,
      };
    }
    const head = s.overview()?.head;
    if (head?.commit) {
      return {
        sha: head.commit.slice(0, 7),
        fullSha: head.commit,
        subject: "",
      };
    }
    return undefined;
  };
  const isSubmitting = () => {
    const kind = s.activeOperation()?.kind;
    return kind === "commit" || kind === "amend" || kind === "push" || s.submission.executing();
  };
  const canSubmit = () => {
    if (commitBusy()) return false;
    if (demo) return !!s.chosen().length || mode() === "amend";
    if (!s.capabilities.commit || !s.draft().trim() || s.submission.blocked() || s.submission.preparing() || s.refreshing()) {
      return false;
    }
    if (mode() === "amend") return canAmend();
    if (mode() === "push" && !s.capabilities.remoteSync) return false;
    return !!s.chosen().length;
  };
  const submitBlockReason = () => {
    if (canSubmit()) return "";
    const active = s.activeOperation();
    if (s.submission.executing()) return "正在提交，请稍候…";
    if (active?.blocksCommit) {
      return active.label.replace(/…$/, "") + "，暂不可提交";
    }
    if (demo) {
      if (s.busy()) return "当前有操作进行中，暂不可提交";
      if (!s.chosen().length && mode() !== "amend") return "请先勾选要提交的文件";
      return "当前无法提交";
    }
    const report = s.submission.report();
    if (s.submission.blocked()) {
      if (report?.review) return "请先核对上方提交结果后再继续";
      if (report?.refresh) return "请先重新读取工作区状态后再继续";
      return "请先处理上方提交提示后再继续";
    }
    if (!s.capabilities.commit) return "当前仓库暂不支持提交";
    if (s.submission.preparing()) return "正在生成提交预览…";
    if (s.refreshing()) return "正在刷新工作区，请稍候…";
    if (mode() === "amend") {
      if (s.overview()?.head.kind !== "branch") return "当前 HEAD 状态不支持追加提交";
      if (s.overview()?.operation) return "当前仓库有进行中的操作，暂不支持追加提交";
    }
    if (mode() === "push" && !s.capabilities.remoteSync) return "当前仓库暂不支持推送";
    if (chosenCount() === 0 && mode() !== "amend") {
      const draftMissing = !s.draft().trim();
      if (committableCount() === 0) return "没有可提交的文件";
      return draftMissing ? "请先勾选要提交的文件并填写提交说明" : "请先勾选要提交的文件";
    }
    if (!s.draft().trim()) return "请填写提交说明";
    return "";
  };
  const submitLabel = () => {
    const active = s.activeOperation();
    if (active?.kind === "commit" || s.submission.executing()) return "正在提交…";
    if (active?.kind === "amend") return "正在追加提交…";
    if (active?.kind === "push") return "正在推送…";
    if (demo) {
      return { commit: "提交", push: "提交并推送", amend: "追加提交" }[mode()] + " (" + s.chosen().length + ")";
    }
    if (s.submission.preparing()) return "正在预览 (" + s.chosen().length + ")";
    const base = { commit: "预览提交", push: "预览提交并推送", amend: "预览追加提交" }[mode()];
    return base + " (" + s.chosen().length + ")";
  };
  return (
    <View style={{ padding: 10, borderTopWidth: 1, borderColor: c().line }}>
      {showCleanSummary() ? (
        <View
          style={{
            ...border(dim.radiusLg),
            borderColor: c().line,
            padding: 10,
            gap: 8,
            backgroundColor: c().canvas,
            boxShadow: c().cardShadow,
          }}
        >
          <View style={{ ...row, gap: 8 }}>
            <Text style={{ ...font(12.5, c().ink2), fontWeight: 500 }}>工作区干净</Text>
            {panelWidth() >= SHORTCUT_MIN_PANEL ? (
              <Text style={{ ...font(11.5, c().ink3), numberOfLines: 1, flexShrink: 1 }}>
                暂无未提交改动
              </Text>
            ) : null}
            <View style={fill} />
            <Flyout
              id="commit"
              open={s.popup}
              width={232}
              above
              end
              trigger={
                <Btn
                  icon="down"
                  label="更多提交方式"
                  tip="更多提交方式"
                  framed
                  size={11.5}
                  density="dense"
                  disabled={!(demo || s.capabilities.commit) || commitBusy() || s.submission.preparing()}
                  style={{ backgroundColor: c().surface }}
                />
              }
            >
              {modes.map((m) => (
                <Btn
                  label={t(m)}
                  selected={mode() === m}
                  disabled={
                    !(demo || s.capabilities.commit) ||
                    (!demo && m === "push" && !s.capabilities.remoteSync) ||
                    (!demo && m === "amend" && !canAmend())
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
          </View>
          {latest() ? (
            <View
              role="button"
              focusable
              accessibilityLabel={"复制最新提交 SHA " + latest()!.fullSha}
              tooltip={"点击复制完整提交 SHA · " + latest()!.fullSha}
              onPress={() => void s.copy(latest()!.fullSha)}
              style={{
                gap: 4,
                padding: 8,
                borderRadius: dim.radiusMd,
                borderCurve: "continuous",
                backgroundColor: c().surface,
                cursor: "pointer",
                ...feedback("row", "background-color"),
              }}
              hoverStyle={{ backgroundColor: c().hover }}
              focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
            >
              <View style={{ ...row, gap: 6 }}>
                <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>最新提交</Text>
                <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{latest()!.sha}</Text>
              </View>
              {latest()!.subject ? (
                <Text style={{ ...font(12.5, c().ink), fontWeight: 500, numberOfLines: 2 }}>
                  {latest()!.subject}
                </Text>
              ) : null}
              {latest()!.author || latest()!.date ? (
                <Text style={{ ...font(11.5, c().ink3), numberOfLines: 1, ...tabular }}>
                  {[latest()!.author, latest()!.date].filter(Boolean).join(" · ")}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (
      <View
        style={{
          ...border(dim.radiusLg),
          borderColor: c().line,
          padding: 10,
          gap: 7,
          backgroundColor: c().canvas,
          boxShadow: c().cardShadow,
          ...feedback("field", "border-color"),
        }}
        focusWithinStyle={{
          borderColor: c().accent,
        }}
      >
        <View
          style={{
            ...row,
            justifyContent: "space-between",
            paddingBottom: 5,
            borderBottomWidth: 1,
            borderColor: c().lineSoft,
          }}
        >
          <Text
            testID="commitSelectionCount"
            style={{
              ...monoFont(11, chosenCount() > 0 ? c().ink2 : c().ink3),
              fontWeight: 500,
              numberOfLines: 1,
            }}
          >
            {selectionSummary()}
          </Text>
          {mode() === "amend" ? <Badge label="Amend 模式" tone="accent" size={10.5} /> : null}
        </View>
        <Input
          testID="message"
          value={s.draft()}
          onChange={(e) => s.submission.setMessage(e.value)}
          onCompositionChange={(e) => composing.set(e.composing)}
          multiline
          readonly={commitBusy() || !!s.submission.report()?.refresh}
          placeholder={t("message")}
          style={{
            ...font(13, c().ink),
            lineHeight: 20,
            placeholderColor: c().ink3,
            caretColor: c().accent,
            padding: 2,
            backgroundColor: "transparent",
            height: 60,
            textAlignVertical: "top",
            borderWidth: 0,
            outlineWidth: 0,
          }}
          focusVisibleStyle={{ outlineWidth: 0 }}
        />
        <View style={{ ...row, justifyContent: "space-between", gap: 8 }}>
          <View style={{ ...row, ...fill }}>
            {showShortcut() ? (
              <Kbd label={mode() === "push" ? "Ctrl + Shift + Enter" : "Ctrl + Enter"} />
            ) : null}
          </View>
          <View
            style={{
              ...row,
              backgroundColor: c().ctaBg,
              borderRadius: dim.radius,
              borderCurve: "continuous",
              borderWidth: 1,
              borderColor: c().ctaBorder,
              boxShadow: c().ctaShadow,
              overflow: "hidden",
              opacity: canSubmit() ? 1 : 0.48,
              ...feedback("button", "opacity, background-color, border-color"),
            }}
          >
            <Btn
              main
              id="submit"
              tip={demo ? undefined : submitBlockReason() || "先预览选中的文件"}
              icon={isSubmitting() || s.submission.preparing() ? "refresh" : undefined}
              busy={isSubmitting() || s.submission.preparing()}
              style={{
                borderWidth: 0,
                borderRadius: 0,
                boxShadow: undefined,
                height: controlSize.sm.height,
                opacity: 1,
              }}
              label={submitLabel()}
              disabled={commitBusy() || !canSubmit()}
              onPress={() => s.submit()}
            />
            <Flyout
              id="commit"
              open={s.popup}
              width={232}
              above
              end
              trigger={
                <Btn
                  main
                  icon="down"
                  tip={demo || s.capabilities.commit ? "更多提交方式" : "暂不支持其他提交方式"}
                  disabled={!(demo || s.capabilities.commit) || commitBusy() || s.submission.preparing()}
                  style={{
                    height: controlSize.sm.height,
                    width: controlSize.sm.height,
                    paddingHorizontal: 0,
                    borderWidth: 0,
                    borderRadius: 0,
                    boxShadow: undefined,
                    borderLeftWidth: 1,
                    borderColor: c().ctaHi,
                    opacity: 1,
                  }}
                />
              }
            >
              {modes.map((m) => (
                <Btn
                  label={t(m)}
                  selected={mode() === m}
                  disabled={
                    !(demo || s.capabilities.commit) ||
                    (!demo && m === "push" && !s.capabilities.remoteSync) ||
                    (!demo && m === "amend" && !canAmend())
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
          </View>
        </View>
        {submitBlockReason() ? (
          <View style={{ ...row, gap: 6 }}>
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
              style={{ ...font(11.5, c().ink2), lineHeight: 16, flexShrink: 1 }}
            >
              {submitBlockReason()}
            </Text>
          </View>
        ) : null}
      </View>
      )}
    </View>
  );
}
