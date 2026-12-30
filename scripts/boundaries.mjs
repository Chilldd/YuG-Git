import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const allowed = {
  contracts: [],
  services: ["contracts"],
  design: [],
  ui: ["design"],
  features: ["contracts", "ui", "design", "app/state"],
  app: ["contracts", "ui", "design", "features"],
};

const defaultAppViews = [
  "Shell",
  "ShellBanners",
  "ShellChrome",
  "ConfirmDialog",
  "DiffViews",
  "WorktreeViews",
];

function stripComments(source) {
  let result = "";
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (quote) {
      result += char;
      if (char === "\\" && i + 1 < source.length) {
        result += source[i + 1];
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      result += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      result += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    result += char;
  }
  return result;
}

function parseImports(source) {
  const imports = [];
  const pattern = /\b(?:import|export)\s*(?:\(\s*)?(?:(type)\s+)?(?:[^;]*?\bfrom\s*)?["']([^"']+)["']/g;
  for (const match of stripComments(source).matchAll(pattern)) {
    imports.push({ specifier: match[2], typeOnly: match[1] === "type" });
  }
  return imports;
}

export function checkFileBoundaries(rawPath, source, options = {}) {
  const path = rawPath.replaceAll("\\", "/");
  const layer = path.split("/")[0];
  assert.ok(Object.hasOwn(allowed, layer), path + " 位于未知分层 " + layer + "，请先声明依赖规则");
  const appViews = new Set([
    ...defaultAppViews.map((name) => "app/" + name),
    ...(options.appViews ?? []),
  ]);
  for (const { specifier, typeOnly } of parseImports(source)) {
    const target = specifier.startsWith(".")
      ? posix.join(posix.dirname(path), specifier)
      : specifier;
    const targetView = target.replace(/\.tsx$/, "");
    if (layer === "features" && target.startsWith("features/")) {
      const domain = path.split("/")[1];
      const sameDomain = path.split("/").length > 2 && target.startsWith("features/" + domain + "/");
      if (!sameDomain) assert.fail(path + " 应由页面组装其他功能");
    }
    if (layer === "app" && path.endsWith(".ts")) {
      if (target.startsWith("features/")) {
        assert.fail(path + " 应用状态不能依赖视图");
      }
      if (target.startsWith("app/") && (target.endsWith(".tsx") || appViews.has(targetView))) {
        assert.fail(path + " 应用状态不能依赖同层视图");
      }
    }
    if (path.startsWith("services/native/") && target.startsWith("services/mock/")) {
      assert.fail(path + " 原生服务不能依赖模拟服务");
    }
    if (path.startsWith("services/mock/") && target.startsWith("services/native/")) {
      assert.fail(path + " 模拟服务不能依赖原生服务");
    }
    if (layer === "features" && (target === "app/state" || target === "app/state.ts") && !typeOnly) {
      assert.fail(path + " 只能以 import type 引用应用状态");
    }
    if ((layer === "app" || layer === "features") && specifier === "nsh/base") {
      assert.fail(path + " 不能直接依赖 nsh/base，请通过 ui 层封装");
    }
    const nativeTypes = path.startsWith("services/native/") && specifier === "yug-git-native" && typeOnly;
    const designFontAsset = layer === "design" && target.startsWith("../assets/fonts/");
    const ok = specifier.startsWith(".")
      ? target.startsWith(layer + "/") ||
        designFontAsset ||
        allowed[layer].some((dir) => target === dir || target.startsWith(dir + "/"))
      : !["contracts", "services"].includes(layer)
        ? /^nsh(\/|$)/.test(specifier)
        : nativeTypes;
    assert.ok(ok, path + " 不能依赖 " + specifier);
  }
}

function isCliEntry() {
  return process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
}

if (isCliEntry()) {
  const files = readdirSync("src", { recursive: true })
    .map((file) => String(file).replaceAll("\\", "/"))
    .filter((path) => /\.tsx?$/.test(path));
  const appViews = files
    .filter((path) => /^app\/.*\.tsx$/.test(path))
    .map((path) => path.replace(/\.tsx$/, ""));
  for (const path of files) {
    const source = readFileSync("src/" + path, "utf8");
    checkFileBoundaries(path, source, { appViews });
  }
}
