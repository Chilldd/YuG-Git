import { setTheme, colorScheme, reduceMotion } from "nsh";
const paper = {
  chrome: "#f4f3ee",
  canvas: "#fcfbfa",
  surface: "#f0efe9",
  pillBg: "#e9e7e0",
  hover: "rgba(28, 26, 23, 0.042)",
  selected: "rgba(28, 26, 23, 0.055)",
  line: "rgba(28, 26, 23, 0.085)",
  lineStrong: "rgba(28, 26, 23, 0.155)",
  lineSoft: "rgba(28, 26, 23, 0.05)",
  ink: "#1a1917",
  ink2: "#4e4c47",
  ink3: "#6f6c64",
  accent: "#9a6b2f",
  accentSoft: "rgba(154, 107, 47, 0.12)",
  ctaBg: "#262522",
  ctaHover: "#171614",
  ctaBorder: "rgba(28, 26, 23, 0.22)",
  ctaHi: "rgba(255, 255, 255, 0.14)",
  ctaInk: "#f8f7f3",
  ctaShadow: "0 1px 2px rgba(28, 26, 23, 0.12)",
  softActBg: "rgba(28, 26, 23, 0.058)",
  softActHover: "rgba(28, 26, 23, 0.105)",
  softActBorder: "rgba(28, 26, 23, 0.12)",
  cbBg: "#e7e5de",
  cbBorder: "rgba(28, 26, 23, 0.22)",
  cbInk: "#1c1b18",
  overlayBg: "#fcfbfa",
  overlayShadow: "0 22px 52px -18px rgba(28, 26, 23, 0.16)",
  addBg: "rgba(53, 122, 78, 0.068)",
  addBar: "rgba(53, 122, 78, 0.36)",
  addHi: "rgba(53, 122, 78, 0.17)",
  addInk: "#2c6f46",
  delBg: "rgba(176, 66, 52, 0.062)",
  delBar: "rgba(176, 66, 52, 0.34)",
  delHi: "rgba(176, 66, 52, 0.16)",
  delInk: "#a83c2e",
  modInk: "#9a6b2f",
  warnBg: "rgba(154, 107, 47, 0.08)",
  warnInk: "#7f5520",
  dotAccent: "#3d8b5c",
  synKw: "#604c8a",
  synTy: "#286c6a",
  synFn: "#8f5e20",
  synStr: "#356c46",
  synCmt: "#737068",
  synPun: "#737068",
};
const obsidian: typeof paper = {
  chrome: "#0d0d0c",
  canvas: "#121210",
  surface: "#171715",
  pillBg: "#1e1e1b",
  hover: "rgba(246, 244, 236, 0.042)",
  selected: "rgba(246, 244, 236, 0.058)",
  line: "rgba(246, 244, 236, 0.075)",
  lineStrong: "rgba(246, 244, 236, 0.14)",
  lineSoft: "rgba(246, 244, 236, 0.042)",
  ink: "#f0eee6",
  ink2: "#b5b2a8",
  ink3: "#8a877e",
  accent: "#cfb27e",
  accentSoft: "rgba(207, 178, 126, 0.13)",
  ctaBg: "#252420",
  ctaHover: "#2f2e29",
  ctaBorder: "rgba(246, 244, 236, 0.14)",
  ctaHi: "rgba(246, 244, 236, 0.095)",
  ctaInk: "#f0eee6",
  ctaShadow: "0 1px 2px rgba(0, 0, 0, 0.45)",
  softActBg: "rgba(246, 244, 236, 0.07)",
  softActHover: "rgba(246, 244, 236, 0.125)",
  softActBorder: "rgba(246, 244, 236, 0.12)",
  cbBg: "#292824",
  cbBorder: "rgba(246, 244, 236, 0.22)",
  cbInk: "#eceae2",
  overlayBg: "#191815",
  overlayShadow: "0 26px 60px -18px rgba(0, 0, 0, 0.78)",
  addBg: "rgba(114, 178, 134, 0.078)",
  addBar: "rgba(114, 178, 134, 0.44)",
  addHi: "rgba(114, 178, 134, 0.22)",
  addInk: "#82be96",
  delBg: "rgba(206, 102, 88, 0.082)",
  delBar: "rgba(206, 102, 88, 0.44)",
  delHi: "rgba(206, 102, 88, 0.22)",
  delInk: "#d9867a",
  modInk: "#cfb27e",
  warnBg: "rgba(207, 178, 126, 0.085)",
  warnInk: "#d9be8d",
  dotAccent: "#82be96",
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
    popover: t.canvas,
    "popover-foreground": t.ink,
  };
}
export function installTheme() {
  setTheme({ cssVars: { light: nativeTokens(paper), dark: nativeTokens(obsidian) } });
}
export const palette = () => (colorScheme() === "dark" ? obsidian : paper);
export const dim = {
  bar: 46,
  foot: 30,
  left: 280,
  log: 248,
  control: 28,
  radius: 6,
  pad: 16,
  code: 13.5,
  line: 24,
  row: 38,
};
export const mono = "JetBrains Mono";
export const ease = "cubic-bezier(0.22, 1, 0.36, 1)" as const;
export function motion(ms = 140, property = "background-color, color, opacity") {
  return {
    transitionProperty: property,
    transitionDuration: reduceMotion() ? 0 : ms,
    transitionTimingFunction: ease,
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
export const border = () => ({ borderWidth: 1, borderColor: palette().lineStrong, borderRadius: dim.radius });
export const font = (size = 13.5, color = palette().ink) => ({
  fontFamily: "Segoe UI Variable Text",
  fontSize: size,
  fontSmoothing: "antialiased" as const,
  letterSpacing: 0.06,
  color,
});
