import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acquire, confirmTests, parseTargets, runTargets, sync } from "./verify.mjs";

const passed = "test result: ok. 1 passed; 0 failed; 0 ignored";

test("混合验证先执行核心单测、集成测试和原生扩展单测，最后执行前端", () => {
  const calls = [];
  const targets = parseTargets(["tests/App.test.tsx", "--core", "watch", "--core-test", "watch_worktree", "--native", "git_version"]);
  runTargets(targets, (args, executable) => {
    assert.equal(executable, "cargo");
    calls.push(args.slice(-3));
    return passed;
  }, files => calls.push(files));
  assert.deepEqual(calls, [
    ["native/core/Cargo.toml", "--lib", "watch"],
    ["native/core/Cargo.toml", "--test", "watch_worktree"],
    ["ext/yug-git-native/Cargo.toml", "--lib", "git_version"],
    ["tests/App.test.tsx"],
  ]);
  assert.deepEqual(parseTargets(["App.test.tsx"]).tests, ["tests/App.test.tsx"]);
});

test("纯 Rust 不启动前端，Rust 失败或未命中用例时终止混合验证", () => {
  runTargets(parseTargets(["--core", "watch"]), () => passed, assert.fail);
  const mixed = parseTargets(["--core", "watch", "App.test.tsx"]);
  assert.throws(() => runTargets(mixed, () => "test result: ok. 0 passed; 0 failed", assert.fail), /未执行/);
  assert.throws(() => runTargets(mixed, () => { throw new Error("编译失败"); }, assert.fail), /编译失败/);
});

test("缺失 Rust 目标或误传前端文件时拒绝执行", () => {
  assert.throws(() => parseTargets(["--native"]), /单元测试/);
  assert.throws(() => parseTargets(["--core", "App.test.tsx"]), /单元测试/);
  assert.throws(() => parseTargets(["--core-test", "--all"]), /集成测试/);
});

function workspace(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "yug-verify-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "worker");
}

test("切换源码清除旧文件，保留编译产物和未变化文件的时间戳", t => {
  const root = workspace(t);
  const files = new Map([["src/a.ts", Buffer.from("A")], ["src/b.ts", Buffer.from("B")]]);
  assert.equal(sync(root, files), 2);
  const stable = join(root, "src/b.ts");
  utimesSync(stable, 100, 100);
  const caches = [".nsh", "target", "native/core/target", "ext/yug-git-native/target"];
  for (const dir of caches) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "cache"), "cached");
  }
  files.delete("src/a.ts");
  files.set("src/c.ts", Buffer.from("C"));
  assert.equal(sync(root, files), 2);
  assert.equal(existsSync(join(root, "src/a.ts")), false);
  assert.equal(statSync(stable).mtimeMs, 100000);
  assert.equal(readFileSync(join(root, "src/c.ts"), "utf8"), "C");
  for (const dir of caches) assert.equal(readFileSync(join(root, dir, "cache"), "utf8"), "cached");
});

test("拒绝清理未标记的目录", t => {
  const root = workspace(t);
  mkdirSync(root);
  writeFileSync(join(root, "keep"), "A");
  assert.throws(() => sync(root, new Map()), /非专用/);
  assert.equal(readFileSync(join(root, "keep"), "utf8"), "A");
});

test("无用例、漏跑文件和部分通过均不能报验证成功", () => {
  const output = "✓ Tests\\App.test.tsx › 启动 (1ms)\n✓ 1 test: 1 passed, 0 failed";
  const tests = ["tests/App.test.tsx"];
  assert.match(confirmTests(output, tests), /1 passed/);
  assert.match(confirmTests(output.replace("Tests\\", "tests/"), tests), /1 passed/);
  assert.throws(() => confirmTests("", tests));
  assert.throws(() => confirmTests(output, [...tests, "tests/State.test.tsx"]));
  assert.throws(() => confirmTests(output.replace("1 passed", "0 passed"), tests));
});

test("第二个验证等待前一个释放独占权", async t => {
  const name = process.platform === "win32" ? "\\\\.\\pipe\\yug-verify-test-" + process.pid : workspace(t);
  const first = await acquire(name, assert.fail);
  let waited = false;
  const second = await acquire(name, () => {
    if (!waited) first();
    waited = true;
  });
  second();
  assert.ok(waited);
});

test("每个非交互式 Git 桥接方法都有真实调用", () => {
  const contract = readFileSync(new URL("../src/services/native/types.ts", import.meta.url), "utf8");
  const scenario = readFileSync(new URL("./BridgeContracts.tsx", import.meta.url), "utf8");
  const methods = [...contract.matchAll(/[,|]\s*"([a-zA-Z]+)"/g)].map(match => match[1]);
  const calls = new Set([...scenario.matchAll(/\bclient\.(\w+)\(/g)].map(match => match[1]));
  // 系统目录选择器需要用户操作，无法在无窗口环境调用。
  assert.deepEqual(methods.filter(name => !calls.has(name)), ["pickFolder"]);
});
