import {
  Animated,
  cleanup,
  computed,
  createAnimatedValue,
  createMotion,
  effect,
  reduceMotion,
  View,
  windowSize,
  type AccessibilityRole,
  type AnimatedNode,
  type CompositeAnimation,
  type JSX,
  type ViewStyle,
} from "nsh";
import { border, dim, palette } from "../../design/theme";
import {
  curveTuple,
  formatSpringTiming,
  motionDistance,
  motionDuration,
  motionEasing,
  motionOpacity,
  motionScale,
} from "./tokens";

export type PresencePhase = "idle" | "entering" | "active" | "exiting";

export type PopupOrigin = "top left" | "top right" | "bottom left" | "bottom right";
export type PopupPlacement = "bottom" | "top";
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
  // 原生对话框可能在打开时才挂载卡片，首次挂载也应执行入场。
  let phase: PresencePhase = "idle";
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
        surface.scale.set(motionScale.dialogEnter);
      }
      const easing = curveTuple("enter");
      const duration = motionDuration.dialogEnter;
      const anim = Animated.parallel([
        // 先让卡片遮住底层代码，再完成缩放，缩短两层文字重叠的时间。
        Animated.timing(surface.opacity, { toValue: motionOpacity.visible, duration: motionDuration.dialogFade, easing }),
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

// 浮层沿触发方向轻滑并淡入，入场由高阻尼物理弹簧驱动，退场快速收起；不做 scale，保证文字始终 1:1 清晰。
export function popupTransition(placement: PopupPlacement = "bottom") {
  const props = "opacity, transform";
  const enterOffsetY = placement === "top" ? motionDistance.popup : -motionDistance.popup;
  const exitOffsetY = placement === "top" ? motionDistance.small : -motionDistance.small;

  return {
    startingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transform: `translateY(${enterOffsetY}px)`,
          },
    endingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transform: `translateY(${exitOffsetY}px)`,
            transitionProperty: props,
            transitionDuration: motionDuration.popupExit,
            transitionTimingFunction: motionEasing.exit,
          },
    baseStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.visible,
            transform: `translateY(${motionDistance.none}px)`,
            transitionProperty: props,
            transitionTimingFunction: formatSpringTiming("popup"),
          },
  };
}

// 提示文字在最终位置淡入。
export function tooltipTransition() {
  const props = "opacity";

  return {
    startingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
          },
    endingStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.hidden,
            transitionProperty: props,
            transitionDuration: motionDuration.tooltipExit,
            transitionTimingFunction: motionEasing.exit,
          },
    baseStyle: (): ViewStyle =>
      reduceMotion()
        ? {}
        : {
            opacity: motionOpacity.visible,
            transitionProperty: props,
            transitionDuration: motionDuration.tooltip,
            transitionTimingFunction: motionEasing.enter,
          },
  };
}

// 条件出现的横幅/通知入场容器：原位淡入，不用于常驻工作区或大列表。
// 运行中途开启 reducedMotion 时立即归位终态。
export function Reveal(p: {
  style?: ViewStyle;
  role?: AccessibilityRole;
  accessibilityLiveRegion?: "none" | "polite" | "assertive";
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const fade = createMotion(
    reduceMotion()
      ? undefined
      : {
          initial: { opacity: motionOpacity.hidden },
          enter: {
            keyframes: {
              opacity: [motionOpacity.hidden, motionOpacity.visible],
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
      style={{ ...p.style, opacity: fade.opacity }}
    >
      {p.children}
    </View>
  );
}

// 业务操作确认后的短时语义高亮控制器（原生 UI 线程驱动）：
// - 仅当 token 变化且 active() 为真时触发一次（0 -> 1 -> hold -> 0），绝不因重绘或滚动重复播放；
// - 连续触发新 token 时中断旧动画并从新脉冲开始，不累积动画队列；
// - reduceMotion() 开启时不播放过渡与脉冲，立即归位静默或短时静态可见后归 0。
export function createHighlightMotion(options: {
  token: () => string | number;
  active?: () => boolean;
  enterDuration?: number;
  holdDuration?: number;
  fadeDuration?: number;
  reduced?: () => boolean;
}) {
  const progress = createAnimatedValue(0);
  const pulse = createAnimatedValue(0);
  const isReduced = options.reduced ?? reduceMotion;
  let lastToken: string | number = "";
  let generation = 0;
  let running: CompositeAnimation | undefined;
  let reducedTimer: ReturnType<typeof setTimeout> | undefined;

  function clearReducedTimer() {
    if (reducedTimer !== undefined) {
      clearTimeout(reducedTimer);
      reducedTimer = undefined;
    }
  }

  function stopRunning() {
    clearReducedTimer();
    running?.stop();
    running = undefined;
  }

  function reset() {
    generation++;
    stopRunning();
    progress.set(0);
    pulse.set(0);
  }

  effect(() => {
    const reduced = isReduced();
    const token = options.token();
    const active = options.active ? options.active() : !!token;

    if (!active || token === "" || token === 0) {
      if (lastToken !== "") {
        lastToken = "";
        reset();
      }
      return;
    }

    if (token === lastToken) {
      if (reduced && running) {
        stopRunning();
        pulse.set(0);
        progress.set(0);
      }
      return;
    }

    lastToken = token;
    const ticket = ++generation;
    stopRunning();

    const enterDuration = options.enterDuration ?? motionDuration.highlightEnter;
    const holdDuration = options.holdDuration ?? motionDuration.highlightHold;
    const fadeDuration = options.fadeDuration ?? motionDuration.highlightFade;

    if (reduced) {
      // 减少动态效果时取消扩散脉冲和渐隐动画，仅保留短时静态高亮后直接归零。
      pulse.set(0);
      progress.set(1);
      reducedTimer = setTimeout(() => {
        if (ticket !== generation) return;
        reducedTimer = undefined;
        progress.set(0);
      }, holdDuration);
      return;
    }

    progress.set(0);
    pulse.set(0);
    const anim = Animated.parallel([
      Animated.sequence([
        Animated.timing(progress, {
          toValue: 1,
          duration: enterDuration,
          easing: curveTuple("enter"),
        }),
        Animated.delay(holdDuration),
        Animated.timing(progress, {
          toValue: 0,
          duration: fadeDuration,
          easing: curveTuple("standard"),
        }),
      ]),
      Animated.timing(pulse, {
        toValue: 1,
        duration: enterDuration + Math.round(holdDuration * 0.65),
        easing: curveTuple("enter"),
      }),
    ]);
    running = anim;
    void anim.start().then(({ finished }) => {
      if (ticket === generation && finished) {
        running = undefined;
        pulse.set(0);
      }
    });
  });

  cleanup(() => {
    reset();
    void progress.stop();
    void pulse.stop();
  });

  return {
    progress: progress as AnimatedNode,
    pulse: pulse as AnimatedNode,
    reset,
  };
}
