import { Collapse, feedback } from "../ui/motion";
import { Canvas, computed, linkedSignal, Scroll, signal, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { splitCommitMessage, type Commit, type GitError } from "../contracts/git";
import { border, controlSize, dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import {
  Badge,
  Banner,
  Btn,
  EmptyState,
  PanelHeader,
  Search,
  Select,
  Skeleton,
  SlidingActiveBar,
  type SelectItem,
} from "../ui/controls";

const VIRTUALIZE_MIN_ITEMS = 50;
const VIRTUALIZE_OVERSCAN = 10;
const DEFAULT_VIEWPORT_HEIGHT = 900;
const GRAPH_BUCKET_SIZE = 32;
const GRAPH_COLOR_COUNT = 4;

type VirtualWindow = {
  start: number;
  end: number;
  topSpacer: number;
  bottomSpacer: number;
};

function computeVirtualWindow(
  totalCount: number,
  rowStep: number,
  scrollTop: number,
  viewportHeight: number,
): VirtualWindow {
  if (totalCount <= 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 };
  }
  if (totalCount <= VIRTUALIZE_MIN_ITEMS || rowStep <= 0) {
    return { start: 0, end: totalCount, topSpacer: 0, bottomSpacer: 0 };
  }
  const viewH = viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
  const totalHeight = totalCount * rowStep;
  const clampedScroll = Math.min(Math.max(0, scrollTop), Math.max(0, totalHeight - viewH));
  const firstVisible = Math.floor(clampedScroll / rowStep);
  const visibleCount = Math.ceil(viewH / rowStep) + 1;
  const start = Math.max(0, firstVisible - VIRTUALIZE_OVERSCAN);
  const end = Math.min(totalCount, firstVisible + visibleCount + VIRTUALIZE_OVERSCAN);
  return {
    start,
    end,
    topSpacer: start * rowStep,
    bottomSpacer: Math.max(0, totalCount - end) * rowStep,
  };
}

function createVirtualWindow(
  count: () => number,
  rowStep: () => number,
  scrollTop: () => number,
  viewportHeight: () => number,
) {
  let prev: VirtualWindow | undefined;
  return computed(() => {
    const next = computeVirtualWindow(count(), rowStep(), scrollTop(), viewportHeight());
    if (
      prev &&
      prev.start === next.start &&
      prev.end === next.end &&
      prev.topSpacer === next.topSpacer &&
      prev.bottomSpacer === next.bottomSpacer
    ) {
      return prev;
    }
    prev = next;
    return next;
  });
}

type GraphEdge = {
  id: number;
  fromIndex: number;
  toIndex: number;
  fromLane: number;
  toLane: number;
  laneIndex: number;
  minRow: number;
  maxRow: number;
};

type GraphLayout = {
  readonly shas: readonly string[];
  readonly lanes: readonly number[];
  readonly edgeBuckets: ReadonlyMap<number, readonly GraphEdge[]>;
  readonly maxLane: number;
  readonly count: number;
  readonly version: number;
};

// 翻页追加提交时增量扩展泳道与边索引；仅在列表被重置或筛选替换时全量重算。
function createIncrementalGraphLayout(items: () => Commit[], useItemLane: () => boolean) {
  let shas: string[] = [];
  let lanes: number[] = [];
  let openLanes: (string | undefined)[] = [];
  let positions = new Map<string, number>();
  let edgeBuckets = new Map<number, GraphEdge[]>();
  let pendingByParent = new Map<string, { fromIndex: number; fromLane: number }[]>();
  let nextEdgeId = 0;
  let maxLane = 0;
  let lastUseItemLane = false;
  let version = 0;
  let snapshot: GraphLayout | undefined;

  function reset() {
    shas = [];
    lanes = [];
    openLanes = [];
    positions = new Map();
    edgeBuckets = new Map();
    pendingByParent = new Map();
    nextEdgeId = 0;
    maxLane = 0;
  }

  function addEdge(fromIndex: number, toIndex: number, fromLane: number, toLane: number) {
    const minRow = Math.min(fromIndex, toIndex);
    const maxRow = Math.max(fromIndex, toIndex);
    const edge: GraphEdge = {
      id: nextEdgeId++,
      fromIndex,
      toIndex,
      fromLane,
      toLane,
      laneIndex: Math.max(fromLane, toLane) % GRAPH_COLOR_COUNT,
      minRow,
      maxRow,
    };
    const firstBucket = Math.floor(minRow / GRAPH_BUCKET_SIZE);
    const lastBucket = Math.floor(maxRow / GRAPH_BUCKET_SIZE);
    for (let b = firstBucket; b <= lastBucket; b++) {
      let bucket = edgeBuckets.get(b);
      if (!bucket) {
        bucket = [];
        edgeBuckets.set(b, bucket);
      }
      bucket.push(edge);
    }
  }

  function appendFrom(list: Commit[], startIndex: number, preserveItemLane: boolean) {
    for (let i = startIndex; i < list.length; i++) {
      const item = list[i]!;
      let lane: number;
      if (preserveItemLane) {
        lane = item.lane;
      } else {
        lane = openLanes.indexOf(item.fullSha);
        if (lane < 0) lane = openLanes.length;
        openLanes[lane] = undefined;
        for (const parent of item.parents) {
          if (openLanes.includes(parent)) continue;
          const free = openLanes[lane] ? openLanes.indexOf(undefined) : lane;
          openLanes[free < 0 ? openLanes.length : free] = parent;
        }
      }

      shas.push(item.fullSha);
      lanes.push(lane);
      positions.set(item.fullSha, i);
      if (lane > maxLane) maxLane = lane;

      const pending = pendingByParent.get(item.fullSha);
      if (pending) {
        for (const edge of pending) {
          addEdge(edge.fromIndex, i, edge.fromLane, lane);
        }
        pendingByParent.delete(item.fullSha);
      }

      for (const parentSha of item.parents) {
        const parentIndex = positions.get(parentSha);
        if (parentIndex !== undefined) {
          addEdge(i, parentIndex, lane, lanes[parentIndex]!);
        } else {
          let waiting = pendingByParent.get(parentSha);
          if (!waiting) {
            waiting = [];
            pendingByParent.set(parentSha, waiting);
          }
          waiting.push({ fromIndex: i, fromLane: lane });
        }
      }
    }
  }

  return computed(() => {
    const list = items();
    const preserveItemLane = useItemLane();
    let isPrefix =
      preserveItemLane === lastUseItemLane &&
      list.length >= shas.length;
    if (isPrefix) {
      for (let i = 0; i < shas.length; i++) {
        const item = list[i]!;
        if (shas[i] !== item.fullSha || (preserveItemLane && lanes[i] !== item.lane)) {
          isPrefix = false;
          break;
        }
      }
    }

    if (isPrefix && list.length === shas.length && snapshot) {
      return snapshot;
    }

    if (!isPrefix) {
      reset();
      lastUseItemLane = preserveItemLane;
      appendFrom(list, 0, preserveItemLane);
    } else {
      appendFrom(list, shas.length, preserveItemLane);
    }

    snapshot = {
      shas,
      lanes,
      edgeBuckets,
      maxLane,
      count: shas.length,
      version: ++version,
    };
    return snapshot;
  });
}

function Graph(p: { layout: GraphLayout; start: number; end: number; activeSha?: string }) {
  return (
    <Canvas
      style={{
        width: Math.max(66, 24 + p.layout.maxLane * 16),
        height: Math.max(0, p.end - p.start) * dim.row,
      }}
      draw={(ctx) => {
        const layout = p.layout;
        const start = p.start;
        const end = Math.min(p.end, layout.count);
        const activeSha = p.activeSha;
        if (end <= start) return;

  const colors = [c().graphLane1, c().graphLane2, c().graphLane3, c().graphLane4];
        const dashPatterns: number[][] = [[], [6, 4], [1.5, 3.5], [7, 3, 1.5, 3]];
        const traceNode = (shape: number, cx: number, cy: number, r: number) => {
          if (shape === 1) {
            const half = r * 0.85;
            ctx.rect(cx - half, cy - half, half * 2, half * 2);
          } else if (shape === 2) {
            const d = r * 1.15;
            ctx.moveTo(cx, cy - d);
            ctx.lineTo(cx + d, cy);
            ctx.lineTo(cx, cy + d);
            ctx.lineTo(cx - d, cy);
            ctx.closePath();
          } else if (shape === 3) {
            const top = r * 1.2;
            const bot = r * 0.85;
            const halfW = r * 1.12;
            ctx.moveTo(cx, cy - top);
            ctx.lineTo(cx + halfW, cy + bot);
            ctx.lineTo(cx - halfW, cy + bot);
            ctx.closePath();
          } else {
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
          }
        };
        const x = (lane: number) => 12 + lane * 16;
        const y = (i: number) => (i - start + 0.5) * dim.row;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = 1.75;

        // 仅绘制与当前可见切片相交的连线，避免点击或滚动时遍历全量历史。
        const firstBucket = Math.floor(start / GRAPH_BUCKET_SIZE);
        const lastBucket = Math.floor((end - 1) / GRAPH_BUCKET_SIZE);
        const drawnEdges = new Set<number>();
        for (let b = firstBucket; b <= lastBucket; b++) {
          const bucket = layout.edgeBuckets.get(b);
          if (!bucket) continue;
          for (const edge of bucket) {
            if (edge.maxRow < start || edge.minRow >= end || drawnEdges.has(edge.id)) continue;
            drawnEdges.add(edge.id);
            const x1 = x(edge.fromLane);
            const y1 = y(edge.fromIndex);
            const x2 = x(edge.toLane);
            const y2 = y(edge.toIndex);
            ctx.strokeStyle = colors[edge.laneIndex]!;
            ctx.setLineDash(dashPatterns[edge.laneIndex]!);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            const dy = Math.min(24, (y2 - y1) * 0.5);
            ctx.bezierCurveTo(x1, y1 + dy, x2, y2 - dy, x2, y2);
            ctx.stroke();
          }
        }

        ctx.setLineDash([]);
        for (let i = start; i < end; i++) {
          const lane = layout.lanes[i]!;
          const cx = x(lane);
          const cy = y(i);
          const laneIndex = lane % colors.length;
          const color = colors[laneIndex]!;
          const isActive = layout.shas[i] === activeSha;
          if (isActive) {
            ctx.beginPath();
            ctx.fillStyle = c().accentSoft;
            ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.beginPath();
          ctx.fillStyle = c().chrome;
          traceNode(laneIndex, cx, cy, isActive ? 6 : 5.5);
          ctx.fill();

          ctx.beginPath();
          ctx.fillStyle = color;
          traceNode(laneIndex, cx, cy, isActive ? 4.4 : 3.6);
          ctx.fill();
        }
      }}
    />
  );
}

export function History(props: { s: State; h: State["logState"] }) {
  const s = props.s,
    h = props.h;
  const showRaw = linkedSignal(() => {
    void h.pageError();
    return false;
  });
  const scrollTop = signal(0);
  const viewportHeight = signal(0);
  const graphLayout = createIncrementalGraphLayout(
    h.commits,
    () => false,
  );
  const win = createVirtualWindow(
    () => h.commits().length,
    () => dim.row,
    scrollTop,
    viewportHeight,
  );
  const visibleCommits = computed(() => {
    const { start, end } = win();
    return h.commits().slice(start, end);
  });
  const graphWidth = computed(() => Math.max(66, 24 + graphLayout().maxLane * 16));
  const activeIndex = computed(() => {
    const current = h.current();
    return current ? h.commits().indexOf(current) : -1;
  });
  const scopeItems = computed<SelectItem[]>(() => {
    const branchNames = s.overview()?.branches.map((b) => b.name) ?? [];
    return [
      { value: "scope:currentHead", title: "当前分支" },
      { value: "scope:allBranches", title: "全部分支" },
      ...branchNames.map((name) => ({ value: `branch:${name}`, title: name, group: "本地分支" })),
    ];
  });
  const scopeValue = computed(() => {
    if (h.scope() === "allBranches") return "scope:allBranches";
    if (h.scope() === "branch" && h.branch()) return `branch:${h.branch()}`;
    return "scope:currentHead";
  });
  return (
    <View style={{ ...fill, backgroundColor: c().chrome }}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 10 }}>
        <Select
          id="historyScopeSelect"
          accessibilityLabel="历史范围"
          items={scopeItems()}
          value={scopeValue()}
          width={132}
          density="md"
          disabled={!s.capabilities.historyFilter}
          onChange={(val) => {
            if (val === "scope:allBranches") h.setScope("allBranches", null);
            else if (val.startsWith("branch:")) h.setScope("branch", val.slice("branch:".length));
            else h.setScope("currentHead", null);
          }}
        />
        <View style={{ ...fill, maxWidth: 340 }}>
          <Search value={h.query} id="historySearch" hint="搜索提交说明、作者或 SHA" />
        </View>
      </PanelHeader>
      {h.pending() && !h.commits().length && !h.query() ? (
        <View testID="historyListSkeleton" style={fill}>
          <Skeleton log />
        </View>
      ) : (
        <Scroll
          style={{ ...fill, paddingVertical: 4 }}
          smoothWheel
          onLayout={(e) => {
            const height = e.bounds.size.height;
            if (height > 0 && height !== viewportHeight()) viewportHeight.set(height);
          }}
          onScroll={(e) => {
            const y = Math.max(0, e.offset.y);
            if (y !== scrollTop()) scrollTop.set(y);
            const height = e.size.height;
            if (height > 0 && height !== viewportHeight()) viewportHeight.set(height);
            if (h.next() != null && !h.pageError() && e.offset.y + e.size.height >= e.contentSize.height - 80) h.more();
          }}
        >
          <View style={{ flexDirection: "row", paddingHorizontal: 12 }}>
            <View style={{ width: graphWidth() }}>
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              <Graph
                layout={graphLayout()}
                start={win().start}
                end={win().end}
                activeSha={h.current()?.fullSha}
              />
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
            </View>
            <View style={fill}>
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              {visibleCommits().map((item, offset) => {
                const index = win().start + offset;
                const active = () => h.current() === item;
                const lane = () => graphLayout().lanes[index] ?? item.lane;
                const isHead = () =>
                  !!s.overview()?.head.commit && item.fullSha === s.overview()!.head.commit;
                const refLabel = () =>
                  isHead()
                    ? ["HEAD", ...item.refs].join(" · ")
                    : item.refs.join(" · ");
                const rowLabel = () =>
                  [
                    item.subject,
                    refLabel() ? `分支 ${refLabel()}` : null,
                    `轨道 ${lane() + 1}`,
                    item.author,
                    item.time,
                    item.sha,
                  ]
                    .filter(Boolean)
                    .join("，");
                return (
                  <View
                    role="button"
                    focusable
                    accessibilityLabel={rowLabel()}
                    onPress={() => {
                      h.sha.set(item.fullSha);
                    }}
                    style={{
                      ...row,
                      height: dim.row,
                      gap: 10,
                      paddingHorizontal: 10,
                      borderRadius: dim.radius,
                      borderCurve: "continuous",
                      backgroundColor: active() ? c().selected : "transparent",
                      cursor: "pointer",
                      ...feedback("row", "background-color"),
                    }}
                    hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                  >
                    <Text
                      style={{
                        ...fill,
                        ...font(13, active() ? c().ink : c().ink2),
                        fontWeight: active() ? 500 : 400,
                        numberOfLines: 1,
                      }}
                    >
                      {item.subject}
                    </Text>
                    {isHead() || item.refs.length ? (
                      <Badge
                        label={isHead() ? ["HEAD", ...item.refs].join(" · ") : item.refs.join("  ")}
                        tone={isHead() ? "accent" : "neutral"}
                        mono
                        bordered
                        size={10.5}
                        style={{
                          maxWidth: 156,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          ...(isHead() ? {} : { backgroundColor: "transparent", borderColor: c().line }),
                        }}
                      />
                    ) : null}
                    <Text style={{ ...font(12, c().ink3), width: 58, numberOfLines: 1 }}>{item.author}</Text>
                    <Text style={{ ...font(11.5, c().ink3), ...tabular, width: 76, textAlign: "right" }}>
                      {item.time}
                    </Text>
                    <Text style={{ ...monoFont(11.5, c().ink3), width: 56, textAlign: "right" }}>{item.sha}</Text>
                  </View>
                );
              })}
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
              {!h.commits().length && !h.pending() && !h.pageError() ? (
                <View style={{ alignItems: "center", justifyContent: "center", padding: 28, gap: 10 }}>
                  <View style={{ width: 22, height: 1, backgroundColor: c().lineStrong }} />
                  <Text style={{ ...font(13, c().ink3), textAlign: "center" }}>
                    {h.query() ? "没有匹配的提交" : "暂无提交"}
                  </Text>
                </View>
              ) : null}
              <SlidingActiveBar index={activeIndex()} row={{ height: dim.row }} inset={8} left={0} />
            </View>
          </View>
          {h.pending() ? <Text style={{ ...font(12, c().ink3), padding: 12 }}>正在读取历史…</Text> : null}
          {h.pageError() ? (
            <Banner tone="danger" style={{ gap: 6 }}>
              <View style={{ ...row, gap: 10 }}>
                <View style={{ ...fill, gap: 2 }}>
                  <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500 }}>
                    {h.pageError()!.reason}
                  </Text>
                  {h.pageError()!.nextStep ? (
                    <Text style={{ ...font(12, c().ink2), lineHeight: 17 }}>
                      {h.pageError()!.nextStep}
                    </Text>
                  ) : null}
                </View>
                {h.pageError()!.diagnostics ? (
                  <Btn
                    id="toggleHistoryDiagnostics"
                    label={showRaw() ? "收起原始输出" : "查看原始输出"}
                    size={12}
                    framed
                    density="sm" style={{ backgroundColor: c().surface }}
                    onPress={() => showRaw.set(!showRaw())}
                  />
                ) : null}
                <Btn
                  id="retryHistory"
                  label="重试加载历史"
                  size={12}
                  framed
                  density="sm" style={{ backgroundColor: c().surface }}
                  onPress={h.more}
                />
              </View>
              <Collapse open={showRaw() && !!h.pageError()!.diagnostics}>
                <View
                  style={{
                    ...border(dim.radius),
                    borderColor: c().line,
                    backgroundColor: c().canvas,
                    padding: 10,
                    marginTop: 2,
                  }}
                >
                  <Scroll style={{ maxHeight: 120 }} smoothWheel>
                    <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>
                      {h.pageError()!.diagnostics}
                    </Text>
                  </Scroll>
                </View>
              </Collapse>
            </Banner>
          ) : null}
          {!h.pending() && !h.pageError() && h.scanTruncated() ? (
            <Text
              testID="historyScanTruncated"
              style={{ ...font(11.5, c().ink3), paddingHorizontal: 14, paddingVertical: 8 }}
            >
              已达到 50,000 条提交扫描上限，请缩小搜索范围或按分支筛选
            </Text>
          ) : null}
          {!h.pending() && !h.pageError() && h.next() != null ? (
            <Btn label="加载更多提交" onPress={h.more} />
          ) : null}
        </Scroll>
      )}
    </View>
  );
}

export function SidebarCommitCard(props: { s: State }) {
  const h = props.s.logState;
  const fullMessage = computed(() => {
    const current = h.current();
    if (!current) return "";
    const detailInfo = h.info();
    if (detailInfo && detailInfo.commit.id === current.fullSha) {
      return detailInfo.commit.message;
    }
    return h.currentSummary()?.message ?? current.subject;
  });
  const message = computed(() => splitCommitMessage(fullMessage()));
  return (
    <View>
      {h.current() ? (
        <View
          testID="historyCommitCard"
          style={{
            paddingHorizontal: dim.barInset,
            paddingTop: 11,
            paddingBottom: 11,
            gap: 8,
            backgroundColor: c().chrome,
            borderTopWidth: 1,
            borderColor: c().line,
          }}
        >
          <Scroll style={{ maxHeight: 140 }} smoothWheel>
            <View
              role="button"
              focusable
              tooltip="点击复制提交说明"
              onPress={() => void props.s.copy(fullMessage())}
              style={{
                gap: 5,
                paddingVertical: 2,
                borderRadius: dim.radiusSm,
                borderCurve: "continuous",
                cursor: "pointer",
                ...feedback("row", "background-color"),
              }}
              hoverStyle={{ backgroundColor: c().hover }}
              focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
            >
              <Text style={{ ...font(13.5, c().ink), fontWeight: 600, lineHeight: 19 }}>
                {message().subject || "(无提交说明)"}
              </Text>
              {message().body ? <Text style={{ ...font(12, c().ink2), lineHeight: 18 }}>{message().body}</Text> : null}
            </View>
          </Scroll>
          <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
            <View style={{ ...row, ...fill, gap: 5 }}>
              <Text style={{ ...font(11.5, c().ink2), fontWeight: 500, numberOfLines: 1, flexShrink: 1 }}>
                {h.current()!.author}
              </Text>
              <Text style={font(11, c().ink3)}>·</Text>
              <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>
                {h.current()!.date}
              </Text>
            </View>
            <Btn
              id="copyCommitSha"
              tip="点击复制完整提交 ID"
              density="xs"
              style={{
                paddingHorizontal: 5,
                flexShrink: 0,
              }}
              onPress={() => void props.s.copy(h.current()!.fullSha)}
            >
              <Text style={{ ...monoFont(11, c().ink3), fontWeight: 400, numberOfLines: 1 }}>
                {h.current()!.sha}
              </Text>
            </Btn>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function SidebarHistoryDetailError(props: { s: State; error: GitError; footer?: JSX.Element | null }) {
  const h = props.s.logState;
  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: dim.barInset, gap: 8 }}>
        <Text style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
          改动文件
        </Text>
      </PanelHeader>
      <EmptyState
        testID="sidebarHistoryDetailError"
        tone="danger"
        divider={false}
        label="提交文件读取失败"
        style={{ ...fill, paddingHorizontal: 20 }}
        actionId="retrySidebarHistoryDetail"
        actionLabel="重试读取"
        onAction={h.retryDetail}
      >
        <Text style={{ ...font(12, c().ink2), lineHeight: 17, textAlign: "center" }}>
          {props.error.reason}
        </Text>
      </EmptyState>
      {props.footer ?? null}
    </View>
  );
}
