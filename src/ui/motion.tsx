import {
  cleanup,
  createMotion,
  effect,
  reduceMotion,
  ShaderTransition,
  shadersAvailable,
  View,
  type JSX,
  type ViewStyle,
} from "nsh";
import { motionTokens } from "../design/theme";

// 等能量预乘交叉溶解 + 方向微滑，避免深色界面下单层 opacity 归零造成的黑闪。
const crossSlideShader = `
struct Uniforms {
  dir: f32,
  shift: f32,
  axis: f32,
};

fn ease_out_cubic(x: f32) -> f32 {
  let inv = 1.0 - clamp(x, 0.0, 1.0);
  return 1.0 - inv * inv * inv;
}

fn shade(uv: vec2f) -> vec4f {
  let p = clamp(nsh.progress, 0.0, 1.0);
  let move_t = ease_out_cubic(p);
  let fade_t = smoothstep(0.0, 1.0, p);

  let delta_px = uniforms.dir * uniforms.shift;
  let is_y = step(0.5, uniforms.axis);
  let step_uv = vec2f(
    (1.0 - is_y) * delta_px / max(nsh.size.x, 1.0),
    is_y * delta_px / max(nsh.size.y, 1.0),
  );

  let raw_to = uv - step_uv * (1.0 - move_t);
  let from_col = sample_from(uv);
  let to_col = sample_to(clamp(raw_to, vec2f(0.0), vec2f(1.0)));

  let fa = from_col.a * (1.0 - fade_t);
  let ta = to_col.a * fade_t;
  let out_a = fa + ta;
  let out_rgb = select(
    vec3f(0.0),
    (from_col.rgb * fa + to_col.rgb * ta) / max(out_a, 0.0001),
    out_a > 0.0001,
  );
  return vec4f(out_rgb, out_a);
}
`;

type MotionProps = {
  style?: ViewStyle;
  children: JSX.Element;
} & (
  | { scene: "reveal" }
  | { scene: "pane" | "label" | "list"; value: string; direction?: number }
  | { scene: "diff"; value: string; direction?: never }
);

// 场景固定，value 只标识正在查看的内容。刷新同一内容时不重播。
export function Motion(p: MotionProps) {
  if (p.scene === "reveal") return <Reveal style={p.style}>{p.children}</Reveal>;
  return p.scene === "label" ? LabelTransition(p) : ContentTransition(p);
}

type TransitionProps = Exclude<MotionProps, { scene: "reveal" }>;

function LabelTransition(p: TransitionProps) {
  return ContentTransition(p, "y");
}

function ContentTransition(p: TransitionProps, axis: "x" | "y" = "x") {
  const useShader = () => !reduceMotion() && shadersAvailable();
  const preset = () => motionTokens[p.scene === "list" && p.direction ? "pane" : p.scene];
  return (
    <ShaderTransition
      value={p.value}
      source={useShader() ? crossSlideShader : undefined}
      uniforms={
        useShader()
          ? {
              dir: p.direction ?? 0,
              shift: preset().shift,
              axis: axis === "y" ? 1 : 0,
            }
          : undefined
      }
      duration={reduceMotion() ? 0 : preset().duration}
      fallback={reduceMotion() ? "none" : "fade"}
      style={p.style}
    >
      {p.children}
    </ShaderTransition>
  );
}

function Reveal(p: { style?: ViewStyle; children: JSX.Element }) {
  const fade = createMotion();
  const { duration, shift } = motionTokens.reveal;
  effect(() => {
    if (reduceMotion()) return;
    void fade.play({ keyframes: { opacity: [0.5, 1], translateY: [shift, 0] }, duration, easing: "easeOut" });
    cleanup(() => fade.stop());
  });
  return <View style={{ ...p.style, ...fade.style }}>{p.children}</View>;
}

// 原生控件直接使用样式，避免额外容器改变布局、焦点和点击范围。
export function feedback(
  kind: keyof typeof motionTokens.feedback,
  property = "background-color, color, border-color, opacity, transform",
) {
  return {
    transitionProperty: property,
    transitionDuration: reduceMotion() ? 0 : motionTokens.feedback[kind],
    transitionTimingFunction: motionTokens.ease,
  };
}

export function springMotion(kind: "indicator" | "check") {
  if (reduceMotion()) return {};
  return {
    transitionProperty: kind === "check" ? "opacity, transform" : "all",
    transitionTimingFunction: kind === "check" ? motionTokens.springSnappy : motionTokens.spring,
  };
}

export const pulse = (kind: keyof typeof motionTokens.pulse) =>
  reduceMotion()
    ? {}
    : {
        animationName: "pulse" as const,
        animationDuration: motionTokens.pulse[kind],
        animationIterationCount: "infinite" as const,
      };

export const dialogAnimation = () => (reduceMotion() ? "none" : "fade");
