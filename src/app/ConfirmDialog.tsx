import { computed, Text, View } from "nsh";
import { Btn, ModalDialog, SectionHeading } from "../ui/controls";
import { font, palette as c, row } from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "./state";

export function ConfirmDialog(props: { s: State }) {
  const s = props.s;
  // 保留最近一次打开的对话框快照，确保 180ms 退场淡出期间内容、高度与按钮配色不塌陷闪变。
  type ConfirmValue = NonNullable<ReturnType<State["confirm"]>>;
  const display = computed((prev?: ConfirmValue | null): ConfirmValue | null => s.confirm() ?? prev ?? null);
  const destructive = () => {
    const dialog = display();
    return (dialog?.kind === "deleteBranch" && dialog.force) || dialog?.kind === "abortMerge";
  };
  return (
    <ModalDialog
      testID="confirmDialog"
      role="alertdialog"
      title={display()?.title ?? "确认操作"}
      description={(() => {
        const dialog = display();
        if (!dialog) return undefined;
        return dialog.detail ? `${dialog.message} ${dialog.detail}` : dialog.message;
      })()}
      hideHeading
      open={!!s.confirm()}
      onOpenChange={(e) => {
        if (!e.open) s.confirm.set(undefined);
      }}
      surfaceStyle={{
        gap: 20,
        width: 388,
      }}
    >
      <View style={{ gap: 8 }}>
        <SectionHeading level={2} style={{ ...font(14, c().ink), lineHeight: 22, fontWeight: 500 }}>
          {display()?.message ?? ""}
        </SectionHeading>
        {display()?.detail ? (
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 19 }}>{display()!.detail}</Text>
        ) : null}
      </View>
      <View style={{ ...row, justifyContent: "flex-end", gap: 8 }}>
        <Btn
          label={t("cancel")}
          framed
          density="lg"
          style={{ paddingHorizontal: 14 }}
          onPress={() => s.confirm.set(undefined)}
        />
        <Btn
          id="confirmAction"
          main={!destructive()}
          danger={destructive()}
          label={display()?.confirmLabel ?? t("confirm")}
          density="lg"
          style={{ paddingHorizontal: 16 }}
          onPress={() => s.confirmDialogAction()}
        />
      </View>
    </ModalDialog>
  );
}
