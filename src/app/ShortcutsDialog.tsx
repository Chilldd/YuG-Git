import { Scroll, Text, View, windowSize } from "nsh";
import { dim, font, palette as c, row, textScale } from "../design/theme";
import { Btn, Kbd, ModalDialog, SectionHeading } from "../ui/controls";
import { shortcutGroups } from "../design/shortcuts";
import type { State } from "./state";

type ShortcutGroup = ReturnType<typeof shortcutGroups>[number];

export function ShortcutsDialog(props: { s: State }) {
  const s = props.s;
  const groups = shortcutGroups();
  const maxBodyHeight = () => Math.max(160, Math.min(480, windowSize().height - dim.overlayMargin * 2 - 160));
  const columns = () => {
    if (windowSize().width - dim.overlayMargin * 2 < 640 || textScale() > 1.05) return [groups];
    const columnHeight = (column: ShortcutGroup[]) =>
      column.reduce((sum, group) => sum + group.items.length + 0.65, 0) + Math.max(0, column.length - 1) * 0.76;
    let best: { left: ShortcutGroup[]; right: ShortcutGroup[]; diff: number } | null = null;
    for (let mask = 1; mask < (1 << groups.length) - 1; mask++) {
      const left: ShortcutGroup[] = [];
      const right: ShortcutGroup[] = [];
      groups.forEach((group, index) => (((mask >> index) & 1) ? left : right).push(group));
      const diff = Math.abs(columnHeight(left) - columnHeight(right));
      if (!best || diff < best.diff) best = { left, right, diff };
    }
    return best ? [best.left, best.right] : [groups];
  };
  return (
    <ModalDialog
      testID="shortcutsDialog"
      role="dialog"
      title="快捷键参考"
      description="常用工作区导航与 Git 操作快捷键"
      hideHeading
      open={s.shortcutsOpen()}
      onOpenChange={(e) => {
        if (!e.open) s.shortcutsOpen.set(false);
      }}
      surfaceStyle={{ width: 640, gap: 16 }}
    >
      <SectionHeading level={2} style={{ ...font(20, c().ink), fontWeight: 600, lineHeight: 26 }}>
        快捷键参考
      </SectionHeading>
      <Scroll style={{ maxHeight: maxBodyHeight() }} smoothWheel>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 40 }}>
          {columns().map((column) => (
            <View style={{ flex: 1, minWidth: 0, gap: 26 }}>
              {column.map((group) => (
                <View style={{ gap: 8 }}>
                  <View style={{ ...row, gap: 8 }}>
                    <SectionHeading
                      level={3}
                      style={{ ...font(11, c().ink3), fontWeight: 600, letterSpacing: 0.4 }}
                    >
                      {group.group}
                    </SectionHeading>
                    <View style={{ flex: 1, height: 1, backgroundColor: c().line }} />
                  </View>
                  <View>
                    {group.items.map((item) => (
                      <View style={{ ...row, minHeight: 34, paddingVertical: 4, gap: 12 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ ...font(12.5, c().ink), lineHeight: 17 }}>{item.title}</Text>
                        </View>
                        <Kbd label={item.label} variant="keycap" />
                      </View>
                    ))}
                  </View>
                </View>
              ))}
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
