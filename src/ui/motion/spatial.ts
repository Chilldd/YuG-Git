import {
  cleanup,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  type TransformStep,
  type ViewStyle,
} from "nsh";
import { motionSpring, type SpringPreset } from "./tokens";
import { springTransition } from "./interaction";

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
// - 基于持续存在的 AnimatedValue 在原生 UI 线程驱动 transform，支持随时中断与速度保留。
// - 首次测量完成或同一 key 因窗口缩放/侧栏拖拽导致 rect 变化时直接 .set() 落位，彻底避免漂移。
// - 仅当目标 key 发生变化且允许动画时启动原生弹簧过渡。
export function createSlidingIndicator(options: {
  key: () => string | number;
  rect: () => HorizontalRect | undefined;
  inset?: () => number;
  baseWidth?: () => number;
  animate?: () => boolean;
  spring?: SpringPreset;
}) {
  const x = createAnimatedValue(0);
  const scaleX = createAnimatedValue(0);
  const opacity = createAnimatedValue(0);

  let initialized = false;
  let lastKey: string | number | undefined;

  effect(() => {
    const rect = options.rect();
    const key = options.key();
    const inset = options.inset?.() ?? 0;
    const base = Math.max(1, options.baseWidth?.() ?? 100);
    const shouldAnimate = options.animate ? options.animate() : true;
    const reduced = reduceMotion();

    if (!rect || rect.width <= 0) {
      opacity.set(0);
      if (initialized) {
        lastKey = key;
      }
      return;
    }

    const targetX = rect.x + inset;
    const targetWidth = Math.max(0, rect.width - inset * 2);
    const targetScale = targetWidth / base;

    const keyChanged = initialized && lastKey !== undefined && key !== lastKey;
    const animateMove = keyChanged && shouldAnimate && !reduced;

    if (!initialized || !animateMove) {
      x.set(targetX);
      scaleX.set(targetScale);
      opacity.set(1);
    } else {
      const spring = motionSpring[options.spring ?? "responsive"];
      opacity.set(1);
      void x.spring(targetX, spring);
      void scaleX.spring(targetScale, spring);
    }

    initialized = true;
    lastKey = key;
  });

  cleanup(() => {
    void x.stop();
    void scaleX.stop();
    void opacity.stop();
  });

  const transform: TransformStep[] = [{ translateX: x }, { scaleX }];

  return {
    style: {
      transformOrigin: "left center",
      transform,
      opacity,
      pointerEvents: "none" as const,
    },
  };
}

// 纵向列表滑动选中条（文件列表、历史提交列表、工作树列表）：
// - 同一元素持续存在，仅通过 AnimatedValue 驱动 translateY / scaleY / opacity。
// - 首次显示、行高变化（树/平铺切换或字体缩放）时直接 .set() 落位不漂移。
// - 连续切换行时在原生 UI 线程以弹簧平滑追踪，可随时中断反向。
export function createSlidingBar(options: {
  index: () => number;
  rowHeight: () => number;
  rowGap?: () => number;
  inset: () => number;
  spring?: SpringPreset;
}) {
  const y = createAnimatedValue(0);
  const scaleY = createAnimatedValue(0.25);
  const opacity = createAnimatedValue(0);

  let initialized = false;
  let wasVisible = false;
  let lastIndex = -1;
  let lastStep = 0;

  effect(() => {
    const idx = options.index();
    const height = options.rowHeight();
    const gap = options.rowGap?.() ?? 0;
    const inset = options.inset();
    const step = height + gap;
    const visible = idx >= 0;
    const reduced = reduceMotion();

    if (!visible) {
      if (reduced || !initialized) {
        opacity.set(0);
        scaleY.set(0.25);
      } else if (wasVisible) {
        const spring = motionSpring[options.spring ?? "responsive"];
        void opacity.timing(0, { duration: 90 });
        void scaleY.spring(0.25, spring);
      }
      wasVisible = false;
      lastIndex = -1;
      lastStep = step;
      return;
    }

    const targetY = idx * step + inset;
    const stepChanged = initialized && lastStep !== step;
    const shouldSpring = initialized && wasVisible && !stepChanged && idx !== lastIndex && !reduced;

    if (!initialized || !wasVisible || stepChanged || reduced) {
      y.set(targetY);
      if (reduced || !initialized) {
        scaleY.set(1);
        opacity.set(1);
      } else {
        const spring = motionSpring[options.spring ?? "responsive"];
        void opacity.timing(1, { duration: 100 });
        void scaleY.spring(1, spring);
      }
    } else if (shouldSpring) {
      const spring = motionSpring[options.spring ?? "responsive"];
      opacity.set(1);
      scaleY.set(1);
      void y.spring(targetY, spring);
    }

    initialized = true;
    wasVisible = true;
    lastIndex = idx;
    lastStep = step;
  });

  cleanup(() => {
    void y.stop();
    void scaleY.stop();
    void opacity.stop();
  });

  const transform: TransformStep[] = [{ translateY: y }, { scaleY }];

  return {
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
