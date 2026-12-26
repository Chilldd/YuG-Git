import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const project = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const app = join(project, ".nsh", "integration", "app");
const root = realpathSync(mkdtempSync(join(tmpdir(), "yug-git-ui-")));
const main = join(root, "yug-primary");
const linked = join(root, "yug-linked");
const bare = join(root, "yug-remote.git");
const review = join(root, "yug-review");
const cloned = join(root, "yug-cloned");
const ssh = join(root, "bridge-ssh.sh");
const tool = "bridge-tool.cjs";
const toolResult = join(review, "bridge-tool.json");
const hunkBase = Array.from({ length: 24 }, (_, i) => `fixture line ${i + 1}\n`).join("");
const remainingHunk = hunkBase.replace("fixture line 20\n", "remaining hunk\n");
const settings = join(root, "data", "local-git.json");
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
Object.assign(env, {
  HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: "1",
  YUG_GIT_TEST_DATA: join(root, "data"),
  GIT_CONFIG_GLOBAL: join(root, "global"), GIT_TERMINAL_PROMPT: "0",
  CARGO_HOME: process.env.CARGO_HOME || join(homedir(), ".cargo"),
  RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), ".rustup"),
});

function git(dir, ...args) {
  assert.ok([main, linked, bare, review, cloned].includes(dir));
  assert.equal(realpathSync(dir), dir);
  const run = (...params) => execFileSync("git", params, { cwd: dir, env });
  if (args[0] !== "init" && dir !== bare) assert.equal(realpathSync(run("rev-parse", "--show-toplevel").toString().trim()), dir);
  return run(...args);
}

function prepare() {
  for (const name of ["data", "hooks", "yug-primary", "yug-remote.git"]) mkdirSync(join(root, name));
  writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\n name = UI Test\n email = ui@example.invalid\n[core]\n autocrlf = false\n hooksPath = " + JSON.stringify(join(root, "hooks").replaceAll("\\", "/")) + "\n");
  git(bare, "init", "-q", "--bare");
  git(main, "init", "-q", "-b", "main", "--template=" + join(root, "hooks"));
  git(main, "remote", "add", "origin", bare.replaceAll("\\", "/"));
  writeFileSync(join(main, "A.txt"), "original\n");
  writeFileSync(join(main, "B.txt"), "before\n");
  git(main, "add", ".");
  git(main, "commit", "-qm", "初始版本");
  git(main, "worktree", "add", "-q", "-b", "topic", linked);
  writeFileSync(join(main, "A.txt"), "staged\n");
  git(main, "add", "A.txt");
  writeFileSync(join(main, "B.txt"), "primary edit\n");
  writeFileSync(join(main, "中文 [1].txt"), "特殊路径\n");
  writeFileSync(join(linked, "B.txt"), "linked edit\nsecond line\n");
  writeFileSync(settings, JSON.stringify({
    version: 1, next_repository_seq: 2, next_open_seq: 2, drafts: {},
    repositories: [
      { id: "primary", path: main, pinned: true, opened_order: 2 },
      { id: "linked", path: linked, pinned: false, opened_order: 1 },
    ],
  }));
}

function prepareReview() {
  mkdirSync(review);
  git(review, "init", "-q", "-b", "main", "--template=" + join(root, "hooks"));
  writeFileSync(join(review, "hunks.txt"), hunkBase);
  writeFileSync(join(review, "index.txt"), "committed\n");
  git(review, "add", ".");
  git(review, "commit", "-qm", "Review base");
  writeFileSync(join(review, "large.txt"), "large history fixture\n".repeat(7000) + "large history tail\n");
  git(review, "add", "large.txt");
  git(review, "commit", "-qm", "Large history change");

  writeFileSync(join(review, "hunks.txt"), remainingHunk.replace("fixture line 2\n", "discarded hunk\n"));
  writeFileSync(join(review, "index.txt"), "staged\n");
  git(review, "add", "index.txt");

  // Git 通过受控 SSH 夹具读取本地对象，不连接网络，也不执行远端传入的命令。
  writeFileSync(ssh, [
    '[ "$1" = "git@fixture.invalid" ] || exit 1',
    '[ "$2" = "git-upload-pack \'/bridge.git\'" ] || exit 1',
    'exec git upload-pack "$YUG_GIT_TEST_SOURCE"',
    "",
  ].join("\n"));
  // 使用当前 Node 启动仓库内的测试脚本，记录实际工作目录和文件路径。
  writeFileSync(join(review, tool), `
const { renameSync, writeFileSync } = require("node:fs");
writeFileSync(${JSON.stringify(toolResult + ".tmp")}, JSON.stringify({ cwd: process.cwd(), file: __filename }));
renameSync(${JSON.stringify(toolResult + ".tmp")}, ${JSON.stringify(toolResult)});
`);
}

async function verifyReview(head, index) {
  assert.equal(readFileSync(join(review, "hunks.txt"), "utf8"), remainingHunk);
  assert.deepEqual(git(review, "rev-parse", "HEAD"), head);
  assert.deepEqual(git(review, "ls-files", "--stage"), index);
  assert.deepEqual(git(cloned, "rev-parse", "HEAD^"), head);
  assert.deepEqual(git(cloned, "rev-parse", "refs/remotes/origin/main"), head);
  assert.deepEqual(git(cloned, "rev-parse", "HEAD^{tree}"), git(review, "rev-parse", "HEAD~1^{tree}"));
  assert.equal(git(cloned, "status", "--porcelain").toString().trim(), "");
  const deadline = Date.now() + 5000;
  while (!existsSync(toolResult) && Date.now() < deadline) await delay(25);
  assert.ok(existsSync(toolResult), "外部工具未写入测试结果");
  const launched = JSON.parse(readFileSync(toolResult, "utf8"));
  assert.equal(realpathSync(launched.cwd), review);
  assert.equal(realpathSync(launched.file), join(review, tool));
  console.log("代码块、独立索引、克隆、回退提交与外部工具核对通过");
}

const client = join("ext", "yug-git-native", "src", "client.rs");

// 只在测试副本中从运行环境读取本轮数据目录，正式桥接不接受外部路径。
function testClient() {
  const source = readFileSync(join(project, client), "utf8");
  const original = "let data_dir = data_dir();";
  assert.ok(source.includes(original));
  return Buffer.from(source.replace(original,
    'let data_dir = std::env::var_os("YUG_GIT_TEST_DATA").map(std::path::PathBuf::from);'));
}

// 仅同步测试输入，保留未改文件的时间戳以及 NSH、Cargo 的构建产物。
function syncFile(name, content = readFileSync(join(project, name))) {
  const dest = join(app, name);
  if (!existsSync(dest) || !readFileSync(dest).equals(content)) writeFileSync(dest, content);
}

function syncTree(dir) {
  const dest = join(app, dir);
  mkdirSync(dest, { recursive: true });
  assert.equal(realpathSync(dest), dest);
  const entries = readdirSync(join(project, dir), { withFileTypes: true }).filter(e => e.name !== "target");
  const inputs = new Map(entries.map(entry => [entry.name, entry]));
  for (const prior of readdirSync(dest, { withFileTypes: true })) {
    if (prior.name === "target") continue;
    const current = inputs.get(prior.name);
    if (!current || prior.isSymbolicLink() || current.isDirectory() !== prior.isDirectory()) {
      rmSync(join(dest, prior.name), { recursive: true });
    }
  }
  for (const entry of entries) {
    const name = join(dir, entry.name);
    if (entry.isDirectory()) syncTree(name);
    else if (name !== client) syncFile(name);
  }
}

function syncApp() {
  for (const dir of ["src", "assets", "locales", "ext/yug-git-native", "native/core"]) syncTree(dir);
  syncFile(client, testClient());
  for (const file of ["App.tsx", "nsh.lock", "tsconfig.json", "rust-toolchain.toml"]) syncFile(file);
  const config = JSON.parse(readFileSync(join(project, "nsh.json")));
  config.id = "dev.yug.git.integration";
  syncFile("nsh.json", Buffer.from(JSON.stringify(config)));
  const scenario = readFileSync(join(project, "scripts/BridgeContracts.tsx"), "utf8");
  const placeholder = 'JSON.parse("null")';
  assert.ok(scenario.includes(placeholder));
  syncFile("BridgeContracts.tsx", Buffer.from(scenario.replace(placeholder,
    () => JSON.stringify({ review, cloned, tool, node: process.execPath }))));
  syncFile("Integration.test.tsx", readFileSync(join(project, "scripts/integration.tsx")));
}

function verify(parent, staged) {
  const show = spec => git(main, "show", spec).toString();
  assert.deepEqual(git(main, "rev-parse", "HEAD^"), parent);
  assert.deepEqual(git(linked, "rev-parse", "HEAD"), parent);
  assert.deepEqual(git(main, "ls-files", "--stage", "--", "A.txt"), staged);
  assert.equal(git(main, "log", "-1", "--format=%s").toString().trim(), "主工作树提交");
  assert.equal(show(":A.txt"), "staged\n");
  assert.equal(show("HEAD:A.txt"), "original\n");
  for (const [name, content] of [["B.txt", "primary edit\n"], ["中文 [1].txt", "特殊路径\n"]]) {
    assert.equal(show("HEAD:" + name), content);
    assert.equal(show(":" + name), content);
    assert.equal(readFileSync(join(main, name), "utf8"), content);
  }
  assert.equal(readFileSync(join(main, "A.txt"), "utf8"), "staged\n");
  assert.equal(readFileSync(join(linked, "B.txt"), "utf8"), "linked edit\nsecond line\n");
  const data = JSON.parse(readFileSync(settings));
  assert.deepEqual(data.repositories.map(r => r.id).sort(), ["linked", "primary"]);
  assert.ok(data.repositories.every(r => r.pinned));
  assert.deepEqual(data.drafts, { linked: { message: "关联草稿", selected_paths: ["B.txt"] } });
  console.log("提交树、索引、工作区、关联分支、置顶与草稿核对通过");
}

async function acquireGuard(server, pipePath) {
  const tryListen = () => {
    server.listen(pipePath);
    return once(server, "listening");
  };
  try {
    await tryListen();
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    if (process.platform === "win32") {
      throw new Error("当前工作树已有集成测试在运行。");
    }
    // Unix 域套接字在进程异常终止后可能残留文件，先探测是否仍有活跃监听者。
    const alive = await new Promise((resolve) => {
      const probe = createConnection(pipePath);
      probe.once("connect", () => {
        probe.destroy();
        resolve(true);
      });
      probe.once("error", (probeError) => {
        probe.destroy();
        resolve(probeError.code !== "ECONNREFUSED" && probeError.code !== "ENOENT");
      });
    });
    if (alive) throw new Error("当前工作树已有集成测试在运行。");
    rmSync(pipePath, { force: true });
    await tryListen().catch((retryError) => {
      if (retryError.code === "EADDRINUSE") throw new Error("当前工作树已有集成测试在运行。");
      throw retryError;
    });
  }
}

// 同一工作树只允许一轮测试操作构建副本。进程退出后系统自动释放管道。
const guard = createServer();
const id = createHash("sha256").update(app).digest("hex").slice(0, 16);
const pipe = process.platform === "win32" ? "\\\\.\\pipe\\yug-git-" + id : join(tmpdir(), "yug-git-" + id + ".sock");
try {
  await acquireGuard(guard, pipe);
  prepare();
  prepareReview();
  syncApp();
  const parent = git(main, "rev-parse", "HEAD");
  const staged = git(main, "ls-files", "--stage", "--", "A.txt");
  const reviewHead = git(review, "rev-parse", "HEAD");
  const reviewIndex = git(review, "ls-files", "--stage");
  // 两次独立启动让第二次只能从磁盘恢复仓库和草稿。
  const run = (filter, extraEnv = {}) => execFileSync(process.execPath,
    [join(project, "scripts/nsh.mjs"), "test", "Integration.test.tsx", "--filter", filter],
    { cwd: app, env: { ...env, ...extraEnv }, stdio: "inherit" });
  run("桥接契约", {
    GIT_SSH_COMMAND: 'sh "$YUG_GIT_TEST_SSH"',
    GIT_SSH_VARIANT: "simple",
    YUG_GIT_TEST_SSH: ssh.replaceAll("\\", "/"),
    YUG_GIT_TEST_SOURCE: review.replaceAll("\\", "/"),
  });
  await verifyReview(reviewHead, reviewIndex);
  assert.deepEqual(git(main, "rev-parse", "HEAD"), parent);
  assert.deepEqual(git(main, "ls-files", "--stage", "--", "A.txt"), staged);
  const lock = join(main, ".git", "index.lock");
  writeFileSync(lock, "occupied", { flag: "wx" });
  run("锁占用");
  assert.equal(readFileSync(lock, "utf8"), "occupied");
  assert.deepEqual(git(main, "rev-parse", "HEAD"), parent);
  assert.deepEqual(git(main, "ls-files", "--stage", "--", "A.txt"), staged);
  assert.equal(JSON.parse(readFileSync(settings)).drafts.primary.message, "主工作树提交");
  rmSync(lock);
  run("重开后");
  verify(parent, staged);
  writeFileSync(join(main, "temp.txt"), "discard me\n");
  run("单文件撤销");
  assert.equal(readFileSync(join(main, "A.txt"), "utf8"), "original\n");
  assert.equal(existsSync(join(main, "temp.txt")), false);
  assert.equal(git(main, "status", "--porcelain").toString().trim(), "");
  assert.equal(readFileSync(join(linked, "B.txt"), "utf8"), "before\n");
  assert.equal(git(linked, "status", "--porcelain").toString().trim(), "");
  const afterDiscard = JSON.parse(readFileSync(settings));
  assert.deepEqual(afterDiscard.drafts.linked, { message: "关联草稿", selected_paths: [] });
  console.log("单文件撤销、工作区还原与草稿勾选清理核对通过");

  // 端到端核验：远端推送/获取、暂存创建与弹出、分支新建切换
  writeFileSync(join(main, "stash-me.txt"), "stashed payload\n");
  run("远端同步");
  assert.equal(
    git(bare, "rev-parse", "refs/heads/main").toString().trim(),
    git(main, "rev-parse", "main").toString().trim(),
  );
  assert.equal(git(main, "branch", "--show-current").toString().trim(), "feat-e2e");
  assert.equal(readFileSync(join(main, "stash-me.txt"), "utf8"), "stashed payload\n");
  assert.equal(git(main, "stash", "list").toString().trim(), "");
  console.log("远端推送获取、暂存创建弹出与分支新建切换核对通过");
} finally {
  guard.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
