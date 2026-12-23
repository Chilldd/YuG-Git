import {
  Animated,
  cleanup,
  computed,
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
  motionDistance,
  motionDuration,
  motionOpacity,
} from "./tokens";

// 同一列表切换选中项时推导滚动方向；筛选、折叠或重新加载列表时返回 0。
export function indexDirection(items: () => readonly unknown[], index: () => number) {
  let previous = items();
  let position = index();
  return computed(() => {
    const current = items();
    const next = index();
    const direction =
      current === previous && position >= 0 && next >= 0 ? Math.sign(next - position) : 0;
    previous = current;
    position = next;
    return direction;
  });
}

// 根据数值增减自动推导滚动方向（增加 +1，减少 -1，初值或相等 0）。
export function numericDirection(value: () => number) {
  let initialized = false;
  let previous = 0;
  return computed(() => {
    const next = value();
    if (!initialized) {
      initialized = true;
      previous = next;
      return 0;
    }
    const direction = Math.sign(next - previous);
    previous = next;
    return direction;
  });
}

// 局部单行数字/标签控制器：
// - 空闲态首次变化：执行带方向的轻幅入场；
// - 动画进行中再次更新（高频连按）：不通过 set() 重置透明度或位移回起点，从当前实际值短时收敛至终态，避免频闪与回跳；
// - 始终订阅 reducedMotion：运行中途开启减少动态效果时立即停止动画并归位终态。
export function createDirectionalMotion(options: {
  value: () => string;
  direction?: () => number;
  reduced?: () => boolean;
}) {
  const motion = createMotion();
  const isReduced = options.reduced ?? reduceMotion;
  let previous = options.value();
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
    const dir = Math.sign(options.direction?.() ?? 0);

    if (reduced) {
      previous = next;
      if (animating || running) {
        generation++;
        stopRunning();
        animating = false;
      }
      motion.reset();
      return;
    }

    if (next === previous) return;
    previous = next;

    const ticket = ++generation;
    const wasAnimating = animating;
    stopRunning();
    animating = true;

    const easing = curveTuple("enter");
    if (!wasAnimating) {
      const shift = dir * motionDistance.small;
      motion.opacity.set(motionOpacity.labelStart);
      motion.translateY.set(shift);
    }

    const duration = wasAnimating ? motionDuration.press : motionDuration.label;
    const anim = Animated.parallel([
      Animated.timing(motion.opacity, { toValue: motionOpacity.visible, duration, easing }),
      Animated.timing(motion.translateY, { toValue: motionDistance.none, duration, easing }),
    ]);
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

// 局部单行数字/标签过渡：
// 固定容器稳定不撑开相邻元素，搭配 tabular-nums 防止数字跳动。
export function DirectionalLabel(p: {
  value: string;
  direction?: number;
  style?: ViewStyle;
  children: JSX.Element;
}) {
  const motion = createDirectionalMotion({
    value: () => p.value,
    direction: () => p.direction ?? 0,
  });

  return (
    <View style={{ overflow: "hidden", ...p.style }}>
      <View style={motion.style}>{p.children}</View>
    </View>
  );
}

// 极轻量独立内容淡入控制器：
// - 空闲态切换从 contentStart 平滑淡入；
// - 动画期间再次切换不重置透明度回起点，保持视觉连续并加速收敛至 1；
// - 运行中途开启减少动态效果时立即停止并归位 opacity=1。
export function createFadeMotion(options: {
  value: () => string;
  ready?: () => boolean;
  reduced?: () => boolean;
}) {
  const motion = createMotion();
  const isReduced = options.reduced ?? reduceMotion;
  let previous = options.value();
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

    // 异步内容就绪前保留上次显示的标识，避免在占位期间播完淡入。
    if (options.ready && !options.ready() && !reduced) return;
    if (reduced) {
      previous = next;
      if (animating || running) {
        generation++;
        stopRunning();
        animating = false;
      }
      motion.reset();
      return;
    }

    if (next === previous) return;
    previous = next;

    const ticket = ++generation;
    const wasAnimating = animating;
    stopRunning();
    animating = true;

    if (!wasAnimating) {
      motion.opacity.set(motionOpacity.contentStart);
    }

    const anim = Animated.timing(motion.opacity, {
      toValue: motionOpacity.visible,
      duration: wasAnimating ? motionDuration.press : motionDuration.content,
      easing: curveTuple("enter"),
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

// 极轻量独立内容淡入（仅用于确有必要表达次级视图切换的场景，例如工作树详情与新建表单切换）。
// 不进行任何位移、缩放或双画面重叠，不用于 Diff 代码区域、文件列表与工作区主面板。
export function ContentFade(p: {
  value: string;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const motion = createFadeMotion({ value: () => p.value });
  return <View style={{ ...p.style, ...motion.style }}>{p.children}</View>;
}
