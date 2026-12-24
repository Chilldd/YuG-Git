import {
  Animated,
  cleanup,
  computed,
  createMotion,
  effect,
  reduceMotion,
  View,
  windowSize,
  type AccessibilityRole,
  type CompositeAnimation,
  type JSX,
  type ViewStyle,
} from "nsh";
import { border, dim, palette } from "../../design/theme";
import {
  curveTuple,
  motionDistance,
  motionDuration,
  motionEasing,
  motionOpacity,
  motionScale,
} from "./tokens";

export type PresencePhase = "idle" | "entering" | "active" | "exiting";

export type PopupOrigin = "top left" | "top right" | "bottom left" | "bottom right";
export type TooltipPlacement = "top" | "bottom" | "left" | "right";

// 对话框卡片表面动画控制器：
// - 明确管理 Idle / Entering / Active / Exiting 生命周期；
// - Entering <-> Exiting 快速切换保留当前实际值连续反向，不跳变；
// - 运行中途开启 reducedMotion 时立即停止动画并归位终态，不被 phase 提前返回吞掉。
export function createDialogMotion(options: {
  open: () => boolean;
  reduced?: () => boolean;
}) {
  const surface = createMotion();
  const isReduced = options.reduced ?? reduceMotion;
  let phase: PresencePhase = options.open() ? "active" : "idle";
  let generation = 0;
  let running: CompositeAnimation | undefined;

  function stopRunning() {
    running?.stop();
    running = undefined;
  }

  effect(() => {
    const reduced = isReduced();
    const isOpen = options.open();

    // reducedMotion 优先级高于 phase 短路：确保动画运行期间开启减少动态效果时立即停止并落位终态。
    if (reduced) {
      generation++;
      stopRunning();
      surface.reset();
      phase = isOpen ? "active" : "idle";
      return;
    }

    if (isOpen) {
      if (phase === "entering" || phase === "active") return;
      const ticket = ++generation;
      stopRunning();
      const fromIdle = phase === "idle";
      phase = "entering";
      if (fromIdle) {
        surface.opacity.set(motionOpacity.dialogStart);
        surface.translateY.set(motionDistance.medium);
        surface.scale.set(motionScale.dialogEnter);
      }
      const easing = curveTuple("enter");
      const duration = motionDuration.dialogEnter;
      const anim = Animated.parallel([
        Animated.timing(surface.opacity, { toValue: motionOpacity.visible, duration, easing }),
        Animated.timing(surface.translateY, { toValue: motionDistance.none, duration, easing }),
        Animated.timing(surface.scale, { toValue: motionScale.normal, duration, easing }),
      ]);
      running = anim;
      void anim.start().then(({ finished }) => {
        if (ticket === generation && finished) {
          running = undefined;
          phase = "active";
        }
      });
      return;
    }

    if (phase === "idle" || phase === "exiting") return;
    const ticket = ++generation;
    stopRunning();
    phase = "exiting";
    const easing = curveTuple("exit");
    const duration = motionDuration.dialogExit;
    const anim = Animated.parallel([
      Animated.timing(surface.opacity, { toValue: motionOpacity.hidden, duration, easing }),
      Animated.timing(surface.translateY, { toValue: motionDistance.small, duration, easing }),
      Animated.timing(surface.scale, { toValue: motionScale.dialogEnter, duration, easing }),
    ]);
    running = anim;
    void anim.start().then(({ finished }) => {
      if (ticket === generation && finished) {
        running = undefined;
        phase = "idle";
      }
    });
  });

  cleanup(() => {
    generation++;
    stopRunning();
    surface.stop();
  });

  return surface;
}

// 保留最近一次非空数据快照：供对话框等带退场动画的浮层在 open=false 淡出期间继续渲染内容与高度。
export function retainSnapshot<T>(source: () => T | null | undefined): () => T | null {
  return computed((prev?: T | null): T | null => source() ?? prev ?? null);
}

// 对话框卡片表面：外层 Dialog 负责背景遮罩与焦点陷阱，卡片层不阻断首帧点击和键盘输入。
export function DialogSurface(p: {
  open: boolean;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const surface = createDialogMotion({ open: () => p.open });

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

export const dialogAnimation = () => (reduceMotion() ? "none" : "fade");

// 浮层（Popover / Menu / Select）统一使用原生 opacity + transform (translateY + scale) + transformOrigin。
// 相比 clip-path 裁剪方案：无每帧圆角裁剪路径重绘与边缘阴影闪烁，方向与弹出锚点一致。
export function popupTransition(origin: PopupOrigin) {
  const fromBottom = origin.startsWith("bottom");
  const enterOffsetY = fromBottom ? motionDistance.small : -motionDistance.small;
  const exitOffsetY = fromBottom ? motionDistance.micro : -motionDistance.micro;
  const props = "opacity, transform";

  return {
    startingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transform: `translateY(${enterOffsetY}px) scale(${motionScale.popupEnter})`,
            transformOrigin: origin,
          },
    endingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transform: `translateY(${exitOffsetY}px) scale(${motionScale.popupEnter})`,
            transformOrigin: origin,
            transitionProperty: props,
            transitionDuration: motionDuration.popupExit,
            transitionTimingFunction: motionEasing.exit,
          },
    baseStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.visible,
            transform: `translateY(${motionDistance.none}px) scale(${motionScale.normal})`,
            transformOrigin: origin,
            transitionProperty: props,
            transitionDuration: motionDuration.popupEnter,
            transitionTimingFunction: motionEasing.enter,
          },
  };
}

// Tooltip 轻量出现与退场过渡，方向跟随锚点。
export function tooltipTransition(placement: TooltipPlacement = "top") {
  const offset =
    placement === "bottom"
      ? `translateY(${-motionDistance.micro}px)`
      : placement === "left"
        ? `translateX(${motionDistance.micro}px)`
        : placement === "right"
          ? `translateX(${-motionDistance.micro}px)`
          : `translateY(${motionDistance.micro}px)`;
  const props = "opacity, transform";

  return {
    startingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transform: offset,
          },
    endingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transform: offset,
            transitionProperty: props,
            transitionDuration: motionDuration.tooltipExit,
            transitionTimingFunction: motionEasing.exit,
          },
    baseStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.visible,
            transform: `translate(${motionDistance.none}px, ${motionDistance.none}px)`,
            transitionProperty: props,
            transitionDuration: motionDuration.tooltip,
            transitionTimingFunction: motionEasing.enter,
          },
  };
}

// 条件出现的横幅/通知入场容器：轻微上浮并淡入，不用于常驻工作区或大列表。
// 运行中途开启 reducedMotion 时立即归位终态。
export function Reveal(p: {
  style?: ViewStyle;
  role?: AccessibilityRole;
  accessibilityLiveRegion?: "none" | "polite" | "assertive";
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const shift = motionDistance.small;
  const fade = createMotion(
    reduceMotion()
      ? undefined
      : {
          initial: { opacity: motionOpacity.hidden, translateY: shift },
          enter: {
            keyframes: {
              opacity: [motionOpacity.hidden, motionOpacity.visible],
              translateY: [shift, motionDistance.none],
            },
            duration: motionDuration.popupEnter,
            easing: curveTuple("enter"),
          },
        },
  );
  effect(() => {
    if (reduceMotion()) fade.reset();
  });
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
