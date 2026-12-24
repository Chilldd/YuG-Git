import { existsSync } from "node:fs";
import { dirname, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

function buildEnv() {
  const env = { ...process.env };
  const probe = spawnSync("rustup", ["which", "cargo"], { encoding: "utf8" });
  if (probe.status !== 0) return env;
  const cargoPath = probe.stdout.trim();
  if (!cargoPath || !existsSync(cargoPath)) return env;
  const toolchainBin = dirname(cargoPath);
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const currentPath = env[pathKey] ?? "";
  const entries = currentPath.split(delimiter).filter(Boolean);
  const normalizedBin = process.platform === "win32" ? toolchainBin.toLowerCase() : toolchainBin;
  const firstEntry = entries[0] && (process.platform === "win32" ? entries[0].toLowerCase() : entries[0]);
  if (firstEntry !== normalizedBin) {
    env[pathKey] = [toolchainBin, ...entries].join(delimiter);
  }
  const rustcName = process.platform === "win32" ? "rustc.exe" : "rustc";
  const rustdocName = process.platform === "win32" ? "rustdoc.exe" : "rustdoc";
  const rustcPath = join(toolchainBin, rustcName);
  const rustdocPath = join(toolchainBin, rustdocName);
  if (!env.RUSTC && existsSync(rustcPath)) env.RUSTC = rustcPath;
  if (!env.RUSTDOC && existsSync(rustdocPath)) env.RUSTDOC = rustdocPath;
  return env;
}

const project = fileURLToPath(new URL("../", import.meta.url));
const commonDir = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
  cwd: project, encoding: "utf8",
});
const roots = [project];
if (commonDir.status === 0) roots.push(dirname(commonDir.stdout.trim()));
const cli = roots.map(root => join(root, ".nsh/toolchain/nsh/bin/nsh.exe")).find(path => existsSync(path)) ?? "nsh";
const result = spawnSync(cli, process.argv.slice(2), { stdio: "inherit", env: buildEnv() });
if (result.error) {
  if (result.error.code !== "ENOENT") throw result.error;
  console.error("未找到 Native Shell CLI，请将 nsh 0.10.0 加入 PATH。");
}
process.exitCode = result.status ?? 1;
