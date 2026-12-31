// 动画系统 V2 设计参数单一真源。
// 所有时长、缓动曲线、物理弹簧、位移、缩放与加载延迟统一在此维护，业务组件禁止散写魔数。

export interface SpringSpec {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export type CubicBezierCurve = readonly [number, number, number, number];

function formatCubicBezier([x1, y1, x2, y2]: CubicBezierCurve): `cubic-bezier(${string})` {
  return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
}

export const motionDuration = {
  instant: 0,
  press: 100,
  hover: 150,
  selection: 180,
  release: 180,
  content: 200,
  repository: 220,
  historyDetail: 150,
  worktreeDetail: 180,
  label: 200,
  tooltip: 160,
  tooltipExit: 110,
  popupEnter: 160,
  popupExit: 110,
  dialogEnter: 200,
  dialogFade: 90,
  dialogExit: 180,
  layout: 280,
  sidebar: 220,
  sidebarFadeOut: 75,
  sidebarFadeIn: 160,
  sidebarFadeInDelay: 55,
  jelly: 620,
  status: 200,
  highlightEnter: 180,
  highlightHold: 1100,
  highlightFade: 520,
} as const;

// 曲线数值元组为唯一源头，motionEasing 自动由此派生，避免 CSS 与原生驱动曲线漂移。
export const motionCurve = {
  standard: [0.3, 0, 0.2, 1] as CubicBezierCurve,
  enter: [0.25, 0.4, 0.35, 1] as CubicBezierCurve,
  exit: [0.4, 0, 1, 1] as CubicBezierCurve,
  sidebar: [0.22, 1, 0.36, 1] as CubicBezierCurve,
} as const;

export const motionEasing = {
  standard: formatCubicBezier(motionCurve.standard),
  enter: formatCubicBezier(motionCurve.enter),
  exit: formatCubicBezier(motionCurve.exit),
  sidebar: formatCubicBezier(motionCurve.sidebar),
  linear: "linear" as const,
} as const;

// 桌面生产力工具默认高阻尼收敛，避免明显弹跳与多次振荡。
export const motionSpring = {
  underline: { stiffness: 640, damping: 43, mass: 1 } as SpringSpec,
  fileSelection: { stiffness: 880, damping: 50, mass: 1 } as SpringSpec,
  responsive: { stiffness: 480, damping: 42, mass: 1 } as SpringSpec,
  snappy: { stiffness: 400, damping: 38, mass: 1 } as SpringSpec,
  popup: { stiffness: 420, damping: 34, mass: 1 } as SpringSpec,
  gentle: { stiffness: 320, damping: 28, mass: 1 } as SpringSpec,
  layout: { stiffness: 340, damping: 36, mass: 1 } as SpringSpec,
} as const;

export const motionDistance = {
  none: 0,
  micro: 2,
  small: 4,
  popup: 6,
  medium: 8,
  large: 12,
} as const;

export const motionScale = {
  indicatorHidden: 0.25,
  pressSubtle: 0.98,
  pressIcon: 0.94,
  dialogEnter: 0.97,
  normal: 1,
} as const;

export const motionOpacity = {
  hidden: 0,
  contentStart: 0.85,
  headingStart: 0.6,
  detailStart: 0.72,
  labelStart: 0.85,
  dialogStart: 0.45,
  visible: 1,
} as const;

export const motionLoading = {
  delay: 120,
  skeletonPulse: 1500,
  busyPulse: 720,
  statusPulse: 900,
  branchBreath: 2400,
  spinnerRotation: 820,
  pulseFrameRate: 30,
  spinnerFrameRate: 60,
} as const;

export const motionScrollbar = {
  idle: 900,
  enter: 120,
  exit: 240,
} as const;

// 业务语义视觉反馈参数（Motion V2.1）：集中控制反馈有效期与局部强调幅度。
export const motionFeedback = {
  ttl: 4500,
  graphRingBaseRadius: 5.5,
  graphRingExpandRadius: 6,
  graphRingMaxOpacity: 0.44,
  rowHighlightMaxOpacity: 0.85,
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
  feedback: motionFeedback,
} as const;
