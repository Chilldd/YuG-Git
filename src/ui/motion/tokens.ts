import {
  motionCurve,
  motionDistance,
  motionDuration,
  motionEasing,
  motionFeedback,
  motionLoading,
  motionOpacity,
  motionScale,
  motionScrollbar,
  motionSpring,
  motionTokens,
  type SpringSpec,
} from "../../design/motion";

export {
  motionCurve,
  motionDistance,
  motionDuration,
  motionEasing,
  motionFeedback,
  motionLoading,
  motionOpacity,
  motionScale,
  motionScrollbar,
  motionSpring,
  motionTokens,
  type SpringSpec,
};

export type SpringPreset = keyof typeof motionSpring;
export type DurationPreset = keyof typeof motionDuration;
export type EasingPreset = keyof typeof motionEasing;

// 将结构化弹簧参数格式化为 NSH Style Transition 接受的 spring(k, d, m) 字符串。
export function formatSpringTiming(preset: SpringPreset): `spring(${string})` {
  const { stiffness, damping, mass } = motionSpring[preset];
  return mass === 1 ? `spring(${stiffness}, ${damping})` : `spring(${stiffness}, ${damping}, ${mass})`;
}

// 复制一份可变 4 元组以匹配 createMotion / Animated.timing 的 Easing 参数类型。
export function curveTuple(kind: keyof typeof motionCurve): [number, number, number, number] {
  const [x1, y1, x2, y2] = motionCurve[kind];
  return [x1, y1, x2, y2];
}
