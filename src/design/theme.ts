import { setTheme, colorScheme, fontScale, signal } from "nsh";
import { Scrollbar } from "nsh/base";
import { motionTokens } from "./motion";
import { themes, type Palette, type ThemeId } from "./palettes";

export { motionTokens, themes, type Palette, type ThemeId };

/** 可供设置界面展示的主题顺序；新增主题时只需在这里登记并补齐调色板。 */
export const themeOrder: readonly ThemeId[] = ["white", "warm", "dark"];
export const themeModes: Record<ThemeId, "light" | "dark"> = {
  white: "light",
  warm: "light",
  dark: "dark",
};

const activeTheme = signal<ThemeId>("white");

export const activeThemeId = () => activeTheme();

function nativeTokens(t: Palette) {
  return {
    background: t.contentBg,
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
    scrollbar: t.scrollbar,
    "scrollbar-hover": t.scrollbarHover,
    "scrollbar-active": t.scrollbarActive,
    "scrollbar-track": t.scrollbarTrack,
  };
}

function installScrollbarTheme(t: Palette) {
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
        backgroundColor: t.scrollbarTrack,
      },
      thumbClass:
        "rounded-full bg-(--scrollbar) hover:bg-(--scrollbar-hover) active:bg-(--scrollbar-active) transition-colors duration-150",
    },
    horizontal: {
      style: {
        position: "absolute",
        left: 3,
        right: 3,
        bottom: 2,
        height: 8,
        padding: 1.5,
        backgroundColor: t.scrollbarTrack,
      },
      thumbClass:
        "rounded-full bg-(--scrollbar) hover:bg-(--scrollbar-hover) active:bg-(--scrollbar-active) transition-colors duration-150",
    },
  });
}

/** 把当前预设同步写入 NSH 主题和原生控件桥接变量，旧外观不再读取 colorScheme 选择调色板。 */
export function applyTheme(id: ThemeId) {
  const next = themes[id];
  const vars = nativeTokens(next);
  setTheme({ cssVars: { light: vars, dark: vars } });
  installScrollbarTheme(next);
  activeTheme.set(id);
}

export function installTheme() {
  applyTheme(colorScheme() === "dark" ? "dark" : "white");
}

export const palette = () => themes[activeTheme()];

export const dim = {
  readerInset: 8,
  readerRadius: 10,
  bar: 46,
  subbar: 48,
  foot: 28,
  left: 280,
  log: 248,
  minTarget: 24,
  control: 28,
  radius: 6,
  radiusSm: 5,
  radiusSkeleton: 4,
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
  line: 22,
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

// 统一间距阶梯：同组控件取小值，跨功能组或面板留白取大值，具体密度继续由 dim/controlSize 控制。
export const space = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  xxl: 24,
} as const;

// 按钮体系令牌：业务组件只选择语义（main/danger/framed/selected），尺寸与状态细节集中在这里。
export const buttonTokens = {
  iconSize: 14,
  gap: space.sm,
  badgeGap: space.xs,
  borderWidth: 1,
  minWidth: dim.minTarget,
  toolbarHeight: dim.control,
  groupGap: space.xs,
  weight: {
    primary: 500,
    secondary: 400,
    selected: 500,
    emphasis: 600,
  },
} as const;

// 工具栏密度规范：统一高度、图标、间距与分隔线，避免各组控件叠加出不同的实际间距。
export const toolbarTokens = {
  height: dim.control,
  iconButton: dim.control,
  iconSize: 14,
  iconGap: space.xs,
  buttonPadX: space.sm,
  itemGap: 2,
  groupGap: space.md,
  dividerHeight: space.xl,
  dividerWidth: 1,
  radius: dim.radius,
  countWidth: 36,
} as const;

export const sans = '"Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif';
export const display = '"Segoe UI Variable Display", "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif';
export const mono = '"JetBrains Mono", "Cascadia Code", "Consolas", "DejaVu Sans Mono", monospace';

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
// 桌面端紧凑字号阶梯（1px 步进为主）与舒适阅读行宽令牌。
export const typeScale = {
  xs: 11,
  sm: 12,
  body: 13,
  title: 14,
  heading: 16,
  display: 20,
} as const;

export const measure = {
  prose: 640,
  compact: 460,
  empty: 340,
} as const;

export type TextRole = "ui" | "body" | "heading";

// 行高按场景分档并跟随系统字号缩放：单行控件至少留出 4px 下伸笔画余量，多行正文更透气，标题适度收紧。
export const leadingFor = (size: number, role: TextRole = size >= typeScale.heading ? "heading" : "ui") => {
  const base =
    role === "heading"
      ? Math.round(size * 1.25)
      : role === "body"
        ? Math.round(size * 1.5)
        : Math.max(Math.round(size * 1.35), Math.ceil(size + 4));
  return scalePx(base);
};

// 等宽字体视觉 x-height 偏大，与正文同级混排时默认缩小 1px 对齐视觉大小。
export const inlineMonoSize = (bodySize: number = typeScale.body) => Math.max(typeScale.xs, bodySize - 1);

export const font = (size: number = typeScale.body, color = palette().ink, role?: TextRole) => ({
  fontFamily: size >= 15 ? display : sans,
  fontSize: size,
  lineHeight: leadingFor(size, role),
  textAlignVertical: "center" as const,
  fontSmoothing: "antialiased" as const,
  letterSpacing: size >= typeScale.heading ? -0.2 : size >= 15 ? -0.15 : size <= 11.5 ? 0.12 : 0.02,
  color,
});
export const monoFont = (size: number = typeScale.sm, color = palette().ink2, role: "ui" | "body" = "ui") => ({
  fontFamily: mono,
  fontSize: size,
  lineHeight: leadingFor(size, role),
  textAlignVertical: "center" as const,
  fontSmoothing: "antialiased" as const,
  fontVariant: "tabular-nums" as const,
  letterSpacing: -0.1,
  color,
});
export const tabular = { fontVariant: "tabular-nums" as const };
