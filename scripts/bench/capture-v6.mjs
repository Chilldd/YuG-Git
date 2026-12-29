import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Native snapshots need a real renderer. Keep their entry out of headless test discovery.
const root = fileURLToPath(new URL("../../", import.meta.url));
const capture = ".nsh/experience-v6.test.tsx";
const target = { win32: "windows", linux: "linux", darwin: "macos" }[process.platform];
if (!target) throw new Error("请使用 NSH 桌面平台截图");
mkdirSync(new URL("../../.nsh/", import.meta.url), { recursive: true });
copyFileSync(new URL("../../bench/capture-v6.tsx", import.meta.url), new URL("../../" + capture, import.meta.url));
copyFileSync(new URL("../../bench/ManyFilesApp.tsx", import.meta.url), new URL("../../.nsh/ManyFilesApp.tsx", import.meta.url));
execFileSync(process.execPath, ["scripts/nsh.mjs", "test", "--target", target, capture], {
  cwd: root, stdio: "inherit",
});
