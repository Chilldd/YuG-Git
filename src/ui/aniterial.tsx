// 重点业务图标的彩色分层果冻微动效实现。
// 几何路径与编排灵感源自 mizorewww/aniterial (MIT License, Copyright (c) 2026 mizorewww)，
// 并基于 NSH 原生 UI 线程 Animated.keyframes / Canvas 分层驱动，自动适配浅/深色主题与减弱动效偏好。

import {
  Animated,
  Canvas,
  Path2D,
  View,
  cleanup,
  createAnimatedValue,
  effect,
  reduceMotion,
  type CompositeAnimation,
  type Keyframe,
  type ViewStyle,
} from "nsh";
import { motionDuration } from "../design/motion";
import { palette as c } from "../design/theme";

export type AniterialIconName =
  | "home"
  | "diff"
  | "history"
  | "worktree"
  | "branch"
  | "archive"
  | "check"
  | "folder"
  | "sidebar";

const HOME_BODY_PATH =
  "M4 13Q4 11 5.6 9.7L11 5.3Q12 4.5 13 5.3L18.4 9.7Q20 11 20 13V18A3.5 3.5 0 0 1 16.5 21.5H15V17A3 3 0 0 0 9 17V21.5H7.5A3.5 3.5 0 0 1 4 18Z";
const HOME_ROOF_PATH =
  "M2.1 9.85 10.25 3.2Q12 1.8 13.75 3.2L21.9 9.85A1.65 1.65 0 0 1 19.82 12.41L12.9 6.8Q12 6.07 11.1 6.8L4.18 12.41A1.65 1.65 0 0 1 2.1 9.85Z";
const ARCHIVE_BIN_PATH = "M3 9h18v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z";
const CHECK_RIM_PATH = "M0 12.8 Q12 26.6 24 12.8 V24 H0Z";
const CHECK_TICK_PATH = "M7.2 12 10.5 15.5 17 8.5";
const FOLDER_BACK_PATH =
  "M1.75 6a3 3 0 0 1 3-3H8.4q1 0 1.7.7L12 5.6h7.25a3 3 0 0 1 3 3V17a3 3 0 0 1-3 3H4.75a3 3 0 0 1-3-3Z";
const FOLDER_FRONT_PATH =
  "M1.5 12a2.5 2.5 0 0 1 2.5-2.5h16a2.5 2.5 0 0 1 2.5 2.5v6a3 3 0 0 1-3 3h-15a3 3 0 0 1-3-3Z";
const BRANCH_FORK_PATH = "M6.5 16 C6.5 10.75 17.5 15 17.5 5.5";
const BRANCH_STEM_PATH = "M6.5 18.5V5.5";
const HISTORY_HANDS_PATH = "M14 7.4V12l3.5 2.2";
const TREE_LINE_TOP = "M5.5 6H18.5";
const TREE_LINE_BRANCH = "M12 6V15.5A2.5 2.5 0 0 0 14.5 18H18.5";
const DIFF_PLUS_PATH = "M15 11.5h5 M17.5 9v5";

interface LayerValues {
  tx: ReturnType<typeof createAnimatedValue>;
  ty: ReturnType<typeof createAnimatedValue>;
  sx: ReturnType<typeof createAnimatedValue>;
  sy: ReturnType<typeof createAnimatedValue>;
  rot: ReturnType<typeof createAnimatedValue>;
  style: ViewStyle;
}

function createLayer(origin: string): LayerValues {
  const tx = createAnimatedValue(0);
  const ty = createAnimatedValue(0);
  const sx = createAnimatedValue(1);
  const sy = createAnimatedValue(1);
  const rot = createAnimatedValue(0);
  return {
    tx,
    ty,
    sx,
    sy,
    rot,
    style: {
      position: "absolute",
      top: 0,
      left: 0,
      width: "100%",
      height: "100%",
      transformOrigin: origin,
      transform: [
        { translateX: tx },
        { translateY: ty },
        { scaleX: sx },
        { scaleY: sy },
        { rotate: rot },
      ],
      pointerEvents: "none",
    },
  };
}

function resetLayer(layer: LayerValues) {
  layer.tx.set(0);
  layer.ty.set(0);
  layer.sx.set(1);
  layer.sy.set(1);
  layer.rot.set(0);
}

function stopLayer(layer: LayerValues) {
  void layer.tx.stop();
  void layer.ty.stop();
  void layer.sx.stop();
  void layer.sy.stop();
  void layer.rot.stop();
}

function kf(
  val: ReturnType<typeof createAnimatedValue>,
  frames: Keyframe[],
  duration = motionDuration.jelly,
): CompositeAnimation {
  return Animated.keyframes(val, {
    duration,
    easing: "easeInOut",
    keyframes: frames,
  });
}

function scaledFrames(frames: readonly [number, number][], unit: number): Keyframe[] {
  return frames.map(([offset, value]) => ({ offset, value: value * unit }));
}

function rawFrames(frames: readonly [number, number][]): Keyframe[] {
  return frames.map(([offset, value]) => ({ offset, value }));
}

function layerOrigins(name: AniterialIconName): [string, string, string] {
  switch (name) {
    case "home":
      return ["50% 90%", "50% 46%", "50% 50%"];
    case "diff":
      return ["27% 52%", "73% 48%", "50% 50%"];
    case "history":
      return ["22% 50%", "58% 50%", "58.3% 50%"];
    case "worktree":
      return ["23% 25%", "77% 25%", "77% 75%"];
    case "branch":
      return ["27% 67%", "27% 77%", "50% 50%"];
    case "archive":
      return ["50% 92%", "50% 21%", "50% 50%"];
    case "check":
      return ["50% 50%", "44% 65%", "50% 50%"];
    case "folder":
      return ["50% 88%", "50% 54%", "50% 88%"];
    case "sidebar":
      return ["50% 50%", "14.5% 50%", "85.4% 50%"];
  }
}

function buildAnimation(
  name: AniterialIconName,
  layers: [LayerValues, LayerValues, LayerValues],
  unit: number,
): CompositeAnimation {
  const [l1, l2, l3] = layers;
  const dur = motionDuration.jelly;
  switch (name) {
    case "home":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.16, 1.08], [0.34, 0.94], [0.58, 1.05], [0.78, 0.98], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.16, 0.86], [0.34, 1.07], [0.58, 0.92], [0.78, 1.03], [1, 1]]), dur),
        kf(l1.ty, scaledFrames([[0, 0], [0.16, 0], [0.42, -1.4], [0.62, 0], [1, 0]], unit), dur),
        kf(l2.ty, scaledFrames([[0, 0], [0.24, 0.45], [0.48, -1.15], [0.68, 0.45], [0.84, -0.2], [1, 0]], unit), dur),
        kf(l2.rot, rawFrames([[0, 0], [0.2, 0], [0.46, -4], [0.62, 2.5], [0.82, 0], [1, 0]]), dur),
      ]);
    case "diff":
      return Animated.parallel([
        kf(l1.ty, scaledFrames([[0, 0], [0.14, -0.55], [0.36, 1.65], [0.58, -0.35], [0.8, 0], [1, 0]], unit), dur),
        kf(l1.sx, rawFrames([[0, 1], [0.14, 0.97], [0.36, 1.06], [0.58, 0.98], [0.8, 1], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.14, 1.04], [0.36, 0.82], [0.58, 1.04], [0.8, 1], [1, 1]]), dur),
        kf(l2.ty, scaledFrames([[0, 0], [0.2, 0], [0.36, 0.7], [0.56, -1.55], [0.76, 0.3], [1, 0]], unit), dur),
        kf(l2.sx, rawFrames([[0, 1], [0.2, 1], [0.36, 1.05], [0.56, 0.94], [0.76, 1.03], [1, 1]]), dur),
        kf(l2.sy, rawFrames([[0, 1], [0.2, 1], [0.36, 0.9], [0.56, 1.12], [0.76, 0.95], [1, 1]]), dur),
      ]);
    case "history":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.2, 1], [0.4, 0.56], [0.65, 1.16], [0.84, 0.95], [1, 1]]), dur),
        kf(l2.sx, rawFrames([[0, 1], [0.15, 1.05], [0.36, 0.95], [0.66, 1.03], [0.84, 0.99], [1, 1]]), dur),
        kf(l2.sy, rawFrames([[0, 1], [0.15, 0.89], [0.36, 1.06], [0.66, 0.96], [0.84, 1.01], [1, 1]]), dur),
        kf(l3.rot, rawFrames([[0, 0], [0.14, 14], [0.72, -372], [0.87, -356], [1, -360]]), dur),
      ]);
    case "worktree":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.12, 0.84], [0.24, 1.12], [0.38, 0.94], [0.52, 1], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.12, 1.08], [0.24, 0.86], [0.38, 1.05], [0.52, 1], [1, 1]]), dur),
        kf(l2.sx, rawFrames([[0, 1], [0.2, 1], [0.34, 0.78], [0.48, 1.11], [0.64, 0.94], [0.78, 1], [1, 1]]), dur),
        kf(l2.sy, rawFrames([[0, 1], [0.2, 1], [0.34, 0.84], [0.48, 0.9], [0.64, 1.08], [0.78, 1], [1, 1]]), dur),
        kf(l3.sx, rawFrames([[0, 1], [0.4, 1], [0.54, 0.78], [0.68, 1.1], [0.82, 0.95], [1, 1]]), dur),
        kf(l3.sy, rawFrames([[0, 1], [0.4, 1], [0.54, 0.74], [0.68, 1.1], [0.82, 0.94], [1, 1]]), dur),
      ]);
    case "branch":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.18, 0.78], [0.46, 1.1], [0.7, 0.95], [0.88, 1.02], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.18, 0.74], [0.46, 1.08], [0.7, 0.96], [0.88, 1.02], [1, 1]]), dur),
        kf(l1.ty, scaledFrames([[0, 0], [0.18, 1.1], [0.48, -0.55], [0.74, 0.15], [1, 0]], unit), dur),
        kf(l2.sx, rawFrames([[0, 1], [0.15, 1.09], [0.34, 0.96], [0.52, 1.02], [0.7, 1], [1, 1]]), dur),
        kf(l2.sy, rawFrames([[0, 1], [0.15, 0.87], [0.34, 1.05], [0.52, 0.98], [0.7, 1], [1, 1]]), dur),
      ]);
    case "archive":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.5, 1], [0.6, 1.06], [0.76, 0.97], [0.9, 1.01], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.5, 1], [0.6, 0.89], [0.76, 1.04], [0.9, 0.99], [1, 1]]), dur),
        kf(l2.ty, scaledFrames([[0, 0], [0.12, 0.6], [0.34, -1.85], [0.56, 1.35], [0.74, -0.45], [0.88, 0.15], [1, 0]], unit), dur),
        kf(l2.rot, rawFrames([[0, 0], [0.12, 0], [0.34, -5.5], [0.56, 0.5], [0.74, 1.5], [1, 0]]), dur),
      ]);
    case "check":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.16, 1.05], [0.38, 0.95], [0.62, 1.02], [0.82, 1], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.16, 0.87], [0.38, 1.07], [0.62, 0.98], [0.82, 1], [1, 1]]), dur),
        kf(l2.sx, rawFrames([[0, 1], [0.2, 0.72], [0.52, 1.15], [0.72, 0.96], [1, 1]]), dur),
        kf(l2.sy, rawFrames([[0, 1], [0.2, 0.72], [0.52, 1.15], [0.72, 0.96], [1, 1]]), dur),
      ]);
    case "folder":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.15, 1.04], [0.36, 0.98], [0.76, 1.01], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.15, 0.93], [0.36, 1.04], [0.76, 0.98], [1, 1]]), dur),
        kf(l2.ty, scaledFrames([[0, 0], [0.18, 0], [0.48, -2.8], [0.76, 0.4], [0.9, -0.12], [1, 0]], unit), dur),
        kf(l2.rot, rawFrames([[0, 0], [0.18, 0], [0.48, -5], [0.76, 1], [1, 0]]), dur),
        kf(l3.sx, rawFrames([[0, 1], [0.12, 1], [0.4, 1.07], [0.58, 1.04], [0.82, 0.99], [1, 1]]), dur),
        kf(l3.sy, rawFrames([[0, 1], [0.12, 1], [0.4, 0.72], [0.58, 0.78], [0.82, 1.04], [1, 1]]), dur),
      ]);
    case "sidebar":
      return Animated.parallel([
        kf(l1.sx, rawFrames([[0, 1], [0.28, 1], [0.38, 0.96], [0.68, 1.035], [0.86, 0.99], [1, 1]]), dur),
        kf(l1.sy, rawFrames([[0, 1], [0.28, 1], [0.38, 1.025], [0.68, 0.97], [0.86, 1.01], [1, 1]]), dur),
        kf(l2.sx, rawFrames([[0, 1], [0.27, 0.22], [0.36, 0.22], [0.65, 1.14], [0.82, 0.95], [1, 1]]), dur),
        kf(l2.sy, rawFrames([[0, 1], [0.27, 0.91], [0.36, 0.91], [0.65, 1.025], [0.82, 0.99], [1, 1]]), dur),
        kf(l3.sx, rawFrames([[0, 1], [0.06, 1], [0.33, 1.28], [0.36, 1.28], [0.64, 0.94], [0.85, 1.02], [1, 1]]), dur),
      ]);
  }
}

function drawLayer(
  ctx: Parameters<NonNullable<import("nsh").CanvasProps["draw"]>>[0],
  name: AniterialIconName,
  layerIndex: 0 | 1 | 2,
  size: number,
) {
  const t = c();
  const s = size / 24;
  ctx.scale(s, s);

  switch (name) {
    case "home":
      if (layerIndex === 0) {
        ctx.fillStyle = t.aniHomeBody;
        ctx.fill(new Path2D(HOME_BODY_PATH));
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniHomeRoof;
        ctx.fill(new Path2D(HOME_ROOF_PATH));
      }
      return;

    case "diff":
      if (layerIndex === 0) {
        ctx.fillStyle = t.aniDiffDel;
        ctx.beginPath();
        ctx.roundRect(1.5, 4.5, 10, 16, 3);
        ctx.fill();
        ctx.fillStyle = t.aniDiffGlyph;
        ctx.beginPath();
        ctx.roundRect(3.4, 11.5, 6.2, 2, 1);
        ctx.fill();
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniDiffAdd;
        ctx.beginPath();
        ctx.roundRect(12.5, 3.5, 10, 16, 3);
        ctx.fill();
        ctx.strokeStyle = t.aniDiffGlyph;
        ctx.lineWidth = 2;
        ctx.lineCap = "round";
        ctx.stroke(new Path2D(DIFF_PLUS_PATH));
      }
      return;

    case "history":
      if (layerIndex === 0) {
        ctx.fillStyle = t.aniHistoryTrail;
        ctx.beginPath();
        ctx.roundRect(2, 6.75, 3.25, 2, 1);
        ctx.roundRect(2, 15.25, 3.25, 2, 1);
        ctx.roundRect(0.75, 11, 3.5, 2, 1);
        ctx.fill();
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniHistoryDial;
        ctx.beginPath();
        ctx.arc(14, 12, 9, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = t.aniHistoryHand;
        ctx.lineWidth = 2.4;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke(new Path2D(HISTORY_HANDS_PATH));
      }
      return;

    case "worktree":
      if (layerIndex === 0) {
        ctx.strokeStyle = t.aniTreeLine;
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.stroke(new Path2D(TREE_LINE_TOP));
        ctx.stroke(new Path2D(TREE_LINE_BRANCH));
        ctx.fillStyle = t.aniTreeNode;
        ctx.beginPath();
        ctx.roundRect(1.75, 1.75, 7.5, 8.5, 2.5);
        ctx.fill();
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniTreeNode;
        ctx.beginPath();
        ctx.roundRect(14.75, 1.75, 7.5, 8.5, 2.5);
        ctx.fill();
      } else {
        ctx.fillStyle = t.aniTreeNode;
        ctx.beginPath();
        ctx.roundRect(14.75, 13.75, 7.5, 8.5, 2.5);
        ctx.fill();
      }
      return;

    case "branch":
      if (layerIndex === 0) {
        ctx.strokeStyle = t.aniBranchFork;
        ctx.lineWidth = 3.5;
        ctx.lineCap = "round";
        ctx.stroke(new Path2D(BRANCH_FORK_PATH));
        ctx.fillStyle = t.aniBranchFork;
        ctx.beginPath();
        ctx.arc(17.5, 5.5, 3.75, 0, Math.PI * 2);
        ctx.fill();
      } else if (layerIndex === 1) {
        ctx.strokeStyle = t.aniBranchStem;
        ctx.lineWidth = 3.5;
        ctx.lineCap = "round";
        ctx.stroke(new Path2D(BRANCH_STEM_PATH));
        ctx.fillStyle = t.aniBranchStem;
        ctx.beginPath();
        ctx.arc(6.5, 5.5, 3.75, 0, Math.PI * 2);
        ctx.arc(6.5, 18.5, 3.75, 0, Math.PI * 2);
        ctx.fill();
      }
      return;

    case "archive":
      if (layerIndex === 0) {
        ctx.fillStyle = t.aniArchiveBody;
        ctx.fill(new Path2D(ARCHIVE_BIN_PATH));
        ctx.fillStyle = t.aniArchiveGrip;
        ctx.beginPath();
        ctx.roundRect(8.25, 12.8, 7.5, 2.4, 1.2);
        ctx.fill();
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniArchiveLid;
        ctx.beginPath();
        ctx.roundRect(1.5, 2.5, 21, 5, 2.4);
        ctx.fill();
      }
      return;

    case "check":
      if (layerIndex === 0) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(12, 12, 10.5, 0, Math.PI * 2);
        ctx.fillStyle = t.aniCheckDisc;
        ctx.fill();
        ctx.clip();
        ctx.fillStyle = t.aniCheckRim;
        ctx.fill(new Path2D(CHECK_RIM_PATH));
        ctx.restore();
      } else if (layerIndex === 1) {
        ctx.strokeStyle = t.aniCheckTick;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke(new Path2D(CHECK_TICK_PATH));
      }
      return;

    case "folder":
      if (layerIndex === 0) {
        ctx.fillStyle = t.aniFolderBack;
        ctx.fill(new Path2D(FOLDER_BACK_PATH));
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniFolderPaper;
        ctx.beginPath();
        ctx.roundRect(3.5, 7.25, 17, 11.5, 2);
        ctx.fill();
      } else {
        ctx.fillStyle = t.aniFolderFront;
        ctx.fill(new Path2D(FOLDER_FRONT_PATH));
      }
      return;

    case "sidebar":
      if (layerIndex === 0) {
        ctx.fillStyle = t.aniSideFrame;
        ctx.beginPath();
        ctx.roundRect(1, 2.75, 22, 18.5, 5);
        ctx.fill();
      } else if (layerIndex === 1) {
        ctx.fillStyle = t.aniSideDrawer;
        ctx.beginPath();
        ctx.roundRect(3.5, 5.5, 4.5, 13, 2);
        ctx.fill();
      } else {
        ctx.fillStyle = t.aniSidePage;
        ctx.beginPath();
        ctx.roundRect(9, 5.5, 11.5, 13, 2);
        ctx.fill();
      }
      return;
  }
}

function hasThirdLayer(name: AniterialIconName): boolean {
  return name === "history" || name === "worktree" || name === "folder" || name === "sidebar";
}

export function AniterialIcon(p: {
  name: AniterialIconName;
  size?: number;
  playSeq?: () => number;
  playOnMount?: boolean;
  accessibilityLabel?: string;
  style?: ViewStyle;
}) {
  const dimSize = () => p.size ?? 20;
  const informative = () => !!p.accessibilityLabel;
  const [o1, o2, o3] = layerOrigins(p.name);
  const layers: [LayerValues, LayerValues, LayerValues] = [
    createLayer(o1),
    createLayer(o2),
    createLayer(o3),
  ];

  let activeAnim: CompositeAnimation | null = null;
  let lastSeq = p.playSeq ? p.playSeq() : 0;
  let mountedPlayed = false;

  function play() {
    if (reduceMotion()) return;
    activeAnim?.stop();
    for (const layer of layers) resetLayer(layer);
    const anim = buildAnimation(p.name, layers, dimSize() / 24);
    activeAnim = anim;
    void anim.start(({ finished }) => {
      if (activeAnim === anim) activeAnim = null;
      if (finished) {
        for (const layer of layers) resetLayer(layer);
      }
    });
  }

  effect(() => {
    const reduced = reduceMotion();
    if (reduced) {
      activeAnim?.stop();
      activeAnim = null;
      for (const layer of layers) resetLayer(layer);
      return;
    }
    if (p.playOnMount && !mountedPlayed) {
      mountedPlayed = true;
      play();
    }
    if (p.playSeq) {
      const seq = p.playSeq();
      if (seq !== lastSeq) {
        lastSeq = seq;
        if (seq > 0) play();
      }
    }
  });

  cleanup(() => {
    activeAnim?.stop();
    activeAnim = null;
    for (const layer of layers) stopLayer(layer);
  });

  const third = hasThirdLayer(p.name);

  return (
    <View
      role={informative() ? "image" : undefined}
      accessibilityLabel={p.accessibilityLabel}
      accessibilityElementsHidden={!informative()}
      importantForAccessibility={informative() ? "yes" : "no-hide-descendants"}
      style={{
        position: "relative",
        width: dimSize(),
        height: dimSize(),
        flexShrink: 0,
        pointerEvents: "none",
        ...p.style,
      }}
    >
      <View style={layers[0].style}>
        <Canvas
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ width: dimSize(), height: dimSize(), pointerEvents: "none" }}
          draw={(ctx) => drawLayer(ctx, p.name, 0, dimSize())}
        />
      </View>
      <View style={layers[1].style}>
        <Canvas
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ width: dimSize(), height: dimSize(), pointerEvents: "none" }}
          draw={(ctx) => drawLayer(ctx, p.name, 1, dimSize())}
        />
      </View>
      {third ? (
        <View style={layers[2].style}>
          <Canvas
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ width: dimSize(), height: dimSize(), pointerEvents: "none" }}
            draw={(ctx) => drawLayer(ctx, p.name, 2, dimSize())}
          />
        </View>
      ) : null}
    </View>
  );
}
