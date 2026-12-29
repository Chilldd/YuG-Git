import { Animated, Canvas, computed, reduceMotion, type AnimatedNode } from "nsh";
import { motionFeedback } from "../design/motion";
import { dim, palette as c } from "../design/theme";

const GRAPH_BUCKET_SIZE = 32;
const GRAPH_COLOR_COUNT = 6;

export type GraphCommit = { fullSha: string; lane: number; parents: string[] };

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
  readonly merges: ReadonlySet<number>;
  readonly shas: readonly string[];
  readonly lanes: readonly number[];
  readonly edgeBuckets: ReadonlyMap<number, readonly GraphEdge[]>;
  readonly maxLane: number;
  readonly count: number;
  readonly version: number;
};

// 翻页追加提交时增量扩展泳道与边索引；泳道编号由历史状态层统一计算，视图只负责增量绘制。
export function createIncrementalGraphLayout(items: () => readonly GraphCommit[]) {
  let merges = new Set<number>();
  let shas: string[] = [];
  let lanes: number[] = [];
  let positions = new Map<string, number>();
  let edgeBuckets = new Map<number, GraphEdge[]>();
  let pendingByParent = new Map<string, { fromIndex: number; fromLane: number }[]>();
  let nextEdgeId = 0;
  let maxLane = 0;
  let version = 0;
  let snapshot: GraphLayout | undefined;

  function reset() {
    merges = new Set();
    shas = [];
    lanes = [];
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

  function appendFrom(list: readonly GraphCommit[], startIndex: number) {
    for (let i = startIndex; i < list.length; i++) {
      const item = list[i]!;
      const lane = item.lane;
      shas.push(item.fullSha);
      if (item.parents.length > 1) merges.add(i);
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
    let isPrefix = list.length >= shas.length;
    if (isPrefix) {
      for (let i = 0; i < shas.length; i++) {
        const item = list[i]!;
        if (shas[i] !== item.fullSha || lanes[i] !== item.lane) {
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
      appendFrom(list, 0);
    } else {
      appendFrom(list, shas.length);
    }

    snapshot = {
      merges,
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

export function HistoryGraph(p: {
  layout: GraphLayout;
  start: number;
  end: number;
  activeSha?: string;
  headSha?: string;
  highlightShas?: ReadonlySet<string>;
  highlightProgress?: AnimatedNode;
  highlightPulse?: AnimatedNode;
  rowHeight?: number;
}) {
  const step = () => p.rowHeight ?? dim.row;
  return (
    <Canvas
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: Math.max(66, 24 + p.layout.maxLane * 16),
        height: Math.max(0, p.end - p.start) * step(),
      }}
      draw={(ctx) => {
        const layout = p.layout;
        const start = p.start;
        const end = Math.min(p.end, layout.count);
        const activeSha = p.activeSha;
        const highlightShas = p.highlightShas;
        const highlightProgress = p.highlightProgress;
        const highlightPulse = p.highlightPulse;
        const hasHighlights = !!highlightShas && highlightShas.size > 0 && !!highlightProgress;
        const reduced = reduceMotion();
        const rowHeight = step();
        if (end <= start) return;

        const colors = [
          c().graphLane1,
          c().graphLane2,
          c().graphLane3,
          c().graphLane4,
          c().graphLane5,
          c().graphLane6,
        ];
        const dashPatterns: number[][] = [[], [6, 4], [1.5, 3.5], [7, 3, 1.5, 3], [4, 4], [2, 3]];
        const traceNode = (shape: number, cx: number, cy: number, r: number) => {
          if (shape === 2) {
            const d = r * 1.15;
            ctx.moveTo(cx, cy - d);
            ctx.lineTo(cx + d, cy);
            ctx.lineTo(cx, cy + d);
            ctx.lineTo(cx - d, cy);
            ctx.closePath();
          } else {
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
          }
        };
        const x = (lane: number) => 12 + lane * 16;
        const y = (i: number) => (i - start + 0.5) * rowHeight;
        const glowAlpha = hasHighlights ? highlightProgress.mul(motionFeedback.graphRingMaxOpacity) : undefined;
        const edgeGlowAlpha = hasHighlights ? highlightProgress.mul(0.38) : undefined;
        const ringRadius =
          hasHighlights && highlightPulse && !reduced
            ? Animated.add(
                highlightPulse.mul(motionFeedback.graphRingExpandRadius),
                motionFeedback.graphRingBaseRadius,
              )
            : undefined;
        const ringAlpha =
          hasHighlights && highlightPulse && !reduced
            ? Animated.multiply(highlightProgress, Animated.add(highlightPulse.mul(-1), 1))
            : undefined;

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
            const dy = Math.min(rowHeight, (y2 - y1) * 0.65);
            const fromSha = layout.shas[edge.fromIndex];
            if (edgeGlowAlpha && fromSha && highlightShas!.has(fromSha)) {
              ctx.save();
              ctx.globalAlpha = edgeGlowAlpha;
              ctx.strokeStyle = colors[edge.laneIndex]!;
              ctx.setLineDash([]);
              ctx.lineWidth = 4;
              ctx.beginPath();
              ctx.moveTo(x1, y1);
              ctx.bezierCurveTo(x1, y1 + dy, x2, y2 - dy, x2, y2);
              ctx.stroke();
              ctx.restore();
            }
            const related = activeSha === fromSha || activeSha === layout.shas[edge.toIndex];
            ctx.globalAlpha = !activeSha || related ? 1 : 0.64;
            ctx.strokeStyle = colors[edge.laneIndex]!;
            ctx.setLineDash(dashPatterns[edge.laneIndex]!);
            ctx.lineWidth = related ? 2.25 : 1.5;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.bezierCurveTo(x1, y1 + dy, x2, y2 - dy, x2, y2);
            ctx.stroke();
          }
        }

        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        for (let i = start; i < end; i++) {
          const lane = layout.lanes[i]!;
          const cx = x(lane);
          const cy = y(i);
          const laneIndex = lane % colors.length;
          const color = colors[laneIndex]!;
          const sha = layout.shas[i]!;
          const isActive = sha === activeSha;
          const node = layout.merges.has(i) ? 2 : 0;
          const isHighlighted = hasHighlights && highlightShas!.has(sha);
          if (isHighlighted && glowAlpha) {
            ctx.save();
            ctx.globalAlpha = glowAlpha;
            ctx.beginPath();
            ctx.fillStyle = color;
            ctx.arc(cx, cy, 9.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
          if (isHighlighted && ringRadius && ringAlpha) {
            ctx.save();
            ctx.globalAlpha = ringAlpha;
            ctx.beginPath();
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
          if (isActive) {
            ctx.beginPath();
            ctx.fillStyle = c().graphActiveBg;
            ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.beginPath();
          ctx.fillStyle = c().graphNodeBg;
          traceNode(node, cx, cy, 6);
          ctx.fill();

          ctx.beginPath();
          ctx.fillStyle = color;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.75;
          traceNode(node, cx, cy, 3.75);
          if (isActive) ctx.fill();
          else ctx.stroke();
          if (sha === p.headSha) {
            ctx.beginPath();
            ctx.strokeStyle = c().graphHeadRing;
            ctx.lineWidth = 1.75;
            ctx.setLineDash([]);
            ctx.arc(cx, cy, 7, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }}
    />
  );
}
