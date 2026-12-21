import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
const local = ".nsh/toolchain/nsh/bin/nsh.exe";
const cli = existsSync(local) ? local : "nsh";
const result = spawnSync(cli, process.argv.slice(2), { stdio: "inherit" });
if (result.error) {
  if (result.error.code !== "ENOENT") throw result.error;
  console.error("未找到 Native Shell CLI，请将 nsh 0.10.0 加入 PATH。");
}
process.exitCode = result.status ?? 1;
