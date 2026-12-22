// 动画系统 V2 设计参数单一真源。
// 所有时长、缓动曲线、物理弹簧、位移、缩放与加载延迟统一在此维护，业务组件禁止散写魔数。

export interface SpringSpec {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export const motionDuration = {
  instant: 0,
  press: 70,
  hover: 100,
  selection: 115,
  release: 145,
  content: 100,
  label: 115,
  tooltip: 120,
  tooltipExit: 85,
  popupEnter: 165,
  popupExit: 105,
  dialogEnter: 195,
  dialogExit: 135,
  layout: 200,
  status: 160,
} as const;

export const motionEasing = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  enter: "cubic-bezier(0.16, 1, 0.3, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  linear: "linear",
} as const;

export const motionCurve = {
  standard: [0.2, 0, 0, 1] as readonly [number, number, number, number],
  enter: [0.16, 1, 0.3, 1] as readonly [number, number, number, number],
  exit: [0.4, 0, 1, 1] as readonly [number, number, number, number],
} as const;

// 桌面生产力工具默认高阻尼收敛，避免明显弹跳与多次振荡。
export const motionSpring = {
  responsive: { stiffness: 760, damping: 50, mass: 1 } as SpringSpec,
  snappy: { stiffness: 580, damping: 38, mass: 1 } as SpringSpec,
  gentle: { stiffness: 320, damping: 28, mass: 1 } as SpringSpec,
  layout: { stiffness: 480, damping: 38, mass: 1 } as SpringSpec,
} as const;

export const motionDistance = {
  none: 0,
  micro: 2,
  small: 4,
  medium: 8,
  large: 12,
} as const;

export const motionScale = {
  pressSubtle: 0.98,
  pressIcon: 0.94,
  popupEnter: 0.985,
  dialogEnter: 0.97,
  normal: 1,
} as const;

export const motionOpacity = {
  hidden: 0,
  contentStart: 0.5,
  labelStart: 0.25,
  dialogStart: 0.01,
  visible: 1,
} as const;

export const motionLoading = {
  delay: 120,
  skeletonPulse: 1500,
  busyPulse: 720,
  statusPulse: 900,
  spinnerRotation: 820,
  pulseFrameRate: 30,
  spinnerFrameRate: 60,
} as const;

export const motionScrollbar = {
  idle: 900,
  enter: 120,
  exit: 240,
} as const;

export const motionTokens = {
  duration: motionDuration,
  easing: motionEasing,
  curve: motionCurve,
  spring: motionSpring,
  distance: motionDistance,
  scale: motionScale,
  opacity: motionOpacity,
  loading: motionLoading,
  scrollbar: motionScrollbar,
} as const;
