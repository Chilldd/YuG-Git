import { dialogAnimation } from "../ui/motion";
import { Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import type { State } from "../app/state";
import { palette as c, border, row, font, monoFont } from "../design/theme";
import { Banner, Btn } from "../ui/controls";

export function PreviewDialog(props: { s: State }) {
  const { preview, cancel } = props.s.submission;
  return (
    <Dialog testID="commitPreview" role="alertdialog" accessibilityLabel="确认提交"
      backdropStyle={{ backgroundColor: "transparent" }} open={!!preview()} onOpenChange={(e) => { if (!e.open) cancel(); }}
      animation={dialogAnimation()}
      style={{ ...border(14), borderColor: c().lineStrong, backgroundColor: c().overlayBg,
        boxShadow: c().dialogShadow, padding: 22, gap: 14, width: 520, margin: "auto" }}>
      <Text style={{ ...font(16, c().ink), fontWeight: 600 }}>提交到 {preview()?.branch}</Text>
      <Scroll style={{ maxHeight: 286 }}>
        <View style={{ gap: 10 }}>
          <Text style={monoFont(12, c().ink2)}>{preview()?.root}</Text>
          <Text style={font(12, c().ink3)}>{preview()?.head ?? "首次提交"}</Text>
          <Text style={font(14, c().ink)}>{preview()?.message}</Text>
          <Text style={font(12, c().ink2)}>已选 {preview()?.files.length} 个文件</Text>
          {preview()?.files.map((f) => (
            <Text style={monoFont(12, c().ink)}>
              {f.action}　{f.originalPath ? f.originalPath + " → " : ""}{f.path}
            </Text>
          ))}
        </View>
      </Scroll>
      <View style={{ ...row, justifyContent: "flex-end", gap: 10 }}>
        <Btn label="取消" framed onPress={cancel} />
        <Btn id="confirmCommit" label="确认提交" main onPress={() => void props.s.confirmCommit()} />
      </View>
    </Dialog>
  );
}

export function CommitReport(props: { s: State }) {
  const s = props.s;
  const result = s.submission.report;
  return (
    <Banner style={{ ...row, gap: 12 }}>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ ...font(13, c().ink), fontWeight: 600 }}>{result()?.title}{result()?.refresh ? " · 刷新失败" : ""}</Text>
        <Scroll style={{ maxHeight: 76 }}>
          <Text style={monoFont(12, c().ink2)}>{[result()?.details, result()?.refreshDetails].filter(Boolean).join("\n")}</Text>
        </Scroll>
      </View>
      <Btn label="查看历史" framed onPress={() => s.setHistory(true)} />
      {result()?.refresh ? (
        <Btn label="重新读取" framed disabled={s.refreshing()} onPress={() => void s.refresh()} />
      ) : (
        <Btn label={result()?.review ? "已人工核对" : "关闭提示"} framed onPress={s.submission.dismiss} />
      )}
    </Banner>
  );
}
