import {
  cleanup,
  computed,
  createMotion,
  effect,
  linkedSignal,
  reduceMotion,
  ShaderTransition,
  shadersAvailable,
  signal,
  View,
  windowSize,
  type AccessibilityRole,
  type JSX,
  type ShaderUniform,
  type ViewStyle,
} from "nsh";
import { Collapsible } from "nsh/base";
import { border, dim, motionTokens, palette } from "../design/theme";

// 代码和行号原位交接。上方先淡入，下方稍后跟上，不移动字形或分栏线。
const diffShader = `
struct Uniforms {
  background: vec4f,
  stagger: f32,
};

fn shade(uv: vec2f) -> vec4f {
  let start = uv.y * uniforms.stagger;
  let blend = smoothstep(start, start + 1.0 - uniforms.stagger, nsh.progress);
  let old = sample_from(uv);
  let next = sample_to(uv);
  let bg = uniforms.background.rgb;
  return vec4f(mix(mix(bg, old.rgb, old.a), mix(bg, next.rgb, next.a), blend), 1.0);
}
`;

// 按透明度混合两帧，保持共同的背景、行号和文字稳定。只移动新面板，序号沿纵向滚动。
const crossFadeShader = `
struct Uniforms {
  background: vec4f,
  offset: vec2f,
};

fn shade(uv: vec2f) -> vec4f {
  let p = clamp(nsh.progress, 0.0, 1.0);
  let remaining = (1.0 - p) * (1.0 - p);
  let blend = smoothstep(0.0, 1.0, 1.0 - remaining);
  let shift = uniforms.offset / max(nsh.size, vec2f(1.0));
  let old = sample_from(uv + vec2f(0.0, shift.y) * blend);
  let next = sample_to(uv - shift * remaining * remaining);

  let fromWeight = old.a * (1.0 - blend);
  let toWeight = next.a * blend;
  let bgWeight = (1.0 - fromWeight - toWeight) * uniforms.background.a;
  let alpha = fromWeight + toWeight + bgWeight;
  let rgb = old.rgb * fromWeight + next.rgb * toWeight + uniforms.background.rgb * bgWeight;
  return vec4f(rgb / max(alpha, 0.0001), alpha);
}
`;

// 对话框卡片打开时播放原生 GPU 缩放上浮入场，不阻塞首帧点击与键盘焦点。
export function DialogSurface(p: { open: boolean; style?: ViewStyle; children: JSX.Element | (JSX.Element | null)[] }) {
  const surface = createMotion();
  let wasOpen = false;
  effect(() => {
    const isOpen = p.open;
    const justOpened = isOpen && !wasOpen;
    wasOpen = isOpen;
    if (!justOpened || reduceMotion()) return;
    void surface.play({
      keyframes: { opacity: [0.4, 1], translateY: [8, 0], scale: [0.968, 1] },
      duration: motionTokens.dialog.duration,
      easing: "easeOut",
    });
  });
  cleanup(() => surface.stop());
  const boxStyle = (): ViewStyle => {
    const base = p.style ?? {};
    const { width: windowWidth, height: windowHeight } = windowSize();
    const maxWidth = Math.max(0, windowWidth - dim.overlayMargin * 2);
    const maxHeight = Math.max(0, windowHeight - dim.overlayMargin * 2);
    const width = base.width;
    const height = base.height;
    return {
      ...border(dim.radiusDialog),
      borderColor: palette().lineStrong,
      backgroundColor: palette().overlayBg,
      boxShadow: palette().dialogShadow,
      padding: dim.dialogPad,
      ...base,
      ...(width !== undefined
        ? { width: typeof width === "number" ? Math.min(width, maxWidth) : width }
        : {}),
      ...(height !== undefined
        ? { height: typeof height === "number" ? Math.min(height, maxHeight) : height }
        : {}),
      maxWidth: typeof base.maxWidth === "number" ? Math.min(base.maxWidth, maxWidth) : maxWidth,
      maxHeight: typeof base.maxHeight === "number" ? Math.min(base.maxHeight, maxHeight) : maxHeight,
      overflow: base.overflow ?? "hidden",
    };
  };
  return <View style={{ ...boxStyle(), ...surface.style }}>{p.children}</View>;
}

type MotionSurface = "chrome" | "canvas";

type MotionProps = {
  style?: ViewStyle;
  role?: AccessibilityRole;
  accessibilityLiveRegion?: "none" | "polite" | "assertive";
  children: JSX.Element;
} & (
  | { scene: "reveal" }
  | { scene: "pane" | "label"; value: string; direction?: number; surface?: MotionSurface }
  | { scene: "list"; scope: string; value: string; direction: number; surface?: MotionSurface }
  | { scene: "diff"; value: string; direction?: never; surface?: MotionSurface }
);

// 场景固定，value 只标识正在查看的内容。刷新同一内容时不重播。
export function Motion(p: MotionProps) {
  if (p.scene === "reveal") {
    return (
      <Reveal style={p.style} role={p.role} accessibilityLiveRegion={p.accessibilityLiveRegion}>
        {p.children}
      </Reveal>
    );
  }
  return ContentTransition(p);
}

type TransitionProps = Exclude<MotionProps, { scene: "reveal" }>;

// 只在跨范围切换时跟随面板移动，同一范围内更换内容只淡入淡出。
function listTransition(p: Extract<TransitionProps, { scene: "list" }>) {
  let previous = p.scope;
  return computed(() => {
    const scope = p.scope;
    const value = `${scope}:${p.value}`;
    const direction = scope !== previous ? p.direction : 0;
    previous = scope;
    return { value, direction };
  });
}

function ContentTransition(p: TransitionProps) {
  const useShader = () => !reduceMotion() && shadersAvailable();
  const list = p.scene === "list" ? listTransition(p) : undefined;
  const direction = () => (list ? list().direction : (p.direction ?? 0));
  const preset = () => motionTokens[p.scene === "list" && direction() ? "pane" : p.scene];
  const shader = p.scene === "diff" ? diffShader : crossFadeShader;
  const uniforms = (): Record<string, ShaderUniform> => {
    const motion = preset();
    const surface = p.surface ?? (p.scene === "list" ? "chrome" : "canvas");
    if ("stagger" in motion) return { background: palette()[surface], stagger: motion.stagger };
    const shift = direction() * motion.shift;
    const label = p.scene === "label";
    return {
      background: label ? "transparent" : palette()[surface],
      offset: label ? [0, shift] : [shift, 0],
    };
  };
  return (
    <ShaderTransition
      value={list ? list().value : p.value}
      source={useShader() ? shader : undefined}
      uniforms={useShader() ? uniforms() : undefined}
      duration={reduceMotion() ? 0 : preset().duration}
      fallback={reduceMotion() ? "none" : "fade"}
      style={p.style}
    >
      {p.children}
    </ShaderTransition>
  );
}

// 同一列表切换选中项时滚动序号，筛选、折叠或重新加载列表时只淡化。
export function indexDirection(items: () => readonly unknown[], index: () => number) {
  let previous = items();
  let position = index();
  return computed(() => {
    const current = items();
    const next = index();
    const direction = current === previous && position >= 0 && next >= 0 ? Math.sign(next - position) : 0;
    previous = current;
    position = next;
    return direction;
  });
}

export function delayedLoading(pending: () => boolean) {
  const visible = linkedSignal(() => {
    void pending();
    return false;
  });
  effect(() => {
    if (!pending()) return;
    const timer = setTimeout(() => visible.set(true), 120);
    cleanup(() => {
      clearTimeout(timer);
    });
  });
  return visible;
}

function Reveal(p: {
  style?: ViewStyle;
  role?: AccessibilityRole;
  accessibilityLiveRegion?: "none" | "polite" | "assertive";
  children: JSX.Element;
}) {
  const { duration, shift } = motionTokens.reveal;
  const fade = createMotion(
    reduceMotion()
      ? undefined
      : {
          initial: { opacity: 0, translateY: shift },
          enter: {
            keyframes: { opacity: [0, 1], translateY: [shift, 0] },
            duration,
            easing: "easeOut",
          },
        },
  );
  cleanup(() => fade.stop());
  return (
    <View
      role={p.role}
      accessibilityLiveRegion={p.accessibilityLiveRegion}
      style={{ ...p.style, ...fade.style }}
    >
      {p.children}
    </View>
  );
}

// 原生 UI 线程高度弹簧展开/收起，下方内容自动跟随推移。
export function Collapse(p: { open: boolean; style?: ViewStyle; children: JSX.Element }) {
  return (
    <Collapsible
      open={p.open}
      reveal={!reduceMotion()}
      revealSpring={motionTokens.revealSpring}
      style={p.style}
      content={p.children}
    />
  );
}

// 原生控件直接使用样式，避免额外容器改变布局、焦点和点击范围。
export function feedback(
  kind: keyof typeof motionTokens.feedback,
  property = "background-color, border-color, opacity, transform",
) {
  return {
    transitionProperty: property,
    transitionDuration: reduceMotion() ? 0 : motionTokens.feedback[kind],
    transitionTimingFunction: kind === "popupExit" ? motionTokens.easeIn : motionTokens.easeOut,
  };
}

export function springMotion(kind: "indicator" | "check" | "chevron") {
  if (reduceMotion()) return {};
  return {
    transitionProperty: kind === "chevron" ? "transform" : "transform, opacity",
    transitionTimingFunction: kind === "indicator" ? motionTokens.spring : motionTokens.springSnappy,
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

export const spin = (kind: keyof typeof motionTokens.spin) =>
  reduceMotion()
    ? {}
    : {
        animationName: "spin" as const,
        animationDuration: motionTokens.spin[kind],
        animationTimingFunction: "linear" as const,
        animationIterationCount: "infinite" as const,
      };

export const dialogAnimation = () => (reduceMotion() ? "none" : "fade");
