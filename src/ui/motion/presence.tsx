import {
  Animated,
  cleanup,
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

// 对话框卡片表面：统一管理 Idle / Entering / Active / Exiting 生命周期。
// 使用 Animated.parallel + Animated.timing 驱动原生通道，从当前实际值平滑前往目标：
// - Entering -> Exiting 或 Exiting -> Entering 快速切换时保留当前位置连续反向，不跳变；
// - 过期回调通过 generation 序号丢弃，不会覆盖最新状态；
// - 外层 Dialog 负责背景遮罩与焦点陷阱，卡片层不阻断首帧点击和键盘输入。
export function DialogSurface(p: {
  open: boolean;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const surface = createMotion();
  let phase: PresencePhase = p.open ? "active" : "idle";
  let generation = 0;
  let running: CompositeAnimation | undefined;

  function stopRunning() {
    running?.stop();
    running = undefined;
  }

  effect(() => {
    const isOpen = p.open;
    const reduced = reduceMotion();

    if (isOpen) {
      if (phase === "entering" || phase === "active") return;
      const ticket = ++generation;
      stopRunning();
      if (reduced) {
        phase = "active";
        surface.reset();
        return;
      }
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
    if (reduced) {
      phase = "idle";
      surface.reset();
      return;
    }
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
            transform: "translateY(0px) scale(1)",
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
            transform: "translate(0px, 0px)",
            transitionProperty: props,
            transitionDuration: motionDuration.tooltip,
            transitionTimingFunction: motionEasing.enter,
          },
  };
}

// 条件出现的横幅/通知入场容器：轻微上浮并淡入，不用于常驻工作区或大列表。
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
