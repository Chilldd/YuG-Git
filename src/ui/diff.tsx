import { computed, Text, View, type JSX, type Point, type Size, type ViewStyle } from "nsh";
import { DiffView, type DiffDecoration, type DiffHunkBounds, type DiffSeparator, type DiffStats, type DiffViewRef } from "nsh/base";
import {
  clampDiffFontSize,
  codeFontFeatures,
  diffFontRange,
  diffLineHeightFor,
  diffLineNumberSizeFor,
  fill,
  measure,
  mono,
  palette as c,
  row,
  tabular,
  textToken,
} from "../design/theme";
import { Banner } from "./feedback";
import { CodeDiffSkeleton } from "./skeleton";

export function CodeDiffView(p: {
  patch: string;
  language?: string;
  layout?: "split" | "unified";
  softWrap?: boolean;
  fontSize?: number;
  decorations?: DiffDecoration[];
  diffRef?: (ref: DiffViewRef) => void;
  onStatsChange?: (stats: DiffStats) => void;
  onScroll?: (event: { offset: Point; contentSize: Size; size: Size }) => void;
  onHunkBoundsChange?: (hunkBounds: DiffHunkBounds[]) => void;
  renderSeparator?: (sep: DiffSeparator) => JSX.Element;
  style?: ViewStyle;
}) {
  const codeSize = () => clampDiffFontSize(p.fontSize ?? diffFontRange.default);
  const lineHeight = () => diffLineHeightFor(codeSize());
  const lineNumberSize = () => diffLineNumberSizeFor(codeSize());
  const isSplit = () => p.layout === "split";
  return (
    <DiffView
      ref={p.diffRef}
      style={{ ...fill, ...p.style }}
      patch={p.patch}
      language={p.language}
      layout={p.layout ?? "unified"}
      softWrap={p.softWrap ?? false}
      decorations={p.decorations}
      indicators="classic"
      fontFamily={mono}
      fontSize={codeSize()}
      lineHeight={lineHeight()}
      onStatsChange={p.onStatsChange ? (e) => p.onStatsChange!(e.stats) : undefined}
      onScroll={p.onScroll}
      onHunkBoundsChange={p.onHunkBoundsChange ? (e) => p.onHunkBoundsChange!(e.hunkBounds) : undefined}
      renderSeparator={p.renderSeparator}
      styles={{
        side: {
          color: c().diffInk,
          backgroundColor: c().diffCanvas,
          ...(isSplit()
            ? {
                backgroundImage: `linear-gradient(to left, ${c().diffSplitDivider} 0px, ${c().diffSplitDivider} 1px, transparent 1px)`,
              }
            : {}),
          fontFeatureSettings: codeFontFeatures,
        },
        gutter: {
          backgroundColor: c().diffGutter,
          backgroundImage: isSplit()
            ? `linear-gradient(to right, ${c().diffSplitDivider} 0px, ${c().diffSplitDivider} 1px, transparent 1px), linear-gradient(to left, ${c().diffGutterBorder} 0px, ${c().diffGutterBorder} 1px, transparent 1px)`
            : `linear-gradient(to left, ${c().diffGutterBorder} 0px, ${c().diffGutterBorder} 1px, transparent 1px)`,
          paddingLeft: 8,
          paddingRight: 8,
        },
        lineNumber: {
          color: c().diffLineNumber,
          fontSize: lineNumberSize(),
          lineHeight: lineHeight(),
          ...tabular,
          fontFeatureSettings: codeFontFeatures,
        },
        lineNumberAdded: { color: c().diffLineNumberAdded },
        lineNumberDeleted: { color: c().diffLineNumberDeleted },
        content: {
          paddingHorizontal: 12,
          fontFeatureSettings: codeFontFeatures,
        },
        lineAdded: { backgroundColor: c().diffAddedLine },
        lineDeleted: { backgroundColor: c().diffDeletedLine },
        wordAdded: { backgroundColor: c().diffAddedWord, borderRadius: 3 },
        wordDeleted: { backgroundColor: c().diffDeletedWord, borderRadius: 3 },
        indicatorAdded: { color: c().diffAddedIndicator },
        indicatorDeleted: { color: c().diffDeletedIndicator },
        separator: { color: c().diffHunkInk, backgroundColor: c().diffHunkBg },
        lineSelected: { backgroundColor: c().diffSelected },
        filler: {
          backgroundColor: c().diffPlaceholder,
          backgroundImage: `repeating-linear-gradient(-45deg, transparent 0px, transparent 4px, ${c().diffPlaceholderStripe} 4px, ${c().diffPlaceholderStripe} 5.5px)`,
        },
      }}
    />
  );
}

export type DiffPreviewState =
  | { kind: "loading" }
  | { kind: "idle" }
  | { kind: "error"; title: string; detail?: string; action?: JSX.Element }
  | { kind: "nonText"; text: string }
  | {
      kind: "patch";
      text: string;
      truncated: boolean;
      truncatedMessage?: string;
      truncatedAction?: JSX.Element;
    }
  | { kind: "empty"; title: string; detail?: string; action?: JSX.Element };

// 差异预览 128 KiB 截断提示，供完整差异视图与暂存箱预览共用。
export function DiffTruncatedNotice(p: { message?: string; action?: JSX.Element }) {
  return (
    <Banner style={{ ...row, gap: 10 }}>
      <Text style={{ ...fill, ...textToken("caption", c().warnInk) }}>
        {p.message ?? "差异过长，仅显示前 128 KiB，统计仅包含预览部分"}
      </Text>
      {p.action ?? null}
    </Banner>
  );
}

// 纯展示的差异预览状态壳层：统一承接加载、错误、非文本、截断横幅与补丁视图。
export function DiffPreview(p: {
  state: () => DiffPreviewState;
  language?: () => string | undefined;
  layout?: () => "split" | "unified";
  softWrap?: () => boolean;
  codeFontSize?: () => number;
  onStatsChange?: (stats: DiffStats) => void;
  header?: () => JSX.Element | null;
  style?: ViewStyle;
}) {
  const preview = computed(() => p.state());
  const kind = () => preview().kind;
  const isError = () => kind() === "error";
  const title = () => {
    const state = preview();
    if (state.kind === "nonText") return state.text || "无文本差异可预览";
    if (state.kind === "error" || state.kind === "empty") return state.title;
    return "";
  };
  const detail = () => {
    const state = preview();
    return state.kind === "error" || state.kind === "empty" ? state.detail : undefined;
  };
  const action = () => {
    const state = preview();
    return state.kind === "error" || state.kind === "empty" ? state.action : undefined;
  };
  const patchText = () => {
    const state = preview();
    return state.kind === "patch" ? state.text : "";
  };
  const truncated = () => {
    const state = preview();
    return state.kind === "patch" && state.truncated;
  };
  const truncatedMessage = () => {
    const state = preview();
    return state.kind === "patch" ? state.truncatedMessage : undefined;
  };
  const truncatedAction = () => {
    const state = preview();
    return state.kind === "patch" ? state.truncatedAction : undefined;
  };
  return (
    <View style={{ ...fill, ...p.style }}>
      {kind() === "loading" || kind() === "idle" ? (
        <CodeDiffSkeleton
          testID={kind() === "loading" ? "diffPreviewSkeleton" : "diffPreviewPlaceholder"}
          label={kind() === "loading" ? "正在读取差异" : undefined}
          split={p.layout?.() === "split"}
          codeFontSize={p.codeFontSize?.()}
          animate={kind() === "loading"}
        />
      ) : kind() === "patch" ? (
        <View style={fill}>
          {truncated() ? (
            <DiffTruncatedNotice message={truncatedMessage()} action={truncatedAction()} />
          ) : null}
          <CodeDiffView
            patch={patchText()}
            language={p.language?.()}
            layout={p.layout?.() ?? "unified"}
            softWrap={p.softWrap?.() ?? false}
            fontSize={p.codeFontSize?.()}
            onStatsChange={p.onStatsChange}
          />
        </View>
      ) : (
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 28, gap: 8 }}>
          {p.header?.() ?? null}
          <Text
            role={isError() ? "alert" : "status"}
            accessibilityLiveRegion={isError() ? "assertive" : "polite"}
            style={{
              ...textToken("pageTitle", isError() ? c().dangerInk : c().ink),
              textAlign: "center",
            }}
          >
            {title()}
          </Text>
          {detail() ? (
            <Text style={{ ...textToken("body", c().ink2), maxWidth: measure.compact, textAlign: "center" }}>
              {detail()}
            </Text>
          ) : null}
          {action() ?? null}
        </View>
      )}
    </View>
  );
}
