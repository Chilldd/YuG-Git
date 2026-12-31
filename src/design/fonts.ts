// 集中注册与导出应用字体栈，禁止在业务组件中各自声明字体族。
// 字体策略：
// - Windows / macOS UI 文本优先使用系统原生经像素级微调（ClearType / CoreText Hinting）的字体，
//   避免无 hinting 的超大字面率 CJK 可变字体在 12-13px 小字号下发糊、粘连成团；
// - Linux 等缺少系统中文 UI 字体环境自动回退到随包注册的 Inter + Source Han Sans SC VF；
// - 代码与 Diff 英文符号使用随包打包的 JetBrains Mono NL（关闭连字），中文回退同样优先系统原生清晰中文字体。
import { platform } from "nsh";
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

const uiLatinBundled = quoteFamily(interRegular || interMedium || interSemiBold || "Inter");
const uiCjkBundled = quoteFamily(sourceHanSansSC || "Source Han Sans SC VF");
const monoPrimary = quoteFamily(
  jetbrainsNLRegular || jetbrainsNLMedium || jetbrainsNLSemiBold || jetbrainsNLItalic || "JetBrains Mono NL",
);

const emojiFallbacks = ['"Segoe UI Emoji"', '"Apple Color Emoji"', '"Noto Color Emoji"'] as const;

export const registeredFonts = {
  inter: [interRegular, interMedium, interSemiBold] as const,
  sourceHanSansSC: [sourceHanSansSC] as const,
  jetbrainsMonoNL: [jetbrainsNLRegular, jetbrainsNLMedium, jetbrainsNLSemiBold, jetbrainsNLItalic] as const,
};

const nativeUiFamilies: readonly string[] =
  platform.os === "windows"
    ? ['"Segoe UI Variable Text"', '"Segoe UI"', '"Microsoft YaHei UI"', '"Microsoft YaHei"', uiLatinBundled, uiCjkBundled]
    : platform.os === "macos"
      ? ['"-apple-system"', '"SF Pro Text"', '"PingFang SC"', '"Hiragino Sans GB"', uiLatinBundled, uiCjkBundled]
      : [uiLatinBundled, '"Noto Sans SC"', '"Source Han Sans SC"', uiCjkBundled, '"PingFang SC"', '"Microsoft YaHei UI"'];

const nativeCjkForMono: readonly string[] =
  platform.os === "windows"
    ? ['"Microsoft YaHei UI"', '"Microsoft YaHei"', '"Noto Sans SC"', uiCjkBundled]
    : platform.os === "macos"
      ? ['"PingFang SC"', '"Hiragino Sans GB"', '"Noto Sans SC"', uiCjkBundled]
      : ['"Noto Sans SC"', '"Source Han Sans SC"', uiCjkBundled, '"Microsoft YaHei UI"'];

export const uiFontFamily = buildFontStack([
  ...nativeUiFamilies,
  ...emojiFallbacks,
  "sans-serif",
]);

export const monoFontFamily = buildFontStack([
  monoPrimary,
  ...nativeCjkForMono,
  '"JetBrains Mono NL"',
  '"JetBrains Mono"',
  '"Cascadia Mono"',
  '"Consolas"',
  ...emojiFallbacks,
  "monospace",
]);

/** 代码与技术文本默认关闭编程连字，避免改变 == / != / <= / >= / => 等源码符号形态。 */
export const codeFontFeatures = "'liga' off, 'calt' off";
