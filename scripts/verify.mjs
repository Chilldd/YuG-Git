import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const project = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const shared = process.platform === "win32";
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
const worker = join(existsSync("D:/") ? "D:/BuildCache" : join(homedir(), "BuildCache"), "yug-git", "worker-1");
const pipe = "\\\\.\\pipe\\yug-git-verify-1";
const marker = ".yug-git-verify";
const seconds = start => ((performance.now() - start) / 1000).toFixed(2);

export async function acquire(name, waiting) {
  const start = performance.now();
  for (;;) {
    const server = createServer(socket => socket.destroy());
    try {
      server.listen(name);
      await once(server, "listening");
      return () => server.close();
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      waiting(seconds(start));
      await delay(500);
    }
  }
}

// 仅同步构建输入。索引中的已删除文件、未跟踪的新文件都以磁盘内容为准。
export function snapshot(root) {
  const paths = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z", "--",
    ".cargo", "assets", "ext", "locales", "native", "scripts", "src",
    ":(top,glob)*.ts", ":(top,glob)*.tsx", "nsh.json", "nsh.lock", "package.json",
    "rust-toolchain.toml", "tsconfig.json"], { cwd: root, env, encoding: "utf8" });
  const files = new Map();
  for (const name of paths.split("\0")) {
    if (!name) continue;
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || name.split("/").includes("target") || realpathSync(path) !== path) {
      throw new Error("不支持的构建输入 " + name);
    }
    files.set(name, readFileSync(path));
  }
  for (const name of ["package.json", "nsh.json", "scripts/nsh.mjs"]) {
    if (!files.has(name)) throw new Error("缺少构建输入 " + name);
  }
  return files;
}

export function sync(root, files) {
  if (!existsSync(root)) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, marker), "yug-git-worker-v1\n", { flag: "wx" });
  }
  if (realpathSync(root) !== root || existsSync(join(root, ".git")) || !existsSync(join(root, marker)) ||
      readFileSync(join(root, marker), "utf8").trim() !== "yug-git-worker-v1") {
    throw new Error("拒绝清理非专用验证目录 " + root);
  }
  let changes = 0;
  function clean(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = dir ? dir + "/" + entry.name : entry.name;
      const path = join(root, name);
      if (entry.isSymbolicLink()) throw new Error("验证目录包含链接 " + path);
      if (name === marker || name === ".nsh" || entry.name === "target") continue;
      if (entry.isDirectory()) {
        clean(name);
        if (!readdirSync(path).length) rmdirSync(path);
      } else if (!files.has(name)) {
        unlinkSync(path);
        changes++;
      }
    }
  }
  clean("");
  for (const [name, data] of files) {
    const path = join(root, name);
    if (existsSync(path) && readFileSync(path).equals(data)) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    changes++;
  }
  return changes;
}

function prepareToolchain() {
  const dest = join(worker, ".nsh/toolchain/nsh");
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: project, env, encoding: "utf8" }).trim();
  const cli = "bin/nsh.exe";
  const source = [project, dirname(common)].map(root => join(root, ".nsh/toolchain/nsh"))
    .find(dir => existsSync(join(dir, cli)));
  if (!source) return; // 继续使用已预热的工具链或 PATH。
  if (!existsSync(join(dest, cli))) cpSync(source, dest, { recursive: true });
  const version = dir => execFileSync(join(dir, cli), ["--version"], { encoding: "utf8" }).trim();
  if (version(source) !== version(dest)) throw new Error("验证区与当前项目的 NSH 版本不一致，请更新验证区工具链");
}

function run(args) {
  const start = performance.now();
  const result = spawnSync(process.execPath, args, {
    cwd: shared ? worker : project, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  if (result.status !== 0) {
    process.stderr.write(output);
    throw new Error("验证失败，退出状态 " + (result.signal ?? result.status));
  }
  console.log(args.join(" "), seconds(start) + " 秒");
  return output;
}

export function confirmTests(output, tests) {
  const summary = output.match(/\b([1-9]\d*) tests?: (\d+) passed, 0 failed/);
  if (!summary || summary[1] !== summary[2] || !tests.length ||
      !tests.every(file => output.includes("✓ " + file + " ›"))) {
    throw new Error("未确认目标测试实际执行 " + tests.join(", "));
  }
  return summary[0];
}

async function verify(args) {
  const all = args.length === 1 && args[0] === "--all";
  if (!all && args.some(name => !/^[\w.-]+\.test\.tsx$/.test(name))) {
    throw new Error("请指定根目录测试文件名，或单独传入 --all");
  }
  let nextLog = 0;
  const start = performance.now();
  const release = shared ? await acquire(pipe, elapsed => {
    if (Number(elapsed) >= nextLog) {
      console.log("验证区忙，已等待 " + elapsed + " 秒");
      nextLog += 15;
    }
  }) : null;
  try {
    const files = snapshot(project);
    const tests = all ? [...files.keys()].filter(n => /^[^/]+\.test\.tsx$/.test(n)) : [...new Set(args)];
    for (const name of tests) if (!files.has(name)) throw new Error("测试文件不存在 " + name);
    if (shared) {
      const changes = sync(worker, files);
      prepareToolchain();
      console.log(worker, "同步变化", changes, "个文件，含排队耗时", seconds(start), "秒");
    }
    run(["--test", "scripts/boundaries.test.mjs", "scripts/contrast.test.mjs"]);
    run(["scripts/boundaries.mjs"]);
    run(["scripts/nsh.mjs", "check"]);
    for (const name of all ? [""] : tests) {
      const output = run(["scripts/nsh.mjs", "test", ...(name ? [name] : [])]);
      console.log(confirmTests(output, all ? tests : [name]));
    }
    const current = snapshot(project);
    if (files.size !== current.size || [...files].some(([n, data]) => !current.get(n)?.equals(data))) {
      throw new Error("验证期间源文件已变化，请重新验证当前版本");
    }
    console.log("验证通过，总耗时", seconds(start), "秒");
  } finally {
    release?.();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) verify(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
