import { cleanup, computed, effect, reduceMotion, signal, type ViewStyle } from "nsh";
import { motionLoading } from "./tokens";

// 延迟加载可见性：短于 delayMs (默认 120ms) 的请求不显示骨架屏或加载提示，避免闪烁。
// 通过递增请求序号与纯派生 computed 计算结果，不在 effect 同步体内写 signal，且 pending 变 false 时立即同步隐藏。
export function delayedLoading(pending: () => boolean, delayMs: number = motionLoading.delay) {
  let seq = 0;
  let activeSeq = 0;
  const readySeq = signal(0);

  effect(() => {
    if (!pending()) {
      activeSeq = 0;
      return;
    }
    const ticket = ++seq;
    activeSeq = ticket;
    const timer = setTimeout(() => {
      if (activeSeq === ticket) {
        readySeq.set(ticket);
      }
    }, delayMs);
    cleanup(() => {
      clearTimeout(timer);
      if (activeSeq === ticket) activeSeq = 0;
    });
  });

  return computed(() => {
    const ready = readySeq();
    return pending() && activeSeq !== 0 && ready === activeSeq;
  });
}

export type PulseKind = "busy" | "status" | "skeleton";

const pulseDuration: Record<PulseKind, number> = {
  busy: motionLoading.busyPulse,
  status: motionLoading.statusPulse,
  skeleton: motionLoading.skeletonPulse,
};

// 忙碌/状态点/骨架屏脉冲动画：开启减少动态效果时停止；限制帧率以降低持续绘制负载。
export function pulse(kind: PulseKind): ViewStyle {
  if (reduceMotion()) return {};
  return {
    animationName: "pulse",
    animationDuration: pulseDuration[kind],
    animationIterationCount: "infinite",
    animationFrameRate: motionLoading.pulseFrameRate,
  };
}

// 刷新等持续旋转指示器：开启减少动态效果时停止。
export function spin(): ViewStyle {
  if (reduceMotion()) return {};
  return {
    animationName: "spin",
    animationDuration: motionLoading.spinnerRotation,
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    animationFrameRate: motionLoading.spinnerFrameRate,
  };
}
