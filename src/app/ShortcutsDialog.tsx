import { Scroll, Text, View, windowSize } from "nsh";
import { dim, fill, font, palette as c, row } from "../design/theme";
import { Btn, Kbd, ModalDialog, SectionHeading } from "../ui/controls";
import { shortcutGroups } from "../design/shortcuts";
import type { State } from "./state";

export function ShortcutsDialog(props: { s: State }) {
  const s = props.s;
  const groups = shortcutGroups();
  const maxBodyHeight = () => Math.max(160, Math.min(440, windowSize().height - dim.overlayMargin * 2 - 120));
  return (
    <ModalDialog
      testID="shortcutsDialog"
      role="dialog"
      title="快捷键参考"
      description="常用工作区导航与 Git 操作快捷键"
      open={s.shortcutsOpen()}
      onOpenChange={(e) => {
        if (!e.open) s.shortcutsOpen.set(false);
      }}
      surfaceStyle={{ width: 620, gap: 14 }}
    >
      <Scroll style={{ maxHeight: maxBodyHeight() }} smoothWheel>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
          {groups.map((group) => (
            <View style={{ flex: 1, minWidth: 250, gap: 8 }}>
              <SectionHeading
                level={3}
                style={{
                  ...font(11.5, c().ink3),
                  fontWeight: 600,
                  paddingBottom: 4,
                  borderBottomWidth: 1,
                  borderColor: c().line,
                }}
              >
                {group.group}
              </SectionHeading>
              <View style={{ gap: 6 }}>
                {group.items.map((item) => (
                  <View style={{ ...row, justifyContent: "space-between", gap: 12 }}>
                    <Text style={{ ...font(12.5, c().ink), flexShrink: 1 }}>{item.title}</Text>
                    <Kbd label={item.label} />
                  </View>
                ))}
              </View>
            </View>
          ))}
        </View>
      </Scroll>
      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Btn
          id="closeShortcutsDialog"
          label="关闭"
          framed
          density="md"
          style={{ backgroundColor: c().surface }}
          onPress={() => s.shortcutsOpen.set(false)}
        />
      </View>
    </ModalDialog>
  );
}
