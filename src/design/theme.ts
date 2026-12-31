import { OffscreenCanvas, setTheme, colorScheme, fontScale, platform, signal } from "nsh";
import { Scrollbar } from "nsh/base";
import { motionTokens } from "./motion";
import { themes, type Palette, type ThemeId } from "./palettes";
import { codeFontFeatures, monoFontFamily, registeredFonts, uiFontFamily } from "./fonts";

export { codeFontFeatures, motionTokens, registeredFonts, themes, type Palette, type ThemeId };

/** 可供设置界面展示的主题顺序（黑白极简双主题）。 */
export const themeOrder: readonly ThemeId[] = ["white", "dark"];
export const themeModes: Record<ThemeId, "light" | "dark"> = {
  white: "light",
  dark: "dark",
};

const activeTheme = signal<ThemeId>("white");

export const activeThemeId = () => activeTheme();

function nativeTokens(t: Palette) {
  return {
    "font-sans": uiFontFamily,
    "font-mono": monoFontFamily,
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

export const diffFontRange = {
  min: 11,
  max: 20,
  default: 13,
  step: 1,
} as const;

export function clampDiffFontSize(size: number): number {
  if (!Number.isFinite(size)) return diffFontRange.default;
  return Math.max(diffFontRange.min, Math.min(diffFontRange.max, Math.round(size)));
}

/** Diff 代码行高：默认 13px 对应 23px，字号变化时按整数像素同步扩展，确保左右面板与虚拟列表对齐。 */
export function diffLineHeightFor(codeSize: number = diffFontRange.default): number {
  const size = clampDiffFontSize(codeSize);
  if (size === diffFontRange.default) return 23;
  return Math.max(size + 10, Math.round(size * 1.72));
}

/** Diff 行号比代码小 1px（不低于 11px），并与代码共享同一行高。 */
export function diffLineNumberSizeFor(codeSize: number = diffFontRange.default): number {
  return Math.max(11, clampDiffFontSize(codeSize) - 1);
}

export const dim = {
  readerInset: 8,
  readerRadius: 9,
  bar: 56,
  subbar: 40,
  foot: 28,
  navSidebar: 204,
  navSidebarCollapsed: 52,
  left: 260,
  log: 248,
  minTarget: 24,
  control: 28,
  radius: 6,
  radiusSm: 4,
  radiusSkeleton: 4,
  radiusXs: 5,
  radiusMd: 8,
  radiusLg: 10,
  radiusOverlay: 10,
  radiusDialog: 12,
  pad: 16,
  pageGutter: 20,
  dialogPad: 22,
  barInset: 12,
  overlayMargin: 16,
  code: diffFontRange.default,
  line: diffLineHeightFor(diffFontRange.default),
  row: 32,
};

// 统一控件高度、图标尺寸与圆角阶梯令牌，收口顶栏、侧栏、Diff 工具栏与提交区规格。
export const controlHeight = {
  xs: 24,
  sm: 26,
  md: 28,
  lg: 32,
} as const;

export const iconSize = {
  xs: 12,
  sm: 14,
  md: 16,
} as const;

export const diffMetrics = {
  headerMinHeight: 44,
  compareBarHeight: 24,
  hunkHeaderMinHeight: 24,
  hunkHeaderExtra: 2,
  statusDotSize: 5,
} as const;

// 按钮密度：高度、左右留白与圆角成组使用，避免在调用处散写尺寸。
export const controlSize = {
  xs: { height: controlHeight.xs, paddingHorizontal: 8, radius: dim.radiusSm },
  dense: { height: controlHeight.xs, paddingHorizontal: 8, radius: dim.radiusXs },
  sm: { height: controlHeight.sm, paddingHorizontal: 10, radius: dim.radius },
  md: { height: controlHeight.md, paddingHorizontal: 10, radius: dim.radius },
  lg: { height: controlHeight.lg, paddingHorizontal: 12, radius: dim.radiusMd },
  item: { height: controlHeight.lg, paddingHorizontal: 10, radius: dim.radius },
} as const;

export const textScale = () => Math.max(1, fontScale());
export const scalePx = (px: number) => Math.round(px * textScale());
export const scaledDiffLineHeight = (codeSize: number = diffFontRange.default) =>
  scalePx(diffLineHeightFor(codeSize));
export const scaledDim = {
  bar: () => scalePx(dim.bar),
  subbar: () => scalePx(dim.subbar),
  foot: () => scalePx(dim.foot),
  line: () => scaledDiffLineHeight(dim.code),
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

// 按钮体系令牌：业务组件只选择语义（main/softMain/subtle/danger/framed/selected），尺寸与状态细节集中在这里。
export const buttonTokens = {
  iconSize: iconSize.sm,
  gap: space.sm,
  badgeGap: space.xs,
  borderWidth: 1,
  minWidth: dim.minTarget,
  toolbarHeight: controlHeight.md,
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
  height: controlHeight.md,
  iconButton: controlHeight.md,
  iconSize: iconSize.sm,
  iconGap: space.xs,
  buttonPadX: space.sm,
  itemGap: 2,
  groupGap: space.md,
  dividerHeight: 14,
  dividerWidth: 1,
  radius: dim.radius,
  countWidth: 38,
} as const;

export const sans = uiFontFamily;
export const display = uiFontFamily;
export const mono = monoFontFamily;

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

// 桌面端统一字号阶梯（原则上不使用低于 11px 的文字）与舒适阅读行宽令牌。
export const typeScale = {
  xs: 11,
  sm: 12,
  body: 13,
  title: 14,
  heading: 16,
} as const;

export const measure = {
  prose: 640,
  compact: 460,
  empty: 340,
} as const;

export type TextRole = "ui" | "body" | "heading";

// Windows 使用原生 DirectWrite/ClearType（auto），macOS 使用灰度平滑（antialiased）。
const platformFontSmoothing = (): "auto" | "antialiased" =>
  platform.os === "macos" ? "antialiased" : "auto";

// 基准行高（单位：逻辑像素）。NSH 的 <Text> 与 <DiffView> 会自动将 fontSize 和 lineHeight 乘以 fontScale()，
// 因此文本样式直接传基准行高，避免双重缩放；仅非文本布局容器（如骨架屏占位行）使用 scaledLeadingFor()。
export const leadingFor = (size: number, role: TextRole = size >= typeScale.heading ? "heading" : "ui") => {
  if (role === "heading") {
    if (size === 16) return 24;
    if (size === 14) return 20;
    return Math.round(size * 1.45);
  }
  if (size <= 12) return 18;
  if (size === 13) return 20;
  if (size === 14) return 20;
  return role === "body" ? Math.round(size * 1.54) : Math.max(Math.round(size * 1.45), Math.ceil(size + 6));
};

export const scaledLeadingFor = (size: number, role?: TextRole) => scalePx(leadingFor(size, role));

// 与正文混排的等宽技术文本默认使用 12px（下限 11px），对齐视觉 x-height。
export const inlineMonoSize = (bodySize: number = typeScale.body) => Math.max(typeScale.xs, Math.round(bodySize - 1));

export interface TypographySpec {
  readonly size: number;
  readonly weight: 400 | 500 | 600;
  readonly lineHeight: number;
  readonly family: "sans" | "mono";
  readonly letterSpacing: number;
  readonly tabular?: boolean;
}

// 统一 Typography Tokens：集中定义全部界面场景的字号、字重、行高与字体特性。
// 层级采用克制的桌面工具比例（11 / 12 / 13 / 14 / 16 / 17 / 18），保证标题、板块、正文与元信息一眼可分。
export const typography = {
  bigNum: { size: 18, weight: 600, lineHeight: 24, family: "sans", letterSpacing: -0.3, tabular: true },
  heroTitle: { size: 17, weight: 600, lineHeight: 24, family: "sans", letterSpacing: -0.22 },
  pageTitle: { size: 16, weight: 600, lineHeight: 22, family: "sans", letterSpacing: -0.18 },
  sectionTitle: { size: 14, weight: 600, lineHeight: 20, family: "sans", letterSpacing: -0.08 },
  navSection: { size: 11, weight: 500, lineHeight: 16, family: "sans", letterSpacing: 0.3 },
  repoAnchor: { size: 13, weight: 600, lineHeight: 18, family: "sans", letterSpacing: -0.05 },
  fileTitle: { size: 13, weight: 500, lineHeight: 20, family: "sans", letterSpacing: 0 },
  prose: { size: 13, weight: 400, lineHeight: 21, family: "sans", letterSpacing: 0 },
  body: { size: 13, weight: 400, lineHeight: 20, family: "sans", letterSpacing: 0 },
  navTab: { size: 13, weight: 500, lineHeight: 20, family: "sans", letterSpacing: 0 },
  button: { size: 13, weight: 500, lineHeight: 20, family: "sans", letterSpacing: 0 },
  fileList: { size: 13, weight: 400, lineHeight: 20, family: "sans", letterSpacing: 0 },
  fileListSelected: { size: 13, weight: 600, lineHeight: 20, family: "sans", letterSpacing: 0 },
  dirName: { size: 12, weight: 500, lineHeight: 18, family: "sans", letterSpacing: 0 },
  input: { size: 13, weight: 400, lineHeight: 20, family: "sans", letterSpacing: 0 },
  caption: { size: 12, weight: 400, lineHeight: 18, family: "sans", letterSpacing: 0 },
  captionStrong: { size: 12, weight: 500, lineHeight: 18, family: "sans", letterSpacing: 0 },
  statusBar: { size: 12, weight: 400, lineHeight: 18, family: "sans", letterSpacing: 0, tabular: true },
  statusBarStrong: { size: 12, weight: 500, lineHeight: 18, family: "sans", letterSpacing: 0, tabular: true },
  badge: { size: 12, weight: 500, lineHeight: 16, family: "sans", letterSpacing: 0, tabular: true },
  micro: { size: 11, weight: 600, lineHeight: 16, family: "sans", letterSpacing: 0.05, tabular: true },
  microMono: { size: 11, weight: 500, lineHeight: 16, family: "mono", letterSpacing: 0, tabular: true },
  shortcut: { size: 12, weight: 400, lineHeight: 16, family: "mono", letterSpacing: 0, tabular: true },
  code: { size: diffFontRange.default, weight: 400, lineHeight: diffLineHeightFor(diffFontRange.default), family: "mono", letterSpacing: 0, tabular: true },
  diffLineNumber: { size: diffLineNumberSizeFor(diffFontRange.default), weight: 400, lineHeight: diffLineHeightFor(diffFontRange.default), family: "mono", letterSpacing: 0, tabular: true },
  mono: { size: 12, weight: 400, lineHeight: 18, family: "mono", letterSpacing: 0, tabular: true },
  monoStrong: { size: 12, weight: 500, lineHeight: 18, family: "mono", letterSpacing: 0, tabular: true },
} as const satisfies Record<string, TypographySpec>;

export type TypographyRole = keyof typeof typography;

export const scaledLineHeight = (role: TypographyRole) => scalePx(typography[role].lineHeight);

export const tabular = { fontVariant: "tabular-nums" as const };

export const font = (size: number = typeScale.body, color = palette().ink, role?: TextRole) => {
  const safeSize = Math.max(typeScale.xs, Math.round(size));
  return {
    fontFamily: sans,
    fontSize: safeSize,
    lineHeight: leadingFor(safeSize, role),
    textAlignVertical: "center" as const,
    fontSmoothing: platformFontSmoothing(),
    letterSpacing: safeSize >= typeScale.heading ? -0.15 : 0,
    color,
  };
};

export const monoFont = (size: number = typeScale.sm, color = palette().ink2, role: "ui" | "body" = "ui") => {
  const safeSize = Math.max(typeScale.xs, Math.round(size));
  return {
    fontFamily: mono,
    fontSize: safeSize,
    lineHeight: leadingFor(safeSize, role),
    textAlignVertical: "center" as const,
    fontSmoothing: platformFontSmoothing(),
    fontVariant: "tabular-nums" as const,
    fontFeatureSettings: codeFontFeatures,
    letterSpacing: 0,
    color,
  };
};

export const textToken = (role: TypographyRole, color = palette().ink) => {
  const spec: TypographySpec = typography[role];
  const isMono = spec.family === "mono";
  // 小字号 UI 文本增加轻柔字距透气，避免中英文混排紧贴成团；深色底面再加轻微光学补偿。
  const uiBreath = !isMono && spec.size <= 13 && spec.letterSpacing === 0 ? 0.12 : 0;
  const darkTrackingBoost =
    themeModes[activeTheme()] === "dark" && spec.size <= 13 && spec.letterSpacing >= 0 ? 0.1 : 0;
  return {
    fontFamily: isMono ? mono : sans,
    fontSize: spec.size,
    lineHeight: spec.lineHeight,
    fontWeight: spec.weight,
    textAlignVertical: "center" as const,
    fontSmoothing: platformFontSmoothing(),
    letterSpacing: spec.letterSpacing + uiBreath + darkTrackingBoost,
    ...(spec.tabular || isMono ? tabular : {}),
    ...(isMono ? { fontFeatureSettings: codeFontFeatures } : {}),
    color,
  };
};

const textWidthCache = new Map<string, number>();
let measureContext: ReturnType<OffscreenCanvas["getContext"]> | undefined;

/** 按当前界面字体、字号与主题度量单行文本宽度，用于与相邻文本协调的宽度约束。 */
export function measureTextWidth(text: string, role: TypographyRole): number {
  if (!text) return 0;
  const spec = typography[role];
  const scale = textScale();
  const isMono = spec.family === "mono";
  const uiBreath = !isMono && spec.size <= 13 && spec.letterSpacing === 0 ? 0.12 : 0;
  const darkTrackingBoost =
    themeModes[activeTheme()] === "dark" && spec.size <= 13 && spec.letterSpacing >= 0 ? 0.1 : 0;
  const spacing = (spec.letterSpacing + uiBreath + darkTrackingBoost) * scale;
  const family = isMono ? mono : sans;
  const size = spec.size * scale;
  const key = `${spec.weight}|${size}|${isMono ? "m" : "s"}|${spacing.toFixed(2)}|${text}`;
  const cached = textWidthCache.get(key);
  if (cached !== undefined) return cached;
  if (!measureContext) measureContext = new OffscreenCanvas(1, 1).getContext("2d");
  measureContext.font = `${spec.weight} ${size}px ${family}`;
  const width = measureContext.measureText(text).width + Math.max(0, spacing) * Array.from(text).length;
  if (textWidthCache.size >= 2048) textWidthCache.clear();
  textWidthCache.set(key, width);
  return width;
}
