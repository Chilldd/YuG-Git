import { reduceMotion, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import type { State } from "../app/state";
import { palette as c, border, row, font, monoFont } from "../design/theme";
import { Btn } from "../ui/controls";

export function PreviewDialog(props: { s: State }) {
  const { preview, cancel } = props.s.submission;
  return (
    <Dialog open={!!preview()} onOpenChange={(e) => { if (!e.open) cancel(); }}
      animation={reduceMotion() ? "none" : "fade"}
      style={{ ...border(14), borderColor: c().lineStrong, backgroundColor: c().overlayBg,
        boxShadow: c().dialogShadow, padding: 22, gap: 14, width: 520 }}>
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
        <Btn label="确认提交" main disabled />
      </View>
    </Dialog>
  );
}
