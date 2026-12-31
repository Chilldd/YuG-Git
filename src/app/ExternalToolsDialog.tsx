import { effect, platform, signal, Text, View } from "nsh";
import { FileDialog } from "nsh/desktop";
import { Btn, FormField, ModalDialog, Segmented, TextField } from "../ui/controls";
import { fill, palette as c, row, textToken } from "../design/theme";
import type { State } from "./state";

const editorKinds = ["generic", "vscode", "rider"] as const;
const editorKindLabels = ["通用", "VS Code", "Rider"] as const;

export function ExternalToolsDialog(p: { s: State }) {
  const s = p.s;
  const editor = signal("");
  const terminal = signal("");
  const kind = signal<"generic" | "vscode" | "rider">("generic");
  const pickerError = signal("");
  effect(() => {
    if (s.popup() !== "externalTools") return;
    editor.set(s.pref().editorExecutable ?? "");
    terminal.set(s.pref().terminalExecutable ?? "");
    kind.set(s.pref().editorKind ?? "generic");
    pickerError.set("");
  });
  const close = () => s.popup.set("");
  async function browseExecutable(target: "editor" | "terminal") {
    pickerError.set("");
    try {
      const filters =
        platform.os === "windows"
          ? [{ name: "可执行文件", extensions: ["exe", "cmd", "bat", "com"] }]
          : undefined;
      const picked = await FileDialog.openFile({
        title: target === "editor" ? "选择编辑器可执行文件" : "选择终端可执行文件",
        filters,
      });
      if (!picked || s.popup() !== "externalTools") return;
      if (target === "editor") {
        editor.set(picked);
        const lower = picked.toLowerCase();
        if (lower.includes("code")) kind.set("vscode");
        else if (lower.includes("rider")) kind.set("rider");
      } else {
        terminal.set(picked);
      }
    } catch {
      pickerError.set("当前环境无法打开文件选择器，请直接输入可执行文件的完整路径");
    }
  }
  return (
    <ModalDialog
      testID="externalToolsDialog"
      title="外部工具"
      open={s.popup() === "externalTools"}
      onOpenChange={(e) => {
        if (!e.open) close();
      }}
      surfaceStyle={{ width: 500, gap: 16 }}
    >
      <FormField label="编辑器可执行文件" hint="选择或输入已安装编辑器的绝对路径，例如 Code.exe 或 rider64.exe">
        {(field) => (
          <View style={{ ...row, gap: 6 }}>
            <View style={fill}>
              <TextField {...field} value={editor} id="editorExecutable" mono />
            </View>
            <Btn
              id="browseEditorExecutable"
              label="浏览…"
              framed
              density="lg"
              onPress={() => void browseExecutable("editor")}
            />
          </View>
        )}
      </FormField>
      <View style={{ gap: 6 }}>
        <Text style={textToken("captionStrong", c().ink2)}>编辑器类型</Text>
        <View style={{ alignSelf: "flex-start" }}>
          <Segmented
            accessibilityLabel="编辑器类型"
            options={editorKindLabels}
            active={Math.max(0, editorKinds.indexOf(kind()))}
            onSelect={(index) => kind.set(editorKinds[index] ?? "generic")}
          />
        </View>
      </View>
      <FormField label="终端可执行文件" hint="Windows 留空使用系统 PowerShell；也可选择 Windows Terminal 或其他终端">
        {(field) => (
          <View style={{ ...row, gap: 6 }}>
            <View style={fill}>
              <TextField {...field} value={terminal} id="terminalExecutable" mono />
            </View>
            <Btn
              id="browseTerminalExecutable"
              label="浏览…"
              framed
              density="lg"
              onPress={() => void browseExecutable("terminal")}
            />
          </View>
        )}
      </FormField>
      {pickerError() ? (
        <Text role="alert" style={textToken("caption", c().delInk)}>
          {pickerError()}
        </Text>
      ) : null}
      <Text style={textToken("caption", c().ink3)}>
        VS Code 和 Rider 支持跳转至当前差异代码块。路径仅保存在本机偏好中，不执行仓库提供的命令。
      </Text>
      <View style={{ ...row, gap: 8, justifyContent: "flex-end" }}>
        <Btn label="取消" framed onPress={close} />
        <Btn
          label="保存"
          main
          onPress={() => {
            s.save({ editorExecutable: editor().trim(), terminalExecutable: terminal().trim(), editorKind: kind() });
            close();
          }}
        />
      </View>
    </ModalDialog>
  );
}
