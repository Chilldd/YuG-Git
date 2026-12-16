import { cleanup, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { palette as c, border, row, fill, font } from "../design/theme";
import { Btn, Flyout } from "../ui/controls";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

const modes = ["commit", "push", "amend"] as const;
export function CommitPanel(props: { s: State }) {
  const s = props.s;
  const mode = () => s.pref().mode,
    composing = signal(false);
  cleanup(
    keymap.bind(
      {
        "ctrl+enter": () => {
          if (!composing()) s.submit();
        },
        "ctrl+shift+enter": () => {
          if (!composing()) s.submit("push");
        },
      },
      { when: "always" },
    ),
  );
  return (
    <View style={{ padding: 8, borderTopWidth: 1, borderColor: c().line }}>
      <View
        style={{ ...border(), padding: 8, gap: 8, backgroundColor: c().canvas }}
        focusWithinStyle={{ borderColor: c().accent }}
      >
        <Input
          testID="message"
          value={s.draft()}
          onChange={(e) => s.draft.set(e.value)}
          onCompositionChange={(e) => composing.set(e.composing)}
          multiline
          readonly={!!s.busy()}
          placeholder={t("message")}
          style={{
            ...font(),
            padding: 3,
            backgroundColor: "transparent",
            height: 58,
            textAlignVertical: "top",
            borderWidth: 0,
          }}
        />
        <View style={row}>
          <Text style={{ ...font(11, c().ink3), ...fill, numberOfLines: 1 }}>
            {mode() === "push" ? "Ctrl + Shift + Enter" : mode() === "amend" ? "Amend 模式" : "Ctrl + Enter"}
          </Text>
          <View
            style={{
              ...row,
              backgroundColor: c().ctaBg,
              borderRadius: 6,
              opacity: s.chosen().length || mode() === "amend" ? 1 : 0.5,
            }}
          >
            <Btn
              main
              id="submit"
              style={{ borderWidth: 0, height: 28 }}
              label={
                { commit: "提交", push: "提交并推送", amend: "追加提交" }[mode()] +
                " (" +
                s.chosen().length +
                ")"
              }
              disabled={!!s.busy() || (!s.chosen().length && mode() !== "amend")}
              onPress={() => s.submit()}
            />
            <Flyout
              id="commit"
              open={s.popup}
              width={224}
              above
              end
              trigger={
                <Btn
                  main
                  icon="down"
                  tip="更多提交方式"
                  style={{ height: 28, borderWidth: 0, borderLeftWidth: 1, borderColor: c().ctaHi }}
                />
              }
            >
              {modes.map((m) => (
                <Btn
                  label={t(m)}
                  selected={mode() === m}
                  style={{ justifyContent: "flex-start" }}
                  onPress={() => {
                    s.save({ mode: m });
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
