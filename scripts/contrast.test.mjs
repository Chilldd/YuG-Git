import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { obsidian, paper, white } from "../src/design/palettes.ts";

function parseColor(value) {
  if (value === "transparent") return [0, 0, 0, 0];
  if (value.startsWith("#")) {
    const hex = value.slice(1);
    assert.equal(hex.length, 6, `不支持的色值格式: ${value}`);
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      1,
    ];
  }
  const match = value.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/,
  );
  assert.ok(match, `无法解析颜色: ${value}`);
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] === undefined ? 1 : Number(match[4]),
  ];
}

function composite(fg, bg) {
  const [r1, g1, b1, a1] = fg;
  const [r2, g2, b2] = bg;
  return [
    r1 * a1 + r2 * (1 - a1),
    g1 * a1 + g2 * (1 - a1),
    b1 * a1 + b2 * (1 - a1),
    1,
  ];
}

function relativeLuminance([r, g, b]) {
  const toLinear = (channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function buildSurfaces(p) {
  const solid = (key) => parseColor(p[key]);
  const over = (fgKey, bgKey) => composite(parseColor(p[fgKey]), solid(bgKey));
  return {
    windowBg: solid("windowBg"),
    sidebarBg: solid("sidebarBg"),
    contentBg: solid("contentBg"),
    toolbarBg: solid("toolbarBg"),
    subToolbarBg: solid("subToolbarBg"),
    historyBg: solid("historyBg"),
    canvas: solid("canvas"),
    range: solid("range"),
    gutter: solid("gutter"),
    chrome: solid("chrome"),
    surface: solid("surface"),
    surfaceElevated: solid("surfaceElevated"),
    pillBg: solid("pillBg"),
    overlayBg: solid("overlayBg"),
    ctaBg: solid("ctaBg"),
    ctaHover: solid("ctaHover"),
    ctaActive: solid("ctaActive"),
    ctaSoftBg: solid("ctaSoftBg"),
    ctaSoftHover: solid("ctaSoftHover"),
    ctaSoftActive: solid("ctaSoftActive"),
    reviewCtaBg: solid("reviewCtaBg"),
    reviewCtaHover: solid("reviewCtaHover"),
    reviewCtaActive: solid("reviewCtaActive"),
    controlSelectedBg: solid("controlSelectedBg"),
    secondaryBtnBg: solid("secondaryBtnBg"),
    secondaryBtnHover: solid("secondaryBtnHover"),
    clusterBg: solid("clusterBg"),
    clusterSubtleBg: solid("clusterSubtleBg"),
    commitCardBg: solid("commitCardBg"),
    commitInputBg: solid("commitInputBg"),
    cbBg: solid("cbBg"),
    selectedOnChrome: over("selected", "chrome"),
    selectedOnCanvas: over("selected", "canvas"),
    selectedSoftOnOverlay: over("selectedSoft", "overlayBg"),
    accentSoftOnChrome: over("accentSoft", "chrome"),
    accentSoftOnOverlay: over("accentSoft", "overlayBg"),
    addBgOnCanvas: over("addBg", "canvas"),
    addHiOnCanvas: over("addHi", "canvas"),
    addBadgeOnChrome: over("addBadgeBg", "chrome"),
    delBgOnCanvas: over("delBg", "canvas"),
    delHiOnCanvas: over("delHi", "canvas"),
    delBadgeOnChrome: over("delBadgeBg", "chrome"),
    modBadgeOnChrome: over("modBadgeBg", "chrome"),
    warnBgOnCanvas: over("warnBg", "canvas"),
    successBgOnCanvas: over("successBg", "canvas"),
    infoBgOnCanvas: over("infoBg", "canvas"),
    dangerBgOnCanvas: over("dangerBg", "canvas"),
    diffCanvas: solid("diffCanvas"),
    diffGutter: solid("diffGutter"),
    diffAddedLineOnCanvas: over("diffAddedLine", "diffCanvas"),
    diffDeletedLineOnCanvas: over("diffDeletedLine", "diffCanvas"),
    diffHunkBg: solid("diffHunkBg"),
    diffPlaceholder: solid("diffPlaceholder"),
    tooltipBg: solid("tooltipBg"),
    tooltipChipBg: solid("tooltipChipBg"),
    statusAddedOnCanvas: over("statusAddedBg", "canvas"),
    statusModifiedOnCanvas: over("statusModifiedBg", "canvas"),
    statusDeletedOnCanvas: over("statusDeletedBg", "canvas"),
    statusConflictOnCanvas: over("statusConflictBg", "canvas"),
    graphRefHeadBg: solid("graphRefHeadBg"),
    repoTabActiveBgOnToolbar: over("repoTabActiveBg", "toolbarBg"),
  };
}

const TEXT_PAIRS = [
  ["accent", ["range"]],
  ["ink3", ["gutter"]],
  ["pathInk", ["canvas", "chrome", "selectedOnChrome"]],
  ["ink", ["canvas", "chrome", "surface", "surfaceElevated", "pillBg", "overlayBg", "selectedOnChrome", "selectedOnCanvas", "selectedSoftOnOverlay"]],
  ["ink2", ["canvas", "chrome", "surface", "surfaceElevated", "pillBg", "overlayBg", "selectedOnChrome", "selectedOnCanvas", "selectedSoftOnOverlay"]],
  ["ink3", ["canvas", "chrome", "surface", "surfaceElevated", "pillBg", "overlayBg", "selectedOnChrome", "selectedOnCanvas", "selectedSoftOnOverlay"]],
  ["accent", ["canvas", "chrome", "surface", "overlayBg", "selectedOnChrome", "selectedSoftOnOverlay", "accentSoftOnChrome", "accentSoftOnOverlay"]],
  ["addInk", ["canvas", "chrome", "selectedOnChrome", "addBgOnCanvas", "addBadgeOnChrome"]],
  ["delInk", ["canvas", "chrome", "surface", "selectedOnChrome", "delBgOnCanvas", "delBadgeOnChrome", "dangerBgOnCanvas"]],
  ["modInk", ["canvas", "chrome", "selectedOnChrome", "modBadgeOnChrome"]],
  ["warnInk", ["canvas", "chrome", "warnBgOnCanvas"]],
  ["successInk", ["canvas", "chrome", "successBgOnCanvas"]],
  ["infoInk", ["canvas", "chrome", "infoBgOnCanvas"]],
  ["dangerInk", ["canvas", "chrome", "dangerBgOnCanvas"]],
  ["dotAccent", ["chrome", "canvas"]],
  ["ctaInk", ["ctaBg", "ctaHover", "ctaActive"]],
  ["ctaSoftInk", ["ctaSoftBg", "ctaSoftHover", "ctaSoftActive"]],
  ["reviewCtaInk", ["reviewCtaBg", "reviewCtaHover", "reviewCtaActive"]],
  ["controlSelectedInk", ["controlSelectedBg"]],
  ["ink", ["commitCardBg", "commitInputBg", "clusterBg", "clusterSubtleBg", "secondaryBtnBg", "secondaryBtnHover"]],
  ["ink2", ["commitCardBg", "commitInputBg", "clusterBg", "clusterSubtleBg", "secondaryBtnBg", "secondaryBtnHover"]],
  ["ink3", ["commitCardBg", "commitInputBg", "clusterBg", "clusterSubtleBg"]],
  ["cbInk", ["cbBg"]],
  ["synKw", ["canvas"]],
  ["synTy", ["canvas"]],
  ["synFn", ["canvas"]],
  ["synStr", ["canvas"]],
  ["synCmt", ["canvas", "addHiOnCanvas", "delHiOnCanvas"]],
  ["synPun", ["canvas", "addHiOnCanvas", "delHiOnCanvas"]],
  ["ink", ["windowBg", "sidebarBg", "contentBg", "toolbarBg", "diffCanvas", "diffGutter", "diffAddedLineOnCanvas", "diffDeletedLineOnCanvas", "diffHunkBg", "diffPlaceholder"]],
  ["ink2", ["windowBg", "sidebarBg", "contentBg", "toolbarBg", "subToolbarBg", "historyBg", "diffCanvas", "diffGutter", "diffHunkBg"]],
  ["ink3", ["windowBg", "sidebarBg", "contentBg", "toolbarBg", "subToolbarBg", "historyBg", "diffCanvas", "diffGutter", "diffHunkBg", "diffPlaceholder"]],
  ["ink", ["subToolbarBg", "historyBg"]],
  ["repoTabActiveInk", ["repoTabActiveBgOnToolbar"]],
  ["diffInk", ["diffCanvas", "diffAddedLineOnCanvas", "diffDeletedLineOnCanvas"]],
  ["diffLineNumber", ["diffGutter", "diffCanvas"]],
  ["diffLineNumberAdded", ["diffGutter", "diffAddedLineOnCanvas"]],
  ["diffLineNumberDeleted", ["diffGutter", "diffDeletedLineOnCanvas"]],
  ["diffAddedInk", ["diffAddedLineOnCanvas", "diffCanvas"]],
  ["diffDeletedInk", ["diffDeletedLineOnCanvas", "diffCanvas"]],
  ["diffHunkInk", ["diffHunkBg"]],
  ["tooltipInk", ["tooltipBg"]],
  ["tooltipChipInk", ["tooltipChipBg"]],
  ["statusAddedInk", ["statusAddedOnCanvas", "canvas", "chrome", "selectedOnChrome"]],
  ["statusModifiedInk", ["statusModifiedOnCanvas", "canvas", "chrome", "selectedOnChrome"]],
  ["statusDeletedInk", ["statusDeletedOnCanvas", "canvas", "chrome", "selectedOnChrome"]],
  ["statusConflictInk", ["statusConflictOnCanvas", "canvas", "chrome", "selectedOnChrome"]],
  ["graphRefHeadInk", ["graphRefHeadBg"]],
];

const UI_BOUNDARY_PAIRS = [
  ["controlBorder", ["canvas", "chrome", "surface", "overlayBg"]],
  ["cbBorder", ["canvas", "chrome", "surface", "selectedOnChrome"]],
  ["focusRing", ["canvas", "chrome", "surface", "surfaceElevated", "overlayBg", "selectedOnChrome", "selectedSoftOnOverlay"]],
  ["accentBorder", ["canvas", "chrome", "overlayBg", "selectedOnChrome"]],
  ["graphLane1", ["chrome"]],
  ["graphLane2", ["chrome"]],
  ["graphLane3", ["chrome"]],
  ["graphLane4", ["chrome"]],
  ["diffAddedIndicator", ["diffAddedLineOnCanvas"]],
  ["diffDeletedIndicator", ["diffDeletedLineOnCanvas"]],
];

describe("主题预设 Token 完整性", () => {
  it("三套主题提供一致的语义颜色定义", () => {
    const expected = Object.keys(white).sort();
    assert.deepEqual(Object.keys(paper).sort(), expected);
    assert.deepEqual(Object.keys(obsidian).sort(), expected);
    for (const [themeName, tokens] of Object.entries({ white, paper, obsidian })) {
      for (const key of expected) {
        assert.equal(typeof tokens[key], "string", `${themeName}.${key} 应为颜色字符串`);
        assert.ok(tokens[key].length > 0, `${themeName}.${key} 不能为空`);
        if (!key.includes("Shadow")) parseColor(tokens[key]);
      }
    }
  });
});

for (const [themeName, tokens] of Object.entries({ white, paper, obsidian })) {
  describe(`WCAG 2.2 主题对比度校验 (${themeName})`, () => {
    const surfaces = buildSurfaces(tokens);

    it("所有正文与语义文本令牌满足 >= 4.5:1 对比度", () => {
      const failures = [];
      for (const [fgKey, bgKeys] of TEXT_PAIRS) {
        const rawFg = parseColor(tokens[fgKey]);
        for (const bgKey of bgKeys) {
          const bg = surfaces[bgKey];
          const fg = composite(rawFg, bg);
          const ratio = contrastRatio(fg, bg);
          if (ratio < 4.5) {
            failures.push(`${themeName}.${fgKey} on ${bgKey}: ${ratio.toFixed(2)}:1 (< 4.5:1)`);
          }
        }
      }
      assert.deepEqual(failures, []);
    });

    it("所有交互控件边界、焦点轮廓与图谱色满足 >= 3.0:1 非文本对比度", () => {
      const failures = [];
      for (const [fgKey, bgKeys] of UI_BOUNDARY_PAIRS) {
        const rawFg = parseColor(tokens[fgKey]);
        for (const bgKey of bgKeys) {
          const bg = surfaces[bgKey];
          const fg = composite(rawFg, bg);
          const ratio = contrastRatio(fg, bg);
          if (ratio < 3.0) {
            failures.push(`${themeName}.${fgKey} on ${bgKey}: ${ratio.toFixed(2)}:1 (< 3.0:1)`);
          }
        }
      }
      assert.deepEqual(failures, []);
    });
  });
}
