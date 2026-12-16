import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import assert from "node:assert/strict";
const allowed = {
  contracts: [],
  services: ["contracts"],
  design: [],
  ui: ["design"],
  features: ["contracts", "ui", "design", "app/state"],
  app: ["contracts", "ui", "design", "features"],
};
for (const file of readdirSync("src", { recursive: true })) {
  const path = file.replaceAll("\\", "/");
  if (!/\.tsx?$/.test(path)) continue;
  const layer = path.split("/")[0];
  const source = readFileSync("src/" + path, "utf8");
  for (const match of source.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/g)) {
    const specifier = match[1];
    const target = specifier.startsWith(".") ? posix.join(posix.dirname(path), specifier) : specifier;
    if (layer === "features" && target.startsWith("features/")) assert.fail(path + " 应由页面组装其他功能");
    if (path === "app/state.ts" && target.startsWith("features/")) assert.fail("应用状态不能依赖视图");
    const nativeTypes = path.startsWith("services/native/") && specifier === "yug-git-native" &&
      match[0].startsWith("from") && /\bimport\s+type\s+\{[^}]*\}\s*$/.test(source.slice(0, match.index));
    const ok = specifier.startsWith(".")
      ? target.startsWith(layer + "/") ||
        allowed[layer].some((dir) => target === dir || target.startsWith(dir + "/"))
      : !["contracts", "services"].includes(layer)
        ? /^nsh(\/|$)/.test(specifier)
        : nativeTypes;
    assert.ok(ok, path + " 不能依赖 " + specifier);
  }
}
