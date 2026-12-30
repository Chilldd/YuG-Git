import { effect, signal, Text, View } from "nsh";
import { Btn, FormField, ModalDialog, TextField } from "../ui/controls";
import { fill, palette as c, row, textToken } from "../design/theme";
import type { State } from "./state";

export function CloneDialog(p: { s: State }) {
  const s = p.s;
  const remote = signal("");
  const destination = signal("");
  const error = signal("");
  const running = signal(false);
  effect(() => {
    if (!s.cloneOpen()) { remote.set(""); destination.set(""); error.set(""); }
  });
  async function chooseParent() {
    const parent = await s.pickDirectory();
    if (!parent || !s.cloneOpen()) return;
    const name = remote().trim().replace(/\/$/, "").split(/[/:]/).pop()?.replace(/\.git$/, "") ?? "";
    const safeName = /^[\w.-]+$/.test(name) && name !== "." && name !== ".." ? name : "repository";
    const sep = parent.includes("\\") ? "\\" : "/";
    destination.set(parent.replace(/[\\/]$/, "") + sep + safeName);
  }
  async function submit() {
    if (running() || !remote().trim() || !destination().trim()) return;
    running.set(true); error.set("");
    try {
      const message = await s.cloneRepository(remote().trim(), destination().trim());
      if (message) error.set(message);
    } catch { error.set("克隆未完成，请检查目标目录和网络后重试"); }
    finally { running.set(false); }
  }
  return <ModalDialog testID="cloneDialog" title="克隆仓库" open={s.cloneOpen()}
    onOpenChange={e => { if (!e.open && !running()) s.cloneOpen.set(false); }} surfaceStyle={{ width: 500, gap: 16 }}>
    <FormField label="远端地址" hint="HTTPS 或 SSH 地址，不要在 URL 中填写访问令牌">
      {field => <TextField {...field} id="cloneRemote" value={remote} disabled={running()} focus />}
    </FormField>
    <FormField label="目标目录" hint="请输入新目录的绝对路径，或选择其父目录">
      {field => <View style={{ ...row, gap: 6 }}><View style={fill}><TextField {...field} id="cloneDestination" value={destination} disabled={running()} /></View>
        <Btn label="浏览…" framed disabled={running()} onPress={() => void chooseParent()} /></View>}
    </FormField>
    {error() ? <Text role="alert" style={textToken("caption", c().delInk)}>{error()}</Text> : null}
    {running() ? <Text role="status" accessibilityLiveRegion="polite" style={textToken("caption", c().ink2)}>正在下载仓库，请等待 Git 完成。</Text> : null}
    <View style={{ ...row, justifyContent: "flex-end", gap: 8 }}>
      <Btn label="取消" framed disabled={running()} onPress={() => s.cloneOpen.set(false)} />
      <Btn id="cloneSubmit" label={running() ? "正在克隆…" : "克隆并打开"} main busy={running()} disabled={running() || !remote().trim() || !destination().trim()} onPress={() => void submit()} />
    </View>
  </ModalDialog>;
}
