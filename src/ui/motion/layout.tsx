import { LayoutAnimation, reduceMotion, type JSX, type ViewStyle } from "nsh";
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

// 对下一次小范围真实布局提交启用原生 LayoutAnimation（如小目录展开、少量列表项增删）。
// 仅在非 reducedMotion 且变更项数在安全阈值内时触发，不用于窗口缩放、分栏拖拽和大列表刷新。
export function animateNextLayout(options?: {
  itemDelta?: number;
  mode?: "spring" | "ease";
  onEnd?: () => void;
}) {
  if (reduceMotion()) return;
  if (options?.itemDelta !== undefined && Math.abs(options.itemDelta) > LAYOUT_ANIMATION_MAX_ITEMS) {
    return;
  }
  if (options?.mode === "spring") {
    const { stiffness, damping, mass } = motionSpring.layout;
    LayoutAnimation.configureNext(
      {
        duration: motionDuration.layout,
        create: { type: "bezier", property: "opacity", duration: motionDuration.content, bezier: curveTuple("enter") },
        update: { type: "spring", stiffness, damping, mass },
        delete: { type: "bezier", property: "opacity", duration: motionDuration.popupExit, bezier: curveTuple("exit") },
      },
      options?.onEnd,
    );
    return;
  }
  LayoutAnimation.configureNext(
    {
      duration: motionDuration.layout,
      create: { type: "bezier", property: "opacity", duration: motionDuration.content, bezier: curveTuple("enter") },
      update: { type: "bezier", duration: motionDuration.layout, bezier: curveTuple("standard") },
      delete: { type: "bezier", property: "opacity", duration: motionDuration.popupExit, bezier: curveTuple("exit") },
    },
    options?.onEnd,
  );
}
