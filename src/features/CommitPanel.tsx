import { feedback } from "../ui/motion";
import { cleanup, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { palette as c, border, row, fill, font, monoFont, dim } from "../design/theme";
import { Badge, Btn, Flyout, Kbd } from "../ui/controls";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

const modes = ["commit", "push", "amend"] as const;

export function CommitPanel(props: { s: State }) {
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
          if (!composing() && demo) s.submit("push");
        },
      },
      { when: "always" },
    ),
  );
  const totalCount = () => (demo ? s.files().length : s.overviewFiles().length);
  const committableCount = () =>
    demo ? s.files().length : s.overviewFiles().filter((f) => f.eligibility.allowed).length;
  const chosenCount = () => s.chosen().length;
  const selectionSummary = () => {
    const chosen = chosenCount();
    const committable = committableCount();
    const total = totalCount();
    return committable < total ? `已选 ${chosen}/${committable} · 共 ${total}` : `已选 ${chosen}/${total}`;
  };
  const canSubmit = () => demo ? !!s.chosen().length || mode() === "amend" :
    !!s.chosen().length && !!s.draft().trim() && !s.submission.blocked() && !s.submission.preparing() && !s.refreshing();
  return (
    <View style={{ padding: 10, borderTopWidth: 1, borderColor: c().line }}>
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
          readonly={!!s.busy() || !!s.submission.report()?.refresh}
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
            <Kbd label={mode() === "push" ? "Ctrl + Shift + Enter" : "Ctrl + Enter"} />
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
              ...feedback("button"),
            }}
          >
            <Btn
              main
              id="submit"
              tip={demo ? undefined : "先预览选中的文件"}
              style={{
                borderWidth: 0,
                borderRadius: 0,
                boxShadow: undefined,
                height: 27,
                paddingHorizontal: 11,
                opacity: 1,
              }}
              label={
                (demo ? { commit: "提交", push: "提交并推送", amend: "追加提交" }[mode()] : s.submission.preparing() ? "正在预览" : "预览提交") +
                " (" +
                s.chosen().length +
                ")"
              }
              disabled={!!s.busy() || !canSubmit()}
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
                  tip={demo ? "更多提交方式" : "暂不支持其他提交方式"}
                  disabled={!demo}
                  style={{
                    height: 27,
                    width: 26,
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
                  disabled={!demo}
                  style={{ justifyContent: "flex-start", height: 32, paddingHorizontal: 10 }}
                  onPress={() => {
                    s.setCommitMode(m);
                    s.popup.set("");
                  }}
                />
              ))}
            </Flyout>
          </View>
        </View>
      </View>
    </View>
  );
}
