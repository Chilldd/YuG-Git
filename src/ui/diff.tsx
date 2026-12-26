import { computed, Text, View, type JSX, type Point, type Size, type ViewStyle } from "nsh";
import { DiffView, type DiffDecoration, type DiffHunk, type DiffHunkBounds, type DiffSeparator, type DiffStats, type DiffViewRef } from "nsh/base";
import { dim, fill, font, measure, mono, palette as c, row, scaledDim, typeScale } from "../design/theme";
import { Banner, Skeleton } from "./feedback";

export function CodeDiffView(p: {
  patch: string;
  language?: string;
  layout?: "split" | "unified";
  softWrap?: boolean;
  decorations?: DiffDecoration[];
  diffRef?: (ref: DiffViewRef) => void;
  onStatsChange?: (stats: DiffStats) => void;
  onScroll?: (event: { offset: Point; contentSize: Size; size: Size }) => void;
  onHunkBoundsChange?: (hunkBounds: DiffHunkBounds[]) => void;
  renderSeparator?: (sep: DiffSeparator) => JSX.Element;
  renderHunkActions?: (hunk: DiffHunk) => JSX.Element;
  style?: ViewStyle;
}) {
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
      fontSize={dim.code}
      lineHeight={scaledDim.line()}
      onStatsChange={p.onStatsChange ? (e) => p.onStatsChange!(e.stats) : undefined}
      onScroll={p.onScroll}
      onHunkBoundsChange={p.onHunkBoundsChange ? (e) => p.onHunkBoundsChange!(e.hunkBounds) : undefined}
      renderSeparator={p.renderSeparator}
      renderHunkActions={p.renderHunkActions}
      styles={{
        side: { color: c().ink, backgroundColor: c().canvas },
        gutter: { backgroundColor: c().gutter, borderRightWidth: 1, borderColor: c().lineSoft },
        lineNumber: { color: c().ink3, fontSize: typeScale.sm },
        lineNumberAdded: { color: c().addInk },
        lineNumberDeleted: { color: c().delInk },
        content: { paddingHorizontal: 8 },
        lineAdded: { backgroundColor: c().addBg },
        lineDeleted: { backgroundColor: c().delBg },
        wordAdded: { backgroundColor: c().addHi, borderRadius: 3 },
        wordDeleted: { backgroundColor: c().delHi, borderRadius: 3 },
        indicatorAdded: { color: c().addInk },
        indicatorDeleted: { color: c().delInk },
        separator: { color: c().accent, backgroundColor: c().range },
        lineSelected: { backgroundColor: c().selected },
        filler: { backgroundColor: c().gapFill },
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
      <Text style={{ ...fill, ...font(12, c().warnInk) }}>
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
        <View
          testID={kind() === "loading" ? "diffPreviewSkeleton" : "diffPreviewPlaceholder"}
          style={{ ...fill, flexDirection: "row" }}
        >
          <Skeleton code animate={kind() === "loading"} />
          {p.layout?.() === "split" ? <Skeleton code animate={kind() === "loading"} /> : null}
        </View>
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
              ...font(typeScale.heading, isError() ? c().dangerInk : c().ink, "heading"),
              fontWeight: 500,
              textAlign: "center",
            }}
          >
            {title()}
          </Text>
          {detail() ? (
            <Text style={{ ...font(typeScale.body, c().ink2, "body"), maxWidth: measure.compact, textAlign: "center" }}>
              {detail()}
            </Text>
          ) : null}
          {action() ?? null}
        </View>
      )}
    </View>
  );
}
