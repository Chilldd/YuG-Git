// 集中注册与导出应用字体栈，禁止在业务组件中各自声明字体族。
// 全部随应用打包字体均采用 SIL Open Font License 1.1，由 NSH 原生引擎在首帧前单次注册：
// - 英文 UI：Inter（Regular 400 / Medium 500 / SemiBold 600，WOFF2）
// - 中文 UI 与代码中文回退：Source Han Sans SC VF（思源黑体 SC 可变字体，WOFF2，连续覆盖 400/500/600）
// - 代码与 Diff：JetBrains Mono NL（无编程连字版，含 Regular/Medium/SemiBold/Italic，避免伪粗体与伪斜体）
// - Emoji：使用各平台系统 Emoji 字体
import interRegular from "../../assets/fonts/Inter-Regular.woff2";
import interMedium from "../../assets/fonts/Inter-Medium.woff2";
import interSemiBold from "../../assets/fonts/Inter-SemiBold.woff2";
import sourceHanSansSC from "../../assets/fonts/SourceHanSansSC-VF.woff2";
import jetbrainsNLRegular from "../../assets/fonts/JetBrainsMonoNL-Regular.ttf";
import jetbrainsNLMedium from "../../assets/fonts/JetBrainsMonoNL-Medium.ttf";
import jetbrainsNLSemiBold from "../../assets/fonts/JetBrainsMonoNL-SemiBold.ttf";
import jetbrainsNLItalic from "../../assets/fonts/JetBrainsMonoNL-Italic.ttf";

function quoteFamily(name: string): string {
  const clean = name.trim();
  if (!clean) return "";
  return clean.includes(" ") ? `"${clean}"` : clean;
}

function buildFontStack(families: readonly string[]): string {
  return families
    .filter((value, index, list) => !!value && list.indexOf(value) === index)
    .join(", ");
}

const uiLatinPrimary = quoteFamily(interRegular || interMedium || interSemiBold || "Inter");
const uiCjkPrimary = quoteFamily(sourceHanSansSC || "Source Han Sans SC VF");
const monoPrimary = quoteFamily(
  jetbrainsNLRegular || jetbrainsNLMedium || jetbrainsNLSemiBold || jetbrainsNLItalic || "JetBrains Mono NL",
);

const emojiFallbacks = ['"Segoe UI Emoji"', '"Apple Color Emoji"', '"Noto Color Emoji"'] as const;

export const registeredFonts = {
  inter: [interRegular, interMedium, interSemiBold] as const,
  sourceHanSansSC: [sourceHanSansSC] as const,
  jetbrainsMonoNL: [jetbrainsNLRegular, jetbrainsNLMedium, jetbrainsNLSemiBold, jetbrainsNLItalic] as const,
};

export const uiFontFamily = buildFontStack([
  uiLatinPrimary,
  uiCjkPrimary,
  '"Source Han Sans SC"',
  '"Noto Sans SC"',
  '"PingFang SC"',
  '"Microsoft YaHei UI"',
  ...emojiFallbacks,
  "sans-serif",
]);

export const monoFontFamily = buildFontStack([
  monoPrimary,
  uiCjkPrimary,
  '"JetBrains Mono NL"',
  '"JetBrains Mono"',
  '"Cascadia Mono"',
  '"Consolas"',
  '"Source Han Sans SC"',
  '"Noto Sans SC"',
  '"Microsoft YaHei UI"',
  ...emojiFallbacks,
  "monospace",
]);

/** 代码与技术文本默认关闭编程连字，避免改变 == / != / <= / >= / => 等源码符号形态。 */
export const codeFontFeatures = "'liga' off, 'calt' off";
