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

fn ease_out_quad(x: f32) -> f32 {
  let inv = 1.0 - clamp(x, 0.0, 1.0);
  return 1.0 - inv * inv;
}

fn in_bounds(uv: vec2f) -> f32 {
  return step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
}

fn shade(uv: vec2f) -> vec4f {
  let p = clamp(nsh.progress, 0.0, 1.0);
  let move_t = ease_out_cubic(p);
  let fade_t = ease_out_quad(p);

  let delta_px = uniforms.dir * uniforms.shift;
  let is_y = step(0.5, uniforms.axis);
  let step_uv = vec2f(
    (1.0 - is_y) * delta_px / max(nsh.size.x, 1.0),
    is_y * delta_px / max(nsh.size.y, 1.0),
  );

  let raw_from = uv + step_uv * (0.35 * move_t);
  let raw_to = uv - step_uv * (1.0 - move_t);

  let from_col = sample_from(clamp(raw_from, vec2f(0.0), vec2f(1.0))) * in_bounds(raw_from);
  let to_col = sample_to(clamp(raw_to, vec2f(0.0), vec2f(1.0))) * in_bounds(raw_to);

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

export function ContentTransition(p: {
  value: string;
  direction?: number;
  axis?: "x" | "y";
  distance?: number;
  duration?: number;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const enabled = () => !reduceMotion() && shadersAvailable();
  return (
    <ShaderTransition
      value={p.value}
      source={enabled() ? crossSlideShader : undefined}
      uniforms={
        enabled()
          ? {
              dir: p.direction ?? 0,
              shift: p.distance ?? motionTokens.shiftPane,
              axis: p.axis === "y" ? 1 : 0,
            }
          : undefined
      }
      duration={enabled() ? (p.duration ?? motionTokens.base) : 0}
      fallback="none"
      style={p.style}
    >
      {p.children}
    </ShaderTransition>
  );
}

export function LabelTransition(p: {
  value: string;
  direction?: number;
  style?: ViewStyle;
  children: JSX.Element;
}) {
  return (
    <ContentTransition
      value={p.value}
      direction={p.direction ?? 1}
      axis="y"
      distance={motionTokens.shiftLabel}
      duration={motionTokens.fast}
      style={p.style}
    >
      {p.children}
    </ContentTransition>
  );
}

export function contentOpacity(...sources: (() => unknown)[]) {
  const fade = createMotion();
  effect(() => {
    for (const read of sources) read();
    if (reduceMotion()) return;
    void fade.play({ keyframes: { opacity: [0.35, 1], translateY: [4, 0] }, duration: motionTokens.fast, easing: "easeOut" });
  });
  cleanup(() => fade.stop());
  return fade.style;
}

export function Reveal(p: { style?: ViewStyle; children: JSX.Element }) {
  const motionStyle = contentOpacity();
  return <View style={{ ...p.style, ...motionStyle }}>{p.children}</View>;
}
