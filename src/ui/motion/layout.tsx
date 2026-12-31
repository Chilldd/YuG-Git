import {
  LayoutAnimation,
  reduceMotion,
  type JSX,
  type LayoutAnimationAnimation,
  type ViewRef,
  type ViewStyle,
} from "nsh";
import { Collapsible } from "nsh/base";
import { curveTuple, motionDuration, motionSpring } from "./tokens";

// 小范围布局动画阈值：超过该变化量时跳过布局动画直接更新，保证大列表/大目录树流畅性。
export const LAYOUT_ANIMATION_MAX_ITEMS = 12;

export interface ListKeyDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly affectedCount: number;
  readonly reordered: boolean;
}

// 计算两组稳定业务身份之间的真实差异：同时识别新增、删除与同长替换/重排，避免仅凭长度差误判。
export function diffStableKeys(
  prevKeys: readonly string[],
  nextKeys: readonly string[],
): ListKeyDiff {
  const prevSet = new Set(prevKeys);
  const nextSet = new Set(nextKeys);
  const added: string[] = [];
  const removed: string[] = [];
  for (const key of nextKeys) {
    if (!prevSet.has(key)) added.push(key);
  }
  for (const key of prevKeys) {
    if (!nextSet.has(key)) removed.push(key);
  }
  // 检查留存项的相对顺序是否变化（排除纯新增/删除导致的索引顺移）。
  let reordered = false;
  if (prevKeys.length > 0 && nextKeys.length > 0) {
    let prevPos = 0;
    for (const key of nextKeys) {
      if (!prevSet.has(key)) continue;
      while (prevPos < prevKeys.length && !nextSet.has(prevKeys[prevPos]!)) {
        prevPos++;
      }
      if (prevKeys[prevPos] !== key) {
        reordered = true;
        break;
      }
      prevPos++;
    }
  }
  const affectedCount = added.length + removed.length + (reordered ? Math.min(prevKeys.length, nextKeys.length) : 0);
  return { added, removed, affectedCount, reordered };
}

// 判断小范围列表数据更新是否适合触发局部布局补位动画。
export function shouldAnimateListLayout(
  prevKeys: readonly string[],
  nextKeys: readonly string[],
  options: {
    maxItems: number;
    maxAffected?: number;
    allowReorder?: boolean;
  },
): ListKeyDiff | null {
  if (reduceMotion()) return null;
  if (prevKeys.length === 0 || nextKeys.length === 0) return null;
  if (Math.max(prevKeys.length, nextKeys.length) > options.maxItems) return null;
  const diff = diffStableKeys(prevKeys, nextKeys);
  if (diff.affectedCount === 0) return null;
  if (diff.reordered && !options.allowReorder) return null;
  const limit = options.maxAffected ?? LAYOUT_ANIMATION_MAX_ITEMS;
  if (diff.affectedCount > limit) return null;
  return diff;
}

// 原生 UI 线程高度弹簧展开/收起：下方内容自动平滑跟随，快速切换原生自动反向。
export function Collapse(p: { open: boolean; style?: ViewStyle; children: JSX.Element }) {
  return (
    <Collapsible
      open={p.open}
      reveal={!reduceMotion()}
      revealSpring={motionSpring.layout}
      style={p.style}
      content={p.children}
    />
  );
}

function resolveLayoutUpdate(mode: "spring" | "ease" | "sidebar"): LayoutAnimationAnimation {
  if (mode === "spring") {
    const { stiffness, damping, mass } = motionSpring.layout;
    return { type: "spring", stiffness, damping, mass };
  }
  if (mode === "sidebar") {
    return { type: "bezier", duration: motionDuration.sidebar, bezier: curveTuple("sidebar") };
  }
  return { type: "bezier", duration: motionDuration.layout, bezier: curveTuple("standard") };
}

// 对下一次小范围真实布局提交启用原生布局动画：
// - 优先使用 NSH 0.10.0 局部 ViewRef.animateLayout(transition)，严格将动画范围限定在目标容器子树与被推移兄弟节点，
//   不波及同一帧内其他区域的布局更新（例如右侧 Diff、顶栏或后台刷新）；
// - 仅在未提供 target 且确需跨容器全局布局联动时，回退至 LayoutAnimation.configureNext。
export function animateNextLayout(options?: {
  target?: ViewRef | null;
  itemDelta?: number;
  mode?: "spring" | "ease" | "sidebar";
  onEnd?: () => void;
}) {
  if (reduceMotion()) return;
  if (options?.itemDelta !== undefined && Math.abs(options.itemDelta) > LAYOUT_ANIMATION_MAX_ITEMS) {
    return;
  }
  const update = resolveLayoutUpdate(options?.mode ?? "ease");
  if (options?.target) {
    options.target.animateLayout(update);
    return;
  }
  LayoutAnimation.configureNext(
    {
      duration: motionDuration.layout,
      create: {
        type: "bezier",
        property: "opacity",
        duration: motionDuration.content,
        bezier: curveTuple("enter"),
      },
      update,
      delete: {
        type: "bezier",
        property: "opacity",
        duration: motionDuration.popupExit,
        bezier: curveTuple("exit"),
      },
    },
    options?.onEnd,
  );
}
