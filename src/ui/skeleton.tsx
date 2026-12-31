import { computed, Text, View, type JSX, type ViewStyle } from "nsh";
import {
  border,
  diffFontRange,
  diffMetrics,
  dim,
  fill,
  measure,
  palette as c,
  row,
  scalePx,
  scaledControlHeight,
  scaledDiffLineHeight,
  scaledDim,
  scaledLeadingFor,
  textScale,
  textToken,
  typeScale,
  type TextRole,
} from "../design/theme";
import { pulse } from "./motion";
import { PanelHeader, SectionHeading } from "./feedback";
import { scaledFlatRow, scaledTreeRow, TREE_BASE_PAD, TREE_INDENT_STEP } from "./fileTree";

export type SkeletonTone = "primary" | "secondary";
export type SkeletonWidth = number | `${number}%`;

export const HISTORY_GRAPH_MIN_WIDTH = 66;
export const HISTORY_COLUMN_BREAKPOINTS = {
  date: 520,
  author: 620,
  sha: 700,
} as const;

export function historyVisibleColumns(listWidth: number, scale: number = textScale()) {
  return {
    showAuthor: listWidth >= HISTORY_COLUMN_BREAKPOINTS.author * scale,
    showDate: listWidth >= HISTORY_COLUMN_BREAKPOINTS.date * scale,
    showSha: listWidth >= HISTORY_COLUMN_BREAKPOINTS.sha * scale,
  };
}

export function estimateSkeletonRows(
  availableHeight: number | undefined,
  rowStep: number,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!availableHeight || availableHeight <= 0 || rowStep <= 0) {
    return Math.max(min, Math.min(max, fallback));
  }
  const fitted = Math.ceil(availableHeight / rowStep);
  return Math.max(min, Math.min(max, fitted));
}

function skeletonFill(tone: SkeletonTone = "primary"): string {
  return tone === "secondary" ? c().skeletonAlt : c().skeleton;
}

/** 独立加载区域的无障碍与非交互容器；省略 label 时仅做纯视觉容器，避免嵌套重复播报。 */
export function SkeletonGroup(p: {
  testID?: string;
  label?: string;
  liveRegion?: "none" | "polite" | "assertive";
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  return (
    <View
      testID={p.testID}
      role={p.label ? "status" : undefined}
      accessibilityLabel={p.label}
      accessibilityState={p.label ? { busy: true } : undefined}
      accessibilityLiveRegion={p.label ? (p.liveRegion ?? "polite") : undefined}
      style={{ pointerEvents: "none", ...p.style }}
    >
      {p.children}
    </View>
  );
}

/** 屏蔽读屏遍历的纯装饰子树容器。 */
export function SkeletonDecorative(p: {
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ pointerEvents: "none", ...p.style }}
    >
      {p.children}
    </View>
  );
}

/** 按区域分组承载原生 pulse 动画，避免给每个小色块单独挂动画节点，同时保持外层底色与边框静止。 */
export function SkeletonPulse(p: {
  animate?: boolean;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  return (
    <View
      style={{
        ...(p.animate ? pulse("skeleton") : {}),
        ...p.style,
      }}
    >
      {p.children}
    </View>
  );
}

export function SkeletonBlock(p: {
  width?: SkeletonWidth;
  height: number;
  radius?: number;
  tone?: SkeletonTone;
  style?: ViewStyle;
}) {
  return (
    <View
      style={{
        width: p.width,
        height: p.height,
        borderRadius: p.radius ?? dim.radiusSkeleton,
        borderCurve: "continuous",
        backgroundColor: skeletonFill(p.tone),
        flexShrink: 0,
        ...p.style,
      }}
    />
  );
}

/** 外层行盒高度与 scaledLeadingFor(fontSize, role) 保持单源对齐，内部色条垂直居中，自动响应字号缩放。 */
export function SkeletonLine(p: {
  fontSize?: number;
  role?: TextRole;
  width?: SkeletonWidth;
  tone?: SkeletonTone;
  align?: "flex-start" | "center" | "flex-end";
  style?: ViewStyle;
}) {
  const lineHeight = () => scaledLeadingFor(p.fontSize ?? typeScale.body, p.role);
  const barHeight = () => Math.max(6, Math.round(lineHeight() * 0.64));
  return (
    <View
      style={{
        height: lineHeight(),
        justifyContent: "center",
        alignItems: p.align ?? "flex-start",
        width: "100%",
        ...p.style,
      }}
    >
      <View
        style={{
          width: p.width ?? "60%",
          height: barHeight(),
          borderRadius: dim.radiusSkeleton,
          borderCurve: "continuous",
          backgroundColor: skeletonFill(p.tone),
        }}
      />
    </View>
  );
}

/** 面板顶部静态标题栏骨架：保留静态标题和底部分割线，右侧仅对未知按钮槽做脉冲。 */
export function PanelHeaderSkeleton(p: {
  title?: string;
  titleRole?: "sectionTitle" | "captionStrong";
  animate?: boolean;
  actionCount?: number;
  compactActions?: boolean;
  showCounter?: boolean;
  paddingHorizontal?: number;
  style?: ViewStyle;
}) {
  const actions = computed(() => Array.from({ length: p.actionCount ?? 2 }, (_, i) => i));
  const actionSize = () => scaledControlHeight(p.compactActions ? "xs" : "md");
  return (
    <PanelHeader
      style={{
        paddingHorizontal: p.paddingHorizontal ?? dim.barInset,
        paddingVertical: 4,
        gap: 6,
        ...p.style,
      }}
    >
      {p.title ? (
        <View style={{ ...row, gap: 6, flexShrink: 0 }}>
          <SectionHeading
            level={2}
            style={{
              ...textToken(p.titleRole ?? "sectionTitle", p.titleRole === "captionStrong" ? c().ink2 : c().ink),
              numberOfLines: 1,
            }}
          >
            {p.title}
          </SectionHeading>
          {p.showCounter ? (
            <SkeletonDecorative>
              <SkeletonPulse animate={p.animate}>
                <SkeletonBlock width={20} height={16} radius={dim.radiusSm} tone="secondary" />
              </SkeletonPulse>
            </SkeletonDecorative>
          ) : null}
        </View>
      ) : (
        <SkeletonDecorative style={fill}>
          <SkeletonPulse animate={p.animate} style={{ ...row, gap: 8 }}>
            <SkeletonBlock width={160} height={14} />
          </SkeletonPulse>
        </SkeletonDecorative>
      )}
      <View style={fill} />
      <SkeletonDecorative>
        <SkeletonPulse animate={p.animate} style={{ ...row, gap: 4 }}>
          <Each of={actions()} key="index">
            {() => (
              <SkeletonBlock
                width={actionSize()}
                height={actionSize()}
                radius={dim.radius}
                tone="secondary"
              />
            )}
          </Each>
        </SkeletonPulse>
      </SkeletonDecorative>
    </PanelHeader>
  );
}

const FILE_PRIMARY_WIDTHS: readonly SkeletonWidth[] = ["64%", "52%", "72%", "58%", "68%", "48%", "62%", "56%"];
const FILE_SUBTITLE_WIDTHS: readonly SkeletonWidth[] = ["42%", "36%", "48%", "38%", "44%", "34%", "40%", "46%"];
const TREE_DEPTH_PATTERN = [0, 1, 1, 0, 1, 2, 1, 0] as const;

export function FileListSkeleton(p: {
  tree?: boolean;
  selectable?: boolean;
  animate?: boolean;
  viewportHeight?: number;
  testID?: string;
  label?: string;
  paddingTop?: number;
  style?: ViewStyle;
}) {
  const rowSpec = computed(() => (p.tree ? scaledTreeRow() : scaledFlatRow()));
  const rowIndices = computed(() => {
    const spec = rowSpec();
    const step = spec.height + spec.marginBottom;
    const count = estimateSkeletonRows(p.viewportHeight, step, p.tree ? 10 : 8, 5, 16);
    return Array.from({ length: count }, (_, i) => i);
  });
  return (
    <SkeletonGroup
      testID={p.testID}
      label={p.label}
      style={{
        overflow: "hidden",
        paddingTop: p.paddingTop ?? 0,
        paddingBottom: 8,
        ...p.style,
      }}
    >
      <SkeletonDecorative>
        <SkeletonPulse animate={p.animate}>
          <Each of={rowIndices()} key="index">
            {(idx) => {
              const depth = () => (p.tree ? TREE_DEPTH_PATTERN[idx() % TREE_DEPTH_PATTERN.length] : 0);
              const primaryWidth = () => FILE_PRIMARY_WIDTHS[idx() % FILE_PRIMARY_WIDTHS.length];
              const subtitleWidth = () => FILE_SUBTITLE_WIDTHS[idx() % FILE_SUBTITLE_WIDTHS.length];
              return (
                <View
                  style={{
                    ...row,
                    height: rowSpec().height,
                    marginBottom: rowSpec().marginBottom,
                    marginHorizontal: 8,
                    paddingLeft: p.tree
                      ? TREE_BASE_PAD + depth() * TREE_INDENT_STEP + (p.selectable ? 0 : 6)
                      : p.selectable
                        ? 6
                        : 10,
                    paddingRight: 8,
                    gap: p.selectable ? 8 : 8,
                  }}
                >
                  {p.selectable ? (
                    <SkeletonBlock width={14} height={14} radius={3} tone="secondary" />
                  ) : null}
                  <SkeletonBlock width={16} height={16} radius={dim.radiusSkeleton} tone="secondary" />
                  <View style={{ ...row, ...fill, gap: 6 }}>
                    <SkeletonLine fontSize={typeScale.body} role="ui" width={primaryWidth()} />
                    {!p.tree ? (
                      <SkeletonLine fontSize={typeScale.sm} role="ui" width={subtitleWidth()} tone="secondary" />
                    ) : null}
                  </View>
                </View>
              );
            }}
          </Each>
        </SkeletonPulse>
      </SkeletonDecorative>
    </SkeletonGroup>
  );
}

const HISTORY_SUBJECT_WIDTHS: readonly SkeletonWidth[] = ["66%", "54%", "74%", "60%", "48%", "70%", "58%", "62%"];

export function HistoryListSkeleton(p: {
  width?: number;
  height?: number;
  animate?: boolean;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  const rowHeight = computed(() => scaledDim.row());
  const cols = computed(() => historyVisibleColumns(p.width ?? 860, textScale()));
  const rowIndices = computed(() => {
    const count = estimateSkeletonRows(
      p.height ? Math.max(0, p.height - 8) : undefined,
      rowHeight(),
      6,
      4,
      16,
    );
    return Array.from({ length: count }, (_, i) => i);
  });
  return (
    <SkeletonGroup
      testID={p.testID}
      label={p.label}
      style={{ ...fill, overflow: "hidden", backgroundColor: c().historyBg, ...p.style }}
    >
      <SkeletonDecorative style={{ ...fill, position: "relative", paddingVertical: 4, paddingHorizontal: 12 }}>
        {/* 静态 Graph 主干轨道线，不参与脉冲。 */}
        <View
          style={{
            position: "absolute",
            left: 12 + Math.round(HISTORY_GRAPH_MIN_WIDTH / 2) - 1,
            top: 12,
            bottom: 12,
            width: 2,
            borderRadius: 1,
            backgroundColor: c().skeletonLine,
          }}
        />
        <SkeletonPulse animate={p.animate}>
          <Each of={rowIndices()} key="index">
            {(idx) => (
              <View style={{ ...row, height: rowHeight() }}>
                <View style={{ width: HISTORY_GRAPH_MIN_WIDTH, height: "100%", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <SkeletonBlock width={9} height={9} radius={5} />
                </View>
                <View style={{ ...row, ...fill, gap: 10, paddingHorizontal: 10 }}>
                  <View style={fill}>
                    <SkeletonLine
                      fontSize={typeScale.body}
                      role="ui"
                      width={HISTORY_SUBJECT_WIDTHS[idx() % HISTORY_SUBJECT_WIDTHS.length]}
                    />
                  </View>
                  {cols().showAuthor ? (
                    <View style={{ width: 78, flexShrink: 0 }}>
                      <SkeletonLine fontSize={12} role="ui" width="84%" tone="secondary" />
                    </View>
                  ) : null}
                  {cols().showDate ? (
                    <View style={{ width: 72, flexShrink: 0 }}>
                      <SkeletonLine fontSize={11.5} role="ui" width="76%" tone="secondary" align="flex-end" />
                    </View>
                  ) : null}
                  {cols().showSha ? (
                    <View style={{ width: 56, flexShrink: 0 }}>
                      <SkeletonLine fontSize={typeScale.sm} role="ui" width="82%" tone="secondary" align="flex-end" />
                    </View>
                  ) : null}
                </View>
              </View>
            )}
          </Each>
        </SkeletonPulse>
      </SkeletonDecorative>
    </SkeletonGroup>
  );
}

const CODE_WIDTHS_PRIMARY: readonly SkeletonWidth[] = [
  "46%", "68%", "34%", "78%", "52%", "62%", "28%", "72%", "44%", "58%", "66%", "38%",
];
const CODE_WIDTHS_SECONDARY: readonly SkeletonWidth[] = [
  "54%", "40%", "70%", "48%", "64%", "32%", "74%", "50%", "60%", "36%", "68%", "46%",
];

function CodeDiffColumn(p: {
  animate?: boolean;
  codeFontSize?: number;
  rowIndices: () => number[];
  variant: 0 | 1;
}) {
  const lineHeight = computed(() => scaledDiffLineHeight(p.codeFontSize ?? diffFontRange.default));
  const hunkHeight = computed(() =>
    Math.max(lineHeight() + diffMetrics.hunkHeaderExtra, scalePx(diffMetrics.hunkHeaderMinHeight)),
  );
  const gutterWidth = computed(() => scalePx(46));
  const widths = () => (p.variant === 0 ? CODE_WIDTHS_PRIMARY : CODE_WIDTHS_SECONDARY);
  return (
    <View style={{ ...fill, position: "relative", overflow: "hidden", backgroundColor: c().diffCanvas }}>
      {/* 静态行号槽背景与 Hunk 底条层，不参与脉冲。 */}
      <View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: gutterWidth(),
          backgroundColor: c().diffGutter,
          borderRightWidth: 1,
          borderColor: c().lineSoft,
        }}
      />
      <View style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
        <Each of={p.rowIndices()} key="index">
          {(idx) => {
            const isHunk = () => idx() === 0 || idx() === 11;
            return isHunk() ? (
              <View
                style={{
                  height: hunkHeight(),
                  backgroundColor: c().diffHunkBg,
                  borderBottomWidth: 1,
                  borderTopWidth: idx() === 0 ? 0 : 1,
                  borderColor: c().diffHunkBorder,
                }}
              />
            ) : (
              <View style={{ height: lineHeight() }} />
            );
          }}
        </Each>
      </View>
      {/* 前景占位条层：每栏仅挂 1 个原生脉冲动画。 */}
      <SkeletonPulse animate={p.animate}>
        <Each of={p.rowIndices()} key="index">
          {(idx) => {
            const isHunk = () => idx() === 0 || idx() === 11;
            const codeWidth = () => widths()[idx() % widths().length];
            return isHunk() ? (
              <View style={{ ...row, height: hunkHeight(), paddingHorizontal: 10 }}>
                <SkeletonBlock width={idx() === 0 ? 156 : 128} height={10} tone="secondary" />
              </View>
            ) : (
              <View style={{ ...row, height: lineHeight() }}>
                <View style={{ width: gutterWidth(), paddingRight: 8, alignItems: "flex-end", justifyContent: "center", flexShrink: 0 }}>
                  <SkeletonBlock width={20} height={9} tone="secondary" />
                </View>
                <View style={{ ...fill, paddingHorizontal: 8, justifyContent: "center" }}>
                  <SkeletonBlock width={codeWidth()} height={Math.max(8, Math.round(lineHeight() * 0.48))} />
                </View>
              </View>
            );
          }}
        </Each>
      </SkeletonPulse>
    </View>
  );
}

/** 纯代码差异骨架（不含文件头和主 Diff 栏头），供主 Diff、历史详情和暂存箱共用。 */
export function CodeDiffSkeleton(p: {
  split?: boolean;
  animate?: boolean;
  codeFontSize?: number;
  viewportHeight?: number;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  const rowIndices = computed(() => {
    const count = estimateSkeletonRows(
      p.viewportHeight,
      scaledDiffLineHeight(p.codeFontSize ?? diffFontRange.default),
      24,
      10,
      36,
    );
    return Array.from({ length: count }, (_, i) => i);
  });
  return (
    <SkeletonGroup
      testID={p.testID}
      label={p.label}
      style={{ ...fill, flexDirection: "row", overflow: "hidden", ...p.style }}
    >
      <SkeletonDecorative style={{ ...fill, flexDirection: "row" }}>
        <CodeDiffColumn animate={p.animate} codeFontSize={p.codeFontSize} rowIndices={rowIndices} variant={0} />
        {p.split ? (
          <>
            <View style={{ width: 1, backgroundColor: c().line, flexShrink: 0 }} />
            <CodeDiffColumn animate={p.animate} codeFontSize={p.codeFontSize} rowIndices={rowIndices} variant={1} />
          </>
        ) : null}
      </SkeletonDecorative>
    </SkeletonGroup>
  );
}

/** 主 Diff 的 Split 栏头占位：支持直接展示已知的 labels（如「修改前 · HEAD」），未知时退回骨架条。 */
export function DiffSplitHeaderSkeleton(p: { labels?: readonly string[]; animate?: boolean }) {
  return (
    <View
      style={{
        ...row,
        height: scalePx(diffMetrics.compareBarHeight),
        backgroundColor: c().subToolbarBg,
        borderBottomWidth: 1,
        borderColor: c().line,
        flexShrink: 0,
      }}
    >
      {[0, 1].map((idx) => (
        <View
          style={{
            ...row,
            ...fill,
            height: "100%",
            paddingLeft: 14,
            gap: 7,
            borderLeftWidth: idx === 1 ? 1 : 0,
            borderColor: c().diffSplitDivider,
          }}
        >
          <View
            style={{
              width: diffMetrics.statusDotSize,
              height: diffMetrics.statusDotSize,
              borderRadius: diffMetrics.statusDotSize / 2,
              backgroundColor: idx === 0 ? c().delBar : c().addBar,
            }}
          />
          {p.labels?.[idx] ? (
            <Text style={{ ...textToken("captionStrong", c().ink2), numberOfLines: 1 }}>
              {p.labels[idx]}
            </Text>
          ) : (
            <SkeletonDecorative style={fill}>
              <SkeletonPulse animate={p.animate}>
                <SkeletonBlock width={idx === 0 ? 84 : 96} height={10} tone="secondary" />
              </SkeletonPulse>
            </SkeletonDecorative>
          )}
        </View>
      ))}
    </View>
  );
}

/** 主 Diff 完整阅读区骨架（含文件头 + 可选 Split 栏头 + 代码区）。 */
export function DiffPaneSkeleton(p: {
  split?: boolean;
  animate?: boolean;
  codeFontSize?: number;
  showHeader?: boolean;
  splitLabels?: readonly string[];
  viewportHeight?: number;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  return (
    <SkeletonGroup testID={p.testID} label={p.label} style={{ ...fill, backgroundColor: c().contentBg, ...p.style }}>
      {p.showHeader === false ? null : (
        <PanelHeaderSkeleton animate={p.animate} actionCount={3} paddingHorizontal={dim.pad} style={{ borderColor: c().lineSoft }} />
      )}
      {p.split ? <DiffSplitHeaderSkeleton labels={p.splitLabels} animate={p.animate} /> : null}
      <CodeDiffSkeleton split={p.split} animate={p.animate} codeFontSize={p.codeFontSize} viewportHeight={p.viewportHeight} />
    </SkeletonGroup>
  );
}

const WORKTREE_ROW_BASE = { height: 58, marginBottom: 4 };

export function WorktreeListSkeleton(p: {
  animate?: boolean;
  viewportHeight?: number;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  const rowHeight = computed(() => scalePx(WORKTREE_ROW_BASE.height));
  const rowIndices = computed(() => {
    const count = estimateSkeletonRows(
      p.viewportHeight,
      rowHeight() + WORKTREE_ROW_BASE.marginBottom,
      5,
      3,
      10,
    );
    return Array.from({ length: count }, (_, i) => i);
  });
  return (
    <SkeletonGroup
      testID={p.testID}
      label={p.label}
      style={{ ...fill, overflow: "hidden", paddingTop: 6, paddingBottom: 8, ...p.style }}
    >
      <SkeletonDecorative>
        <SkeletonPulse animate={p.animate}>
          <Each of={rowIndices()} key="index">
            {(idx) => (
              <View
                style={{
                  height: rowHeight(),
                  marginHorizontal: 8,
                  marginBottom: WORKTREE_ROW_BASE.marginBottom,
                  paddingHorizontal: 10,
                  justifyContent: "center",
                  gap: 4,
                  borderRadius: dim.radius,
                  borderCurve: "continuous",
                }}
              >
                <View style={{ ...row, gap: 8 }}>
                  <SkeletonBlock width={14} height={14} radius={3} tone="secondary" />
                  <View style={fill}>
                    <SkeletonLine fontSize={typeScale.body} role="ui" width={FILE_PRIMARY_WIDTHS[idx() % FILE_PRIMARY_WIDTHS.length]} />
                  </View>
                </View>
                <View style={{ paddingLeft: 22 }}>
                  <SkeletonLine fontSize={typeScale.sm} role="ui" width={FILE_SUBTITLE_WIDTHS[idx() % FILE_SUBTITLE_WIDTHS.length]} tone="secondary" />
                </View>
              </View>
            )}
          </Each>
        </SkeletonPulse>
      </SkeletonDecorative>
    </SkeletonGroup>
  );
}

/** 对齐 WorktreeDetail 真实结构：顶部贴边 PanelHeader + 下方 padding: 24 静态边框卡片，仅内部占位条脉冲。 */
export function WorktreeDetailSkeleton(p: {
  animate?: boolean;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  return (
    <SkeletonGroup
      testID={p.testID ?? (p.animate === false ? "worktreePlaceholder" : "worktreeSkeleton")}
      label={p.label}
      style={{ ...fill, backgroundColor: c().canvas, overflow: "hidden", ...p.style }}
    >
      <PanelHeader style={{ paddingHorizontal: dim.pad, gap: 8 }}>
        <SkeletonDecorative style={{ ...row, ...fill, gap: 8 }}>
          <SkeletonPulse animate={p.animate} style={{ ...row, ...fill, gap: 8 }}>
            <SkeletonBlock width={14} height={14} radius={3} />
            <SkeletonBlock width={164} height={14} />
            <View style={fill} />
            <SkeletonBlock width={96} height={scaledControlHeight("md")} radius={dim.radius} tone="secondary" />
            <SkeletonBlock width={80} height={scaledControlHeight("md")} radius={dim.radius} tone="secondary" />
          </SkeletonPulse>
        </SkeletonDecorative>
      </PanelHeader>
      <SkeletonDecorative style={{ ...fill, padding: 24 }}>
        <View style={{ maxWidth: measure.prose, gap: 16 }}>
          <View
            style={{
              ...border(dim.radiusLg),
              borderColor: c().line,
              backgroundColor: c().subToolbarBg,
              padding: 16,
              gap: 12,
            }}
          >
            <SkeletonPulse animate={p.animate} style={{ gap: 12 }}>
              <View style={{ gap: 4 }}>
                <SkeletonLine fontSize={11.5} role="ui" width={68} tone="secondary" />
                <SkeletonLine fontSize={12.5} role="ui" width="78%" />
              </View>
              <View style={{ height: 1, backgroundColor: c().lineSoft }} />
              <View style={{ ...row, flexWrap: "wrap", gap: 20 }}>
                {[96, 72, 84].map((w) => (
                  <View style={{ gap: 4, width: w }}>
                    <SkeletonLine fontSize={11.5} role="ui" width={48} tone="secondary" />
                    <SkeletonLine fontSize={12.5} role="ui" width={w} />
                  </View>
                ))}
              </View>
            </SkeletonPulse>
          </View>
        </View>
      </SkeletonDecorative>
    </SkeletonGroup>
  );
}

/** 暂存箱右侧详情骨架：上方文件列表区 + 下方代码差异区（不含主 Diff 栏头）。 */
export function StashDetailSkeleton(p: {
  animate?: boolean;
  fileListMaxHeight?: number;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  const fileRowHeight = computed(() => scalePx(28));
  const fileRows = [0, 1, 2, 3];
  return (
    <SkeletonGroup
      testID={p.testID}
      label={p.label}
      style={{ ...fill, backgroundColor: c().canvas, overflow: "hidden", ...p.style }}
    >
      <SkeletonDecorative
        style={{
          borderBottomWidth: 1,
          borderColor: c().line,
          backgroundColor: c().subToolbarBg,
          maxHeight: p.fileListMaxHeight ?? 148,
          padding: 6,
          overflow: "hidden",
        }}
      >
        <SkeletonPulse animate={p.animate}>
          {fileRows.map((i) => (
            <View style={{ ...row, height: fileRowHeight(), paddingHorizontal: 8, gap: 8 }}>
              <View style={fill}>
                <SkeletonLine fontSize={12} role="ui" width={FILE_PRIMARY_WIDTHS[i % FILE_PRIMARY_WIDTHS.length]} />
              </View>
              <SkeletonBlock width={14} height={14} radius={dim.radiusSkeleton} tone="secondary" />
            </View>
          ))}
        </SkeletonPulse>
      </SkeletonDecorative>
      <CodeDiffSkeleton animate={p.animate} />
    </SkeletonGroup>
  );
}

/** 概览页骨架：顶部页头槽 + 待处理卡片壳 + 双列（最近提交 / 仓库快览），外层静态边框不脉冲。 */
export function OverviewSkeleton(p: {
  animate?: boolean;
  testID?: string;
  label?: string;
  style?: ViewStyle;
}) {
  const rows = [0, 1, 2, 3, 4, 5];
  return (
    <SkeletonGroup
      testID={p.testID ?? (p.animate === false ? "overviewPlaceholder" : "overviewSkeleton")}
      label={p.label}
      style={{ ...fill, backgroundColor: c().contentBg, overflow: "hidden", ...p.style }}
    >
      <PanelHeaderSkeleton
        animate={p.animate}
        actionCount={2}
        paddingHorizontal={dim.pageGutter}
        style={{ height: scaledDim.bar(), borderColor: c().lineSoft }}
      />
      <SkeletonDecorative style={{ ...fill, padding: dim.pageGutter, gap: 14 }}>
        {/* 待处理事项卡片壳 */}
        <View
          style={{
            ...border(dim.radiusMd),
            borderColor: c().cardBorder,
            backgroundColor: c().cardSubtleBg,
            padding: 16,
            gap: 10,
          }}
        >
          <SkeletonPulse animate={p.animate} style={{ gap: 10 }}>
            <View style={{ ...row, gap: 8 }}>
              <SkeletonBlock width={112} height={14} />
              <View style={fill} />
              <SkeletonBlock width={88} height={12} tone="secondary" />
            </View>
            <View
              style={{
                ...row,
                height: 44,
                paddingHorizontal: 12,
                gap: 10,
                borderRadius: dim.radiusMd,
                borderWidth: 1,
                borderColor: c().line,
                backgroundColor: c().cardBg,
              }}
            >
              <SkeletonBlock width={22} height={22} radius={11} tone="secondary" />
              <SkeletonBlock width={180} height={13} />
              <View style={fill} />
              <SkeletonBlock width={72} height={12} tone="secondary" />
            </View>
          </SkeletonPulse>
        </View>
        {/* 下方主内容双列壳 */}
        <View style={{ ...fill, flexDirection: "row", gap: 14 }}>
          <View
            style={{
              flex: 1.5,
              ...border(dim.radiusMd),
              borderColor: c().cardBorder,
              backgroundColor: c().cardBg,
              padding: 16,
              gap: 8,
            }}
          >
            <SkeletonPulse animate={p.animate} style={{ gap: 8 }}>
              <View style={{ ...row, gap: 8, marginBottom: 4 }}>
                <SkeletonBlock width={76} height={14} />
                <View style={fill} />
                <SkeletonBlock width={58} height={12} tone="secondary" />
              </View>
              {rows.map((idx) => (
                <View style={{ ...row, height: 34, gap: 10 }}>
                  <SkeletonBlock width={20} height={20} radius={10} tone="secondary" />
                  <View style={fill}>
                    <SkeletonLine fontSize={typeScale.body} role="ui" width={HISTORY_SUBJECT_WIDTHS[idx % HISTORY_SUBJECT_WIDTHS.length]} />
                  </View>
                  <SkeletonBlock width={92} height={12} tone="secondary" />
                </View>
              ))}
            </SkeletonPulse>
          </View>
          <View
            style={{
              flex: 1,
              ...border(dim.radiusMd),
              borderColor: c().cardBorder,
              backgroundColor: c().cardBg,
              padding: 16,
              gap: 10,
            }}
          >
            <SkeletonPulse animate={p.animate} style={{ gap: 10 }}>
              <SkeletonBlock width={84} height={14} />
              {[0, 1, 2].map(() => (
                <View style={{ ...row, height: 40, gap: 10 }}>
                  <SkeletonBlock width={26} height={26} radius={dim.radius} tone="secondary" />
                  <View style={{ ...fill, gap: 4 }}>
                    <SkeletonLine fontSize={typeScale.body} role="ui" width="60%" />
                    <SkeletonLine fontSize={typeScale.sm} role="ui" width="44%" tone="secondary" />
                  </View>
                </View>
              ))}
            </SkeletonPulse>
          </View>
        </View>
      </SkeletonDecorative>
    </SkeletonGroup>
  );
}
