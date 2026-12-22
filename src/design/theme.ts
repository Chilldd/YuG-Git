import { setTheme, colorScheme, fontScale } from "nsh";
import { Scrollbar } from "nsh/base";
import { obsidian, paper, themes, type Palette } from "./palettes";

export { themes, type Palette };

function nativeTokens(t: Palette) {
  return {
    background: t.canvas,
    foreground: t.ink,
    primary: t.ctaBg,
    "primary-foreground": t.ctaInk,
    muted: t.surface,
    "muted-foreground": t.ink3,
    border: t.line,
    input: t.controlBorder,
    ring: t.focusRing,
    popover: t.overlayBg,
    "popover-foreground": t.ink,
  };
}

export function installTheme() {
  setTheme({ cssVars: { light: nativeTokens(paper), dark: nativeTokens(obsidian) } });
  Scrollbar.setTheme({
    mode: "scrolling",
    motion: {
      idle: motionTokens.scrollbar.idle,
      enter: motionTokens.scrollbar.enter,
      exit: motionTokens.scrollbar.exit,
      entrance: "fade",
    },
    minThumbLength: 36,
    vertical: {
      style: {
        position: "absolute",
        top: 3,
        bottom: 3,
        right: 2,
        width: 8,
        padding: 1.5,
        backgroundColor: "transparent",
      },
      thumbClass: "rounded-full bg-foreground/20 hover:bg-foreground/35 transition-colors duration-150",
    },
    horizontal: {
      style: {
        position: "absolute",
        left: 3,
        right: 3,
        bottom: 2,
        height: 8,
        padding: 1.5,
        backgroundColor: "transparent",
      },
      thumbClass: "rounded-full bg-foreground/20 hover:bg-foreground/35 transition-colors duration-150",
    },
  });
}

export const palette = () => (colorScheme() === "dark" ? obsidian : paper);

export const dim = {
  bar: 46,
  subbar: 44,
  foot: 30,
  left: 280,
  log: 248,
  minTarget: 24,
  control: 28,
  radius: 7,
  radiusSm: 5,
  radiusXs: 6,
  radiusMd: 8,
  radiusLg: 10,
  radiusOverlay: 12,
  radiusDialog: 14,
  pad: 16,
  dialogPad: 22,
  barInset: 14,
  overlayMargin: 16,
  code: 13,
  line: 23,
  row: 38,
};

// 按钮密度：高度、左右留白与圆角成组使用，避免在调用处散写尺寸。
export const controlSize = {
  xs: { height: dim.minTarget, paddingHorizontal: 8, radius: dim.radiusSm },
  dense: { height: dim.minTarget, paddingHorizontal: 8, radius: dim.radiusXs },
  sm: { height: 26, paddingHorizontal: 10, radius: dim.radius },
  md: { height: dim.control, paddingHorizontal: 10, radius: dim.radius },
  lg: { height: 32, paddingHorizontal: 12, radius: dim.radiusMd },
  item: { height: 32, paddingHorizontal: 10, radius: dim.radius },
} as const;

export const textScale = () => Math.max(1, fontScale());
export const scalePx = (px: number) => Math.round(px * textScale());
export const scaledDim = {
  bar: () => scalePx(dim.bar),
  subbar: () => scalePx(dim.subbar),
  foot: () => scalePx(dim.foot),
  line: () => scalePx(dim.line),
  row: () => scalePx(dim.row),
  control: () => scalePx(dim.control),
  minTarget: () => scalePx(dim.minTarget),
};
export const scaledControlHeight = (key: keyof typeof controlSize) =>
  scalePx(controlSize[key].height);

export const sans = '"Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", sans-serif';
export const display = '"Segoe UI Variable Display", "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif';
export const mono = '"JetBrains Mono", "Cascadia Code", "Consolas", monospace';
export const motionTokens = {
  pane: { duration: 210, shift: 6 },
  label: { duration: 140, shift: 4 },
  diff: { duration: 260, stagger: 0.36 },
  list: { duration: 140, shift: 0 },
  reveal: { duration: 170, shift: 5 },
  dialog: { duration: 180 },
  feedback: { row: 90, button: 110, field: 130, icon: 150, popup: 175, popupExit: 110, status: 180 },
  pulse: { busy: 680, status: 900, skeleton: 1500 },
  spin: { refresh: 820 },
  scrollbar: { idle: 900, enter: 120, exit: 260 },
  ease: "cubic-bezier(0.16, 1, 0.3, 1)",
  easeOut: "cubic-bezier(0.16, 1, 0.3, 1)",
  easeIn: "cubic-bezier(0.4, 0, 1, 1)",
  spring: "spring(760, 50)",
  springSnappy: "spring(580, 32)",
  revealSpring: { stiffness: 480, damping: 38, mass: 1 },
} as const;

export const row = { flexDirection: "row", alignItems: "center" } as const;
export const fill = { flex: 1, minWidth: 0, minHeight: 0 } as const;
export const border = (radius = dim.radius) => ({
  borderWidth: 1,
  borderColor: palette().lineStrong,
  borderRadius: radius,
  borderCurve: "continuous" as const,
});
export const focusRingStyle = (offset = 1) => ({
  outlineWidth: 2,
  outlineOffset: offset,
  outlineColor: palette().focusRing,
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
