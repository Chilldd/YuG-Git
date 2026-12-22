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

// 局部单行数字/标签过渡：
// - 固定容器稳定不撑开相邻元素，搭配 tabular-nums 防止数字跳动。
// - 有明确方向时沿纵向轻幅滚动（4px / 115ms），无方向时极轻原位微淡入。
// - 快速更新时中断上次动画并从新位置直接过渡，绝不阻断业务状态即时更新。
export function DirectionalLabel(p: {
  value: string;
  direction?: number;
  style?: ViewStyle;
  children: JSX.Element;
}) {
  const motion = createMotion();
  let previous = p.value;
  let running: CompositeAnimation | undefined;

  effect(() => {
    const next = p.value;
    if (next === previous) return;
    previous = next;
    running?.stop();
    running = undefined;
    if (reduceMotion()) {
      motion.reset();
      return;
    }
    const dir = Math.sign(p.direction ?? 0);
    const shift = dir * motionDistance.small;
    const easing = curveTuple("enter");
    const duration = motionDuration.label;
    motion.opacity.set(motionOpacity.labelStart);
    motion.translateY.set(shift);
    const anim = Animated.parallel([
      Animated.timing(motion.opacity, { toValue: motionOpacity.visible, duration, easing }),
      Animated.timing(motion.translateY, { toValue: motionDistance.none, duration, easing }),
    ]);
    running = anim;
    void anim.start();
  });

  cleanup(() => {
    running?.stop();
    motion.stop();
  });

  return (
    <View style={{ overflow: "hidden", ...p.style }}>
      <View style={motion.style}>{p.children}</View>
    </View>
  );
}

// 极轻量独立内容淡入（仅用于确有必要表达次级视图切换的场景，例如工作树详情与新建表单切换）。
// 不进行任何位移、缩放或双画面重叠，不用于 Diff 代码区域、文件列表与工作区主面板。
export function ContentFade(p: {
  value: string;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const motion = createMotion();
  let previous = p.value;
  let running: CompositeAnimation | undefined;

  effect(() => {
    const next = p.value;
    if (next === previous) return;
    previous = next;
    running?.stop();
    running = undefined;
    if (reduceMotion()) {
      motion.reset();
      return;
    }
    motion.opacity.set(motionOpacity.contentStart);
    const anim = Animated.timing(motion.opacity, {
      toValue: motionOpacity.visible,
      duration: motionDuration.content,
      easing: curveTuple("enter"),
    });
    running = anim;
    void anim.start();
  });

  cleanup(() => {
    running?.stop();
    motion.stop();
  });

  return <View style={{ ...p.style, ...motion.style }}>{p.children}</View>;
}
