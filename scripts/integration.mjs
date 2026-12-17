import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "yug-git-ui-")));
const app = join(root, "app");
const main = join(root, "yug-primary");
const linked = join(root, "yug-linked");
const settings = join(root, "data", "local-git.json");
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
Object.assign(env, {
  HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(root, "global"), GIT_TERMINAL_PROMPT: "0",
  CARGO_HOME: process.env.CARGO_HOME || join(homedir(), ".cargo"),
  RUSTUP_HOME: process.env.RUSTUP_HOME || join(homedir(), ".rustup"),
});

function git(dir, ...args) {
  assert.ok(dir === main || dir === linked);
  assert.equal(realpathSync(dir), dir);
  const run = (...params) => execFileSync("git", params, { cwd: dir, env });
  if (args[0] !== "init") assert.equal(realpathSync(run("rev-parse", "--show-toplevel").toString().trim()), dir);
  return run(...args);
}

function prepare() {
  for (const name of ["data", "hooks", "yug-primary", "app"]) mkdirSync(join(root, name));
  writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\n name = UI Test\n email = ui@example.invalid\n[core]\n autocrlf = false\n hooksPath = " + JSON.stringify(join(root, "hooks").replaceAll("\\", "/")) + "\n");
  git(main, "init", "-q", "-b", "main", "--template=" + join(root, "hooks"));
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

function copyApp() {
  for (const name of ["App.tsx", "src", "assets", "locales", "nsh.lock", "tsconfig.json", "rust-toolchain.toml",
    "ext/yug-git-native", "native/core"]) {
    cpSync(join(project, name), join(app, name), { recursive: true, filter: p => !p.endsWith("target") });
  }
  const config = JSON.parse(readFileSync(join(project, "nsh.json")));
  config.id = "dev.yug.git.integration" + process.pid;
  writeFileSync(join(app, "nsh.json"), JSON.stringify(config));
  // 无窗口宿主没有 data_dir。仅在临时副本中固定设置目录，正式桥接不接受外部路径。
  const client = join(app, "ext/yug-git-native/src/client.rs");
  const source = readFileSync(client, "utf8");
  const original = "let data_dir = data_dir();";
  assert.ok(source.includes(original));
  const path = JSON.stringify(join(root, "data"));
  writeFileSync(client, source.replace(original, "let data_dir = Some(std::path::PathBuf::from(" + path + "));"));
  cpSync(join(project, "scripts/integration.tsx"), join(app, "Integration.test.tsx"));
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

try {
  prepare();
  copyApp();
  const parent = git(main, "rev-parse", "HEAD");
  const staged = git(main, "ls-files", "--stage", "--", "A.txt");
  // 两次独立启动让第二次只能从磁盘恢复仓库和草稿。
  const local = join(project, ".nsh/toolchain/nsh/bin/nsh.exe");
  const run = filter => execFileSync(existsSync(local) ? local : "nsh",
    ["test", "Integration.test.tsx", "--filter", filter], { cwd: app, env, stdio: "inherit" });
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
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
