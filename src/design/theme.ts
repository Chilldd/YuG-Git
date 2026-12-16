import { setTheme, colorScheme, reduceMotion } from "nsh";

const paper = {
  chrome: "#f3f1ec",
  canvas: "#fdfcfa",
  surface: "#eceae3",
  surfaceElevated: "#ffffff",
  pillBg: "#e6e3da",
  hover: "rgba(28, 26, 23, 0.048)",
  selected: "rgba(28, 26, 23, 0.068)",
  selectedSoft: "rgba(154, 107, 47, 0.065)",
  line: "rgba(28, 26, 23, 0.088)",
  lineStrong: "rgba(28, 26, 23, 0.16)",
  lineSoft: "rgba(28, 26, 23, 0.048)",
  ink: "#181715",
  ink2: "#4b4943",
  ink3: "#736f66",
  accent: "#96662a",
  accentSoft: "rgba(150, 102, 42, 0.11)",
  accentBorder: "rgba(150, 102, 42, 0.28)",
  ctaBg: "#242320",
  ctaHover: "#151412",
  ctaActive: "#2e2d29",
  ctaBorder: "rgba(20, 19, 17, 0.32)",
  ctaHi: "rgba(255, 255, 255, 0.16)",
  ctaInk: "#f9f8f4",
  ctaShadow: "0 1px 2px rgba(24, 23, 21, 0.18), 0 2px 6px -1px rgba(24, 23, 21, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.14)",
  ctaActiveShadow: "inset 0 1.5px 3px rgba(0, 0, 0, 0.34), 0 0.5px 1px rgba(24, 23, 21, 0.12)",
  controlShadow: "0 1px 2px rgba(24, 23, 21, 0.05), inset 0 1px 0 rgba(255, 255, 255, 0.65)",
  controlActiveShadow: "inset 0 1.5px 3px rgba(24, 23, 21, 0.14)",
  segmentShadow: "0 1px 2px rgba(24, 23, 21, 0.09), 0 0 0 0.5px rgba(24, 23, 21, 0.06)",
  cardShadow: "0 1px 3px rgba(24, 23, 21, 0.05), 0 1px 1px rgba(24, 23, 21, 0.03)",
  softActBg: "rgba(28, 26, 23, 0.055)",
  softActHover: "rgba(28, 26, 23, 0.1)",
  softActBorder: "rgba(28, 26, 23, 0.12)",
  cbBg: "#242320",
  cbBorder: "rgba(28, 26, 23, 0.26)",
  cbInk: "#f9f8f4",
  overlayBg: "#fdfcfa",
  overlayShadow:
    "0 18px 44px -12px rgba(24, 23, 21, 0.16), 0 6px 16px -4px rgba(24, 23, 21, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.85)",
  dialogShadow:
    "0 28px 64px -16px rgba(24, 23, 21, 0.24), 0 10px 24px -8px rgba(24, 23, 21, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.9)",
  addBg: "rgba(48, 122, 76, 0.072)",
  addBadgeBg: "rgba(48, 122, 76, 0.12)",
  addBar: "rgba(48, 122, 76, 0.42)",
  addHi: "rgba(48, 122, 76, 0.18)",
  addInk: "#286c43",
  delBg: "rgba(176, 62, 48, 0.068)",
  delBadgeBg: "rgba(176, 62, 48, 0.11)",
  delBar: "rgba(176, 62, 48, 0.4)",
  delHi: "rgba(176, 62, 48, 0.17)",
  delInk: "#a6382b",
  modInk: "#96662a",
  modBadgeBg: "rgba(150, 102, 42, 0.12)",
  warnBg: "rgba(150, 102, 42, 0.085)",
  warnBorder: "rgba(150, 102, 42, 0.24)",
  warnInk: "#7a511e",
  dotAccent: "#368556",
  synKw: "#604c8a",
  synTy: "#286c6a",
  synFn: "#8f5e20",
  synStr: "#356c46",
  synCmt: "#737068",
  synPun: "#737068",
};

const obsidian: typeof paper = {
  chrome: "#0e0e0d",
  canvas: "#141412",
  surface: "#1a1917",
  surfaceElevated: "#22211e",
  pillBg: "#22211e",
  hover: "rgba(246, 244, 236, 0.05)",
  selected: "rgba(246, 244, 236, 0.072)",
  selectedSoft: "rgba(210, 180, 128, 0.08)",
  line: "rgba(246, 244, 236, 0.082)",
  lineStrong: "rgba(246, 244, 236, 0.15)",
  lineSoft: "rgba(246, 244, 236, 0.045)",
  ink: "#f2f0e8",
  ink2: "#b8b4aa",
  ink3: "#9c978d",
  accent: "#d2b480",
  accentSoft: "rgba(210, 180, 128, 0.13)",
  accentBorder: "rgba(210, 180, 128, 0.3)",
  ctaBg: "#2c2a25",
  ctaHover: "#36342e",
  ctaActive: "#252420",
  ctaBorder: "rgba(246, 244, 236, 0.16)",
  ctaHi: "rgba(246, 244, 236, 0.11)",
  ctaInk: "#f4f2ea",
  ctaShadow: "0 1px 2px rgba(0, 0, 0, 0.5), 0 2px 8px -2px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(246, 244, 236, 0.11)",
  ctaActiveShadow: "inset 0 1.5px 3.5px rgba(0, 0, 0, 0.6), 0 0.5px 1px rgba(0, 0, 0, 0.35)",
  controlShadow: "0 1px 2px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(246, 244, 236, 0.06)",
  controlActiveShadow: "inset 0 1.5px 3px rgba(0, 0, 0, 0.48)",
  segmentShadow: "0 1px 3px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(246, 244, 236, 0.08)",
  cardShadow: "0 2px 6px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(246, 244, 236, 0.05)",
  softActBg: "rgba(246, 244, 236, 0.07)",
  softActHover: "rgba(246, 244, 236, 0.125)",
  softActBorder: "rgba(246, 244, 236, 0.12)",
  cbBg: "#d2b480",
  cbBorder: "rgba(246, 244, 236, 0.24)",
  cbInk: "#141412",
  overlayBg: "#1b1a17",
  overlayShadow:
    "0 24px 56px -14px rgba(0, 0, 0, 0.72), 0 8px 20px -6px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(246, 244, 236, 0.08)",
  dialogShadow:
    "0 32px 72px -16px rgba(0, 0, 0, 0.82), 0 12px 28px -8px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(246, 244, 236, 0.09)",
  addBg: "rgba(114, 182, 136, 0.085)",
  addBadgeBg: "rgba(114, 182, 136, 0.15)",
  addBar: "rgba(114, 182, 136, 0.48)",
  addHi: "rgba(114, 182, 136, 0.23)",
  addInk: "#82c297",
  delBg: "rgba(210, 104, 90, 0.088)",
  delBadgeBg: "rgba(210, 104, 90, 0.15)",
  delBar: "rgba(210, 104, 90, 0.48)",
  delHi: "rgba(210, 104, 90, 0.23)",
  delInk: "#df887c",
  modInk: "#d2b480",
  modBadgeBg: "rgba(210, 180, 128, 0.15)",
  warnBg: "rgba(210, 180, 128, 0.09)",
  warnBorder: "rgba(210, 180, 128, 0.25)",
  warnInk: "#dec392",
  dotAccent: "#82c297",
  synKw: "#b6a8d9",
  synTy: "#84bab2",
  synFn: "#dfc48e",
  synStr: "#8fb897",
  synCmt: "#827f76",
  synPun: "#8a877e",
};

function nativeTokens(t: typeof paper) {
  return {
    background: t.canvas,
    foreground: t.ink,
    primary: t.ctaBg,
    "primary-foreground": t.ctaInk,
    muted: t.surface,
    "muted-foreground": t.ink3,
    border: t.line,
    input: t.lineStrong,
    ring: t.accent,
    popover: t.overlayBg,
    "popover-foreground": t.ink,
  };
}

export function installTheme() {
  setTheme({ cssVars: { light: nativeTokens(paper), dark: nativeTokens(obsidian) } });
}

export const palette = () => (colorScheme() === "dark" ? obsidian : paper);

export const dim = {
  bar: 46,
  subbar: 44,
  foot: 30,
  left: 280,
  log: 248,
  control: 28,
  radius: 7,
  radiusSm: 5,
  radiusLg: 10,
  radiusOverlay: 12,
  pad: 16,
  code: 13,
  line: 23,
  row: 38,
};

export const sans = '"Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", sans-serif';
export const display = '"Segoe UI Variable Display", "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif';
export const mono = '"JetBrains Mono", "Cascadia Code", "Consolas", monospace';
export const ease = "cubic-bezier(0.22, 1, 0.36, 1)" as const;
export const springEase = "spring(380, 32)" as const;
export const springSnappy = "spring(520, 38)" as const;

export const motionTokens = {
  instant: 120,
  fast: 160,
  base: 240,
  slow: 280,
  shiftPane: 8,
  shiftLabel: 4,
  ease,
  spring: springEase,
  springSnappy,
} as const;

export function motion(ms = 160, property = "background-color, color, border-color, opacity, transform") {
  return {
    transitionProperty: property,
    transitionDuration: reduceMotion() ? 0 : ms,
    transitionTimingFunction: ease,
  };
}

export function springMotion(property = "all", snappy = false) {
  return reduceMotion()
    ? {}
    : {
        transitionProperty: property,
        transitionTimingFunction: snappy ? springSnappy : springEase,
      };
}

export const pulse = (duration = 1800) =>
  reduceMotion()
    ? {}
    : {
        animationName: "pulse" as const,
        animationDuration: duration,
        animationIterationCount: "infinite" as const,
      };

export const row = { flexDirection: "row", alignItems: "center" } as const;
export const fill = { flex: 1, minWidth: 0, minHeight: 0 } as const;
export const border = (radius = dim.radius) => ({
  borderWidth: 1,
  borderColor: palette().lineStrong,
  borderRadius: radius,
  borderCurve: "continuous" as const,
});
export const font = (size = 13, color = palette().ink) => ({
  fontFamily: size >= 15 ? display : sans,
  fontSize: size,
  lineHeight: Math.round(size * 1.3),
  textAlignVertical: "center" as const,
  fontSmoothing: "antialiased" as const,
  letterSpacing: size >= 15 ? -0.15 : size <= 11.5 ? 0.12 : 0.02,
  color,
});
export const monoFont = (size = 12, color = palette().ink2) => ({
  fontFamily: mono,
  fontSize: size,
  lineHeight: Math.round(size * 1.3),
  textAlignVertical: "center" as const,
  fontSmoothing: "antialiased" as const,
  fontVariant: "tabular-nums" as const,
  letterSpacing: -0.1,
  color,
});
export const tabular = { fontVariant: "tabular-nums" as const };
