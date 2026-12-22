import { reduceMotion, type ViewStyle } from "nsh";
import {
  formatSpringTiming,
  motionDuration,
  motionEasing,
  motionScale,
  type SpringPreset,
} from "./tokens";

export type InteractionKind =
  | "press"
  | "hover"
  | "selection"
  | "release"
  | "field"
  | "status"
  | "icon";

const interactionTiming: Record<
  InteractionKind,
  { duration: number; easing: ViewStyle["transitionTimingFunction"] }
> = {
  press: { duration: motionDuration.press, easing: motionEasing.standard },
  hover: { duration: motionDuration.hover, easing: motionEasing.standard },
  selection: { duration: motionDuration.selection, easing: motionEasing.standard },
  release: { duration: motionDuration.release, easing: motionEasing.standard },
  field: { duration: motionDuration.selection, easing: motionEasing.standard },
  status: { duration: motionDuration.status, easing: motionEasing.standard },
  icon: { duration: motionDuration.release, easing: motionEasing.standard },
};

// 轻量交互反馈样式：直接作用于原生控件，不引入额外包装容器。
export function interactionTransition(
  kind: InteractionKind,
  property = "background-color, border-color, opacity, transform",
): Pick<ViewStyle, "transitionProperty" | "transitionDuration" | "transitionTimingFunction"> {
  const preset = interactionTiming[kind];
  return {
    transitionProperty: property,
    transitionDuration: reduceMotion() ? 0 : preset.duration,
    transitionTimingFunction: preset.easing,
  };
}

// 按压缩放反馈：文字按钮使用微幅缩放，纯图标/复选框略明显；按下时采用更短时长立即响应。
export function pressStyle(kind: "subtle" | "icon"): ViewStyle {
  if (reduceMotion()) return {};
  const scale = kind === "icon" ? motionScale.pressIcon : motionScale.pressSubtle;
  return {
    transform: `scale(${scale})`,
    ...interactionTransition("press", "background-color, border-color, opacity, transform"),
  };
}

// 原生 CSS Spring 属性过渡：用于勾选对勾、旋转图标等微交互状态反馈。
export function springTransition(
  preset: SpringPreset = "snappy",
  property = "transform, opacity",
): Pick<ViewStyle, "transitionProperty" | "transitionTimingFunction"> | Record<string, never> {
  if (reduceMotion()) return {};
  return {
    transitionProperty: property,
    transitionTimingFunction: formatSpringTiming(preset),
  };
}
