import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const capture = ".nsh/experience-buttons.test.tsx";
const target = { win32: "windows", linux: "linux", darwin: "macos" }[process.platform];
if (!target) throw new Error("请使用 NSH 桌面平台截图");
mkdirSync(new URL("../../.nsh/", import.meta.url), { recursive: true });
copyFileSync(new URL("../../bench/capture-buttons.tsx", import.meta.url), new URL("../../" + capture, import.meta.url));
copyFileSync(new URL("../../bench/ButtonsGalleryApp.tsx", import.meta.url), new URL("../../.nsh/ButtonsGalleryApp.tsx", import.meta.url));
copyFileSync(new URL("../../bench/LongBranchApp.tsx", import.meta.url), new URL("../../.nsh/LongBranchApp.tsx", import.meta.url));
copyFileSync(new URL("../../bench/ManyFilesApp.tsx", import.meta.url), new URL("../../.nsh/ManyFilesApp.tsx", import.meta.url));
execFileSync(process.execPath, ["scripts/nsh.mjs", "test", "--target", target, capture], {
  cwd: root, stdio: "inherit",
});
