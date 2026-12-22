import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acquire, confirmTests, sync } from "./verify.mjs";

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
  const output = "✓ App.test.tsx › 启动 (1ms)\n✓ 1 test: 1 passed, 0 failed";
  const tests = ["App.test.tsx"];
  assert.match(confirmTests(output, tests), /1 passed/);
  assert.throws(() => confirmTests("", tests));
  assert.throws(() => confirmTests(output, [...tests, "State.test.tsx"]));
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
