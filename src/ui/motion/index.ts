// YuG-Git Motion System V2 公共入口。
// 按五类动画语义组织：Interaction / Spatial / Presence / Layout / Content + Loading。
// 业务组件只从此入口导入所需能力，不依赖内部实现细节。

export {
  curveTuple,
  formatSpringTiming,
  motionCurve,
  motionDistance,
  motionDuration,
  motionEasing,
  motionLoading,
  motionOpacity,
  motionScale,
  motionScrollbar,
  motionSpring,
  motionTokens,
  type DurationPreset,
  type EasingPreset,
  type SpringPreset,
  type SpringSpec,
} from "./tokens";

export {
  interactionTransition,
  pressStyle,
  springTransition,
  type InteractionKind,
} from "./interaction";

export {
  createSelectionGate,
  createSlidingBar,
  createSlidingIndicator,
  rotateStyle,
  type HorizontalRect,
} from "./spatial";

export {
  DialogSurface,
  Reveal,
  createDialogMotion,
  dialogAnimation,
  popupTransition,
  retainSnapshot,
  tooltipTransition,
  type PopupOrigin,
  type PresencePhase,
  type TooltipPlacement,
} from "./presence";

export {
  Collapse,
  LAYOUT_ANIMATION_MAX_ITEMS,
  animateNextLayout,
} from "./layout";

export {
  ContentFade,
  DirectionalLabel,
  createDirectionalMotion,
  createFadeMotion,
  indexDirection,
  numericDirection,
} from "./content";

export {
  delayedLoading,
  pulse,
  spin,
  type PulseKind,
} from "./loading";
