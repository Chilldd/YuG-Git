import { effect, signal, Text, View } from "nsh";
import { Btn, FormField, ModalDialog, TextField } from "../ui/controls";
import { palette as c, row, textToken } from "../design/theme";
import type { State } from "./state";

export function ExternalToolsDialog(p: { s: State }) {
  const s = p.s;
  const editor = signal("");
  const terminal = signal("");
  const kind = signal<"generic" | "vscode" | "rider">("generic");
  effect(() => {
    if (s.popup() !== "externalTools") return;
    editor.set(s.pref().editorExecutable ?? "");
    terminal.set(s.pref().terminalExecutable ?? "");
    kind.set(s.pref().editorKind ?? "generic");
  });
  const close = () => s.popup.set("");
  return <ModalDialog testID="externalToolsDialog" title="外部工具" open={s.popup() === "externalTools"}
    onOpenChange={e => { if (!e.open) close(); }} surfaceStyle={{ width: 480, gap: 16 }}>
    <FormField label="编辑器可执行文件" hint="输入已安装编辑器的绝对路径，例如 Code.exe 或 rider64.exe">
      {field => <TextField {...field} value={editor} id="editorExecutable" />}
    </FormField>
    <View style={{ ...row, gap: 6, flexWrap: "wrap" }}>
      {(["generic", "vscode", "rider"] as const).map(k => <Btn label={k === "generic" ? "通用" : k === "vscode" ? "VS Code" : "Rider"}
        framed={kind() !== k} main={kind() === k} density="sm" onPress={() => kind.set(k)} />)}
    </View>
    <FormField label="终端可执行文件" hint="Windows 留空使用系统 PowerShell；也可指定 Windows Terminal 或其他终端的绝对路径">
      {field => <TextField {...field} value={terminal} id="terminalExecutable" />}
    </FormField>
    <Text style={textToken("caption", c().ink3)}>VS Code 和 Rider 支持跳转至当前差异代码块。路径仅保存在本机偏好中，不执行仓库提供的命令。</Text>
    <View style={{ ...row, gap: 8, justifyContent: "flex-end" }}>
      <Btn label="取消" framed onPress={close} />
      <Btn label="保存" main onPress={() => { s.save({ editorExecutable: editor().trim(), terminalExecutable: terminal().trim(), editorKind: kind() }); close(); }} />
    </View>
  </ModalDialog>;
}
