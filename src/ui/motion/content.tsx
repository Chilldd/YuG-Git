import {
  Animated,
  cleanup,
  createMotion,
  effect,
  reduceMotion,
  View,
  type CompositeAnimation,
  type JSX,
  type ViewStyle,
} from "nsh";
import {
  curveTuple,
  motionDuration,
  motionOpacity,
} from "./tokens";

// 极轻量独立内容淡入控制器：
// - 空闲态切换从 contentStart 平滑淡入；
// - 动画期间再次切换不重置透明度回起点，保持视觉连续并加速收敛至 1；
// - 运行中途开启减少动态效果时立即停止并归位 opacity=1。
export function createFadeMotion(options: {
  value: () => string;
  tab?: () => string;
  duration?: number;
  startOpacity?: number;
  ready?: () => boolean;
  reduced?: () => boolean;
}) {
  const motion = createMotion();
  const isReduced = options.reduced ?? reduceMotion;
  let previous = options.value();
  let previousTab = options.tab?.();
  let animating = false;
  let generation = 0;
  let running: CompositeAnimation | undefined;

  function stopRunning() {
    running?.stop();
    running = undefined;
  }

  effect(() => {
    const reduced = isReduced();
    const next = options.value();

    const tab = options.tab?.();
    // 异步内容就绪前保留上次显示的标识，避免在占位期间播完淡入。
    if (options.ready && !options.ready() && !reduced) return;
    if (reduced) {
      previous = next;
      previousTab = tab;
      if (animating || running) {
        generation++;
        stopRunning();
        animating = false;
      }
      motion.reset();
      return;
    }

    const tabChanged = tab !== previousTab;
    if (next === previous && !tabChanged) return;
    const initial = !previous && !tabChanged;
    previous = next;
    previousTab = tab;
    if (initial) return;

    const ticket = ++generation;
    const wasAnimating = animating;
    stopRunning();
    animating = true;

    if (!wasAnimating) {
      motion.opacity.set(options.startOpacity ?? motionOpacity.contentStart);
    }

    // 连续切换从当前透明度归位，避免反复变暗。
    const duration = tabChanged ? motionDuration.content : options.duration ?? motionDuration.content;
    const anim = Animated.timing(motion.opacity, {
      toValue: motionOpacity.visible,
      duration: wasAnimating ? motionDuration.press : duration,
      easing: curveTuple(options.tab ? "standard" : "enter"),
    });
    running = anim;
    void anim.start().then(({ finished }) => {
      if (ticket === generation && finished) {
        running = undefined;
        animating = false;
      }
    });
  });

  cleanup(() => {
    generation++;
    stopRunning();
    animating = false;
    motion.stop();
  });

  return motion;
}

// 数字和标签原位更新，保持文字基线不动。
export function FadeLabel(p: { value: string; style?: ViewStyle; children: JSX.Element }) {
  const motion = createFadeMotion({
    value: () => p.value,
    duration: motionDuration.label,
    startOpacity: motionOpacity.labelStart,
  });
  return <View style={{ overflow: "hidden", ...p.style, opacity: motion.opacity }}>{p.children}</View>;
}
