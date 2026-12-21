import { Text, View } from "nsh";
import { Btn, ModalDialog, SectionHeading } from "../ui/controls";
import { font, palette as c, row } from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "./state";

export function ConfirmDialog(props: { s: State }) {
  const s = props.s;
  return (
    <ModalDialog
      testID="confirmDialog"
      role="alertdialog"
      title={s.confirm()?.title ?? "确认操作"}
      description={(() => {
        const dialog = s.confirm();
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
          {s.confirm()?.message ?? ""}
        </SectionHeading>
        {s.confirm()?.detail ? (
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 19 }}>{s.confirm()!.detail}</Text>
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
        {(() => {
          const dialog = s.confirm();
          const destructive =
            (dialog?.kind === "deleteBranch" && dialog.force) || dialog?.kind === "abortMerge";
          const label = dialog?.confirmLabel ?? t("confirm");
          return (
            <Btn
              id="confirmAction"
              main={!destructive}
              framed={destructive}
              color={destructive ? c().delInk : undefined}
              label={label}
              density="lg"
              style={{
                paddingHorizontal: 16,
                ...(destructive
                  ? { backgroundColor: c().delBg, borderColor: c().delBar }
                  : {}),
              }}
              onPress={() => s.confirmDialogAction()}
            />
          );
        })()}
      </View>
    </ModalDialog>
  );
}
