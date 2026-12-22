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

// 代码和行号原位交接。保持完整可见的自上而下柔顺波浪溶解，不移动字形或分栏线。
const diffShader = `
struct Uniforms {
  background: vec4f,
  stagger: f32,
};

fn shade(uv: vec2f) -> vec4f {
  let p = clamp(nsh.progress, 0.0, 1.0);
  let start = uv.y * uniforms.stagger;
  let blend = smoothstep(start, start + 1.0 - uniforms.stagger, p);
  let old = sample_from(uv);
  let next = sample_to(uv);
  let bg = uniforms.background.rgb;
  return vec4f(mix(mix(bg, old.rgb, old.a), mix(bg, next.rgb, next.a), blend), 1.0);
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
    if (!isOpen) {
      if (reduceMotion()) surface.reset();
      else surface.stop();
      return;
    }
    if (!justOpened) return;
    if (reduceMotion()) {
      surface.reset();
      return;
    }
    void surface.play({
      keyframes: { opacity: [0.2, 1], translateY: [10, 0], scale: [0.972, 1] },
      duration: motionTokens.dialog.duration,
      easing: [...motionTokens.easeOutCurve],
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
  // 差异视图需要持有上一份代码快照做原位波浪交接，保留独立 GPU ShaderTransition。
  if (p.scene === "diff") {
    const useShader = () => !reduceMotion() && shadersAvailable();
    const uniforms = (): Record<string, ShaderUniform> => ({
      background: palette()[p.surface ?? "canvas"],
      stagger: motionTokens.diff.stagger,
    });
    return (
      <ShaderTransition
        value={p.value}
        source={useShader() ? diffShader : undefined}
        uniforms={useShader() ? uniforms() : undefined}
        duration={reduceMotion() ? 0 : motionTokens.diff.duration}
        fallback={reduceMotion() ? "none" : "fade"}
        style={p.style}
      >
        {p.children}
      </ShaderTransition>
    );
  }

  // 面板、列表与标签切换改用零离屏开销的原生 UI 线程合成层过渡，避免多路全屏抓帧拉低高刷帧率。
  const list = p.scene === "list" ? listTransition(p) : undefined;
  const value = () => (list ? list().value : p.value);
  const direction = () => (list ? list().direction : (p.direction ?? 0));
  const motion = createMotion();
  let previous = value();
  effect(() => {
    const next = value();
    if (next === previous) return;
    previous = next;
    if (reduceMotion()) {
      motion.reset();
      return;
    }
    const dir = direction();
    const isLabel = p.scene === "label";
    const preset = motionTokens[p.scene === "list" && dir ? "pane" : p.scene];
    const shift = dir * preset.shift;
    void motion.play({
      keyframes: isLabel
        ? {
            opacity: [0.2, 1],
            ...(shift ? { translateY: [shift, 0] } : {}),
          }
        : {
            opacity: [0.32, 1],
            ...(shift ? { translateX: [shift, 0] } : {}),
          },
      duration: preset.duration,
      easing: [...motionTokens.easeOutCurve],
    });
  });
  cleanup(() => motion.stop());
  return <View style={{ ...p.style, ...motion.style }}>{p.children}</View>;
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
            easing: [...motionTokens.easeOutCurve],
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

// 弹层统一使用原生 GPUI 支持的 opacity + clip-path 从触发器角落柔顺展开与收起，避免覆盖浮层定位变换，并遵循 reduceMotion。
export function popupTransition(
  origin: "top left" | "top right" | "bottom left" | "bottom right",
  radius = dim.radiusOverlay,
) {
  const fromBottom = origin.startsWith("bottom");
  const fromRight = origin.endsWith("right");
  const inset = (verticalPct: number, horizontalPct: number) =>
    `inset(${fromBottom ? verticalPct : 0}% ${fromRight ? 0 : horizontalPct}% ${fromBottom ? 0 : verticalPct}% ${fromRight ? horizontalPct : 0}% round ${radius}px)`;
  return {
    startingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: 0,
            clipPath: inset(16, 4),
          },
    endingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: 0,
            clipPath: inset(10, 2),
            ...feedback("popupExit", "opacity, clip-path"),
          },
    baseStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: 1,
            clipPath: `inset(0 0 0 0 round ${radius}px)`,
            ...feedback("popup", "opacity, clip-path"),
          },
  };
}

export const dialogAnimation = () => (reduceMotion() ? "none" : "fade");
