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

function resolveLayoutUpdate(mode: "spring" | "ease"): LayoutAnimationAnimation {
  if (mode === "spring") {
    const { stiffness, damping, mass } = motionSpring.layout;
    return { type: "spring", stiffness, damping, mass };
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
  mode?: "spring" | "ease";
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
