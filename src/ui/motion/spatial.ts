import {
  cleanup,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  type TransformStep,
  type ViewStyle,
} from "nsh";
import {
  curveTuple,
  motionDuration,
  motionOpacity,
  motionScale,
  motionSpring,
  type SpringPreset,
} from "./tokens";
import { springTransition } from "./interaction";

const POSITION_EPSILON = 0.25;

export interface HorizontalRect {
  x: number;
  width: number;
}

// 跟踪用户是否已主动改变选中项，避免初次挂载与初始状态恢复播放多余飞入动画。
export function createSelectionGate<T extends number | string | boolean>(
  active: () => T,
  onSelect: (key: T) => void,
) {
  const initial = active();
  const moved = signal(false);
  return {
    animate: () => moved() || (initial !== "" && active() !== initial),
    select(key: T) {
      moved.set(true);
      onSelect(key);
    },
  };
}

// 水平滑动指示器（导航下划线、分段控件背板）：
// - 基于持续存在的 AnimatedValue 在原生 UI 线程驱动 transform，支持随时中断与速度保留；
// - 相同 key 且目标值未变化时直接跳过，避免重复布局测量或无关 signal 触发打断正在滑行的弹簧；
// - 相同 key 但真实布局变化（窗口缩放、侧栏拖拽）时直接 .set() 即时贴合，彻底消除漂移；
// - 运行中途开启 reducedMotion 时立即 .set() 归位终态。
export function createSlidingIndicator(options: {
  key: () => string | number;
  rect: () => HorizontalRect | undefined;
  inset?: () => number;
  baseWidth?: () => number;
  animate?: () => boolean;
  spring?: SpringPreset;
  reduced?: () => boolean;
}) {
  const x = createAnimatedValue(0);
  const scaleX = createAnimatedValue(0);
  const opacity = createAnimatedValue(motionOpacity.hidden);
  const isReduced = options.reduced ?? reduceMotion;

  let initialized = false;
  let lastVisible = false;
  let lastKey: string | number | undefined;
  let pendingKey: string | number | undefined;
  let lastTargetX = 0;
  let lastTargetWidth = 0;
  let lastBase = 100;

  effect(() => {
    const reduced = isReduced();
    const rect = options.rect();
    const key = options.key();
    const inset = options.inset?.() ?? 0;
    const base = Math.max(1, options.baseWidth?.() ?? 100);
    const shouldAnimate = options.animate ? options.animate() : true;

    if (!rect || rect.width <= 0) {
      // 仓库标签可能晚一帧才完成测量。保留上次落点和选择，等新位置到达再滑过去。
      if (lastVisible && key !== "" && shouldAnimate && !reduced) return;
      opacity.set(motionOpacity.hidden);
      lastVisible = false;
      pendingKey = undefined;
      if (initialized) {
        lastKey = key;
      }
      return;
    }

    const targetX = rect.x + inset;
    const targetWidth = Math.max(0, rect.width - inset * 2);
    const targetScale = targetWidth / base;

    if (reduced) {
      x.set(targetX);
      scaleX.set(targetScale);
      opacity.set(motionOpacity.visible);
      initialized = true;
      lastVisible = true;
      lastKey = key;
      pendingKey = undefined;
      lastTargetX = targetX;
      lastTargetWidth = targetWidth;
      lastBase = base;
      return;
    }

    const keyChanged = initialized && lastKey !== undefined && key !== lastKey;
    const targetSame =
      initialized &&
      lastVisible &&
      Math.abs(targetX - lastTargetX) <= POSITION_EPSILON &&
      Math.abs(targetWidth - lastTargetWidth) <= POSITION_EPSILON &&
      Math.abs(base - lastBase) <= POSITION_EPSILON;

    // key 已切换但新 rect 尚未同步到达（非 batch 更新或晚一帧测量）：
    // 记录待切换的 pendingKey，避免提前消耗 keyChanged 导致随后 rect 到达时被误判为同 key 瞬移。
    if (keyChanged && targetSame) {
      pendingKey = key;
      lastKey = key;
      return;
    }

    // 同一 key 且目标位置与尺寸均未变化：跳过更新，绝不打断正在滑行的弹簧动画。
    if (!keyChanged && targetSame) {
      return;
    }

    const animateMove = (keyChanged || pendingKey === key) && shouldAnimate && lastVisible;
    pendingKey = undefined;

    if (!initialized || !animateMove) {
      x.set(targetX);
      scaleX.set(targetScale);
      opacity.set(motionOpacity.visible);
    } else {
      const spring = motionSpring[options.spring ?? "responsive"];
      opacity.set(motionOpacity.visible);
      void x.spring(targetX, spring);
      void scaleX.spring(targetScale, spring);
    }

    initialized = true;
    lastVisible = true;
    lastKey = key;
    lastTargetX = targetX;
    lastTargetWidth = targetWidth;
    lastBase = base;
  });

  cleanup(() => {
    void x.stop();
    void scaleX.stop();
    void opacity.stop();
  });

  const transform: TransformStep[] = [{ translateX: x }, { scaleX }];

  return {
    x,
    scaleX,
    opacity,
    style: {
      transformOrigin: "left center",
      transform,
      opacity,
      pointerEvents: "none" as const,
    },
  };
}

// 纵向列表滑动选中条（文件列表、历史提交列表、工作树列表）：
// - 同一元素持续存在，仅通过 AnimatedValue 驱动 translateY / scaleY / opacity；
// - 相同行与目标位置重复触发不打断正在运行的弹簧；
// - 首次显示、行高变化或运行中途开启 reducedMotion 时立即落位终态。
export function createSlidingBar(options: {
  index: () => number;
  rowHeight: () => number;
  rowGap?: () => number;
  inset: () => number;
  spring?: SpringPreset;
  reduced?: () => boolean;
}) {
  const y = createAnimatedValue(0);
  const scaleY = createAnimatedValue(motionScale.indicatorHidden);
  const opacity = createAnimatedValue(motionOpacity.hidden);
  const isReduced = options.reduced ?? reduceMotion;

  let initialized = false;
  let wasVisible = false;
  let lastIndex = -1;
  let lastStep = 0;
  let lastTargetY = 0;

  effect(() => {
    const reduced = isReduced();
    const idx = options.index();
    const height = options.rowHeight();
    const gap = options.rowGap?.() ?? 0;
    const inset = options.inset();
    const step = height + gap;
    const visible = idx >= 0;

    if (!visible) {
      if (reduced || !initialized) {
        opacity.set(motionOpacity.hidden);
        scaleY.set(motionScale.indicatorHidden);
      } else if (wasVisible) {
        const spring = motionSpring[options.spring ?? "responsive"];
        void opacity.timing(motionOpacity.hidden, {
          duration: motionDuration.popupExit,
          easing: curveTuple("exit"),
        });
        void scaleY.spring(motionScale.indicatorHidden, spring);
      }
      wasVisible = false;
      lastIndex = -1;
      lastStep = step;
      return;
    }

    const targetY = idx * step + inset;

    if (reduced) {
      y.set(targetY);
      scaleY.set(motionScale.normal);
      opacity.set(motionOpacity.visible);
      initialized = true;
      wasVisible = true;
      lastIndex = idx;
      lastStep = step;
      lastTargetY = targetY;
      return;
    }

    const stepChanged = initialized && Math.abs(lastStep - step) > POSITION_EPSILON;
    if (
      initialized &&
      wasVisible &&
      idx === lastIndex &&
      !stepChanged &&
      Math.abs(targetY - lastTargetY) <= POSITION_EPSILON
    ) {
      return;
    }

    const shouldSpring = initialized && wasVisible && !stepChanged && idx !== lastIndex;

    if (!initialized || !wasVisible || stepChanged) {
      y.set(targetY);
      if (!initialized) {
        scaleY.set(motionScale.normal);
        opacity.set(motionOpacity.visible);
      } else {
        const spring = motionSpring[options.spring ?? "responsive"];
        void opacity.timing(motionOpacity.visible, {
          duration: motionDuration.content,
          easing: curveTuple("enter"),
        });
        void scaleY.spring(motionScale.normal, spring);
      }
    } else if (shouldSpring) {
      const spring = motionSpring[options.spring ?? "responsive"];
      opacity.set(motionOpacity.visible);
      scaleY.set(motionScale.normal);
      void y.spring(targetY, spring);
    }

    initialized = true;
    wasVisible = true;
    lastIndex = idx;
    lastStep = step;
    lastTargetY = targetY;
  });

  cleanup(() => {
    void y.stop();
    void scaleY.stop();
    void opacity.stop();
  });

  const transform: TransformStep[] = [{ translateY: y }, { scaleY }];

  return {
    y,
    scaleY,
    opacity,
    style: {
      transform,
      opacity,
      pointerEvents: "none" as const,
    },
  };
}

// 折叠/展开箭头等旋转微交互样式。
export function rotateStyle(rotated: boolean, degrees = -90): ViewStyle {
  return {
    ...springTransition("snappy", "transform"),
    transform: rotated ? `rotate(${degrees}deg)` : "rotate(0deg)",
  };
}
