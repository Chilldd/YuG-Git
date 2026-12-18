import { DialogSurface, dialogAnimation } from "../ui/motion";
import { Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import type { State } from "../app/state";
import { palette as c, border, row, font, monoFont } from "../design/theme";
import { Banner, Btn } from "../ui/controls";

export function PreviewDialog(props: { s: State }) {
  const { preview, cancel } = props.s.submission;
  const dialogTitle = () => {
    const p = preview();
    if (!p) return "";
    if (p.amend) return `追加到上次提交 (Amend) · ${p.branch}`;
    if (p.mode === "push") return `提交并推送到 ${p.branch}`;
    return `提交到 ${p.branch}`;
  };
  const confirmLabel = () => {
    const p = preview();
    if (!p) return "确认提交";
    if (p.amend) return "确认追加提交";
    if (p.mode === "push") return "确认提交并推送";
    return "确认提交";
  };
  const headLabel = () => {
    const p = preview();
    if (!p) return "";
    if (p.amend) return p.head ? `原提交 ${p.head.slice(0, 7)}（${p.head}）` : "原提交";
    return p.head ?? "首次提交";
  };
  return (
    <Dialog testID="commitPreview" role="alertdialog" accessibilityLabel={confirmLabel()}
      backdropStyle={{ backgroundColor: c().scrim }} open={!!preview()} onOpenChange={(e) => { if (!e.open) cancel(); }}
      animation={dialogAnimation()}
      style={{ margin: "auto", backgroundColor: "transparent" }}>
      <DialogSurface
        open={!!preview()}
        style={{ ...border(14), borderColor: c().lineStrong, backgroundColor: c().overlayBg,
          boxShadow: c().dialogShadow, padding: 22, gap: 14, width: 520 }}>
      <Text style={{ ...font(16, c().ink), fontWeight: 600 }}>{dialogTitle()}</Text>
      {preview()?.rewritePublishedWarning ? (
        <View
          style={{
            ...border(8),
            borderColor: c().line,
            backgroundColor: c().warnBg,
            paddingHorizontal: 12,
            paddingVertical: 8,
          }}
        >
          <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500, lineHeight: 18 }}>
            上次提交可能已推送至远端，追加将改写提交历史
          </Text>
        </View>
      ) : null}
      <Scroll style={{ maxHeight: 286 }} smoothWheel>
        <View style={{ gap: 10 }}>
          <Text style={monoFont(12, c().ink2)}>{preview()?.root}</Text>
          <Text style={font(12, c().ink3)}>{headLabel()}</Text>
          <Text style={font(14, c().ink)}>{preview()?.message}</Text>
          <Text style={font(12, c().ink2)}>
            {preview()?.amend && preview()?.files.length === 0
              ? "仅修改提交说明（不改动文件）"
              : `已选 ${preview()?.files.length ?? 0} 个文件`}
          </Text>
          {preview()?.files.map((f) => (
            <Text style={monoFont(12, c().ink)}>
              {f.action}　{f.originalPath ? f.originalPath + " → " : ""}{f.path}
            </Text>
          ))}
        </View>
      </Scroll>
      <View style={{ ...row, justifyContent: "flex-end", gap: 10 }}>
        <Btn label="取消" framed onPress={cancel} />
        <Btn id="confirmCommit" label={confirmLabel()} main onPress={() => void props.s.confirmCommit()} />
      </View>
      </DialogSurface>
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
        <Scroll style={{ maxHeight: 76 }} smoothWheel>
          <Text style={monoFont(12, c().ink2)}>{[result()?.details, result()?.refreshDetails].filter(Boolean).join("\n")}</Text>
        </Scroll>
      </View>
      {result()?.retryPush ? (
        <Btn
          id="retryPush"
          label="重试推送"
          main
          disabled={!!s.busy() || s.refreshing()}
          onPress={() => void s.retryPushAfterCommit()}
        />
      ) : null}
      <Btn label="查看历史" framed onPress={() => s.setHistory(true)} />
      {result()?.refresh ? (
        <Btn label="重新读取" framed disabled={s.refreshing()} onPress={() => void s.refresh()} />
      ) : (
        <Btn label={result()?.review ? "已人工核对" : "关闭提示"} framed onPress={s.submission.dismiss} />
      )}
    </Banner>
  );
}
