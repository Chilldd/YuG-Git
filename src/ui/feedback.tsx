import { Text, View, type JSX, type TextStyle, type ViewStyle } from "nsh";
import { dim, fill, font, palette as c, row, scaledControlHeight, scaledDim, space, toolbarTokens } from "../design/theme";
import { Reveal, pulse } from "./motion";
import { Icon } from "./icons";
import { createDelayedTip, tipBubble } from "./tooltip";
import { Btn } from "./inputs";

export type BannerTone = "success" | "info" | "warn" | "danger";

export function bannerPalette(tone: BannerTone) {
  const colors = c();
  switch (tone) {
    case "success":
      return {
        bg: colors.successBg,
        border: colors.successBorder,
        ink: colors.successInk,
        accent: colors.addInk,
        icon: "success" as const,
        label: "成功",
      };
    case "info":
      return {
        bg: colors.infoBg,
        border: colors.infoBorder,
        ink: colors.infoInk,
        accent: colors.infoInk,
        icon: "info" as const,
        label: "提示",
      };
    case "danger":
      return {
        bg: colors.dangerBg,
        border: colors.dangerBorder,
        ink: colors.dangerInk,
        accent: colors.delInk,
        icon: "error" as const,
        label: "错误",
      };
    case "warn":
    default:
      return {
        bg: colors.warnBg,
        border: colors.warnBorder,
        ink: colors.warnInk,
        accent: colors.warnInk,
        icon: "warn" as const,
        label: "警告",
      };
  }
}

export function Banner(p: {
  tone?: BannerTone;
  label?: string;
  busy?: boolean;
  reveal?: boolean;
  role?: "alert" | "status";
  liveRegion?: "none" | "polite" | "assertive";
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const tone = () => p.tone ?? "warn";
  const tokens = () => bannerPalette(tone());
  const resolvedRole = () => p.role ?? (tone() === "danger" || tone() === "warn" ? "alert" : "status");
  const resolvedLive = () => p.liveRegion ?? (tone() === "danger" ? "assertive" : "polite");
  const boxStyle = (): ViewStyle => ({
    paddingHorizontal: dim.pad,
    paddingVertical: 10,
    backgroundColor: tokens().bg,
    borderBottomWidth: 1,
    borderColor: tokens().border,
    borderLeftWidth: 3,
    borderLeftColor: tokens().accent,
    ...(p.style ? { gap: 6 } : { ...row, gap: 8 }),
    ...p.style,
  });
  const content = (
    <>
      <View
        style={{
          ...row,
          gap: 5,
          flexShrink: 0,
          alignSelf: !p.style || p.style.flexDirection === "row" ? undefined : "flex-start",
        }}
      >
        <Icon
          name={p.busy ? "refresh" : tokens().icon}
          size={13}
          color={tokens().ink}
          busy={p.busy}
        />
        <Text
          style={{
            ...font(12, tokens().ink),
            fontWeight: 600,
            numberOfLines: 1,
          }}
        >
          {p.label ?? (p.busy ? "进行中" : tokens().label)}
        </Text>
      </View>
      {p.children}
    </>
  );
  return p.reveal ? (
    <Reveal
      role={resolvedRole()}
      accessibilityLiveRegion={resolvedLive()}
      style={boxStyle()}
    >
      {content}
    </Reveal>
  ) : (
    <View
      role={resolvedRole()}
      accessibilityLiveRegion={resolvedLive()}
      style={boxStyle()}
    >
      {content}
    </View>
  );
}

export function EmptyState(p: {
  testID?: string;
  label: string;
  tone?: "muted" | "danger";
  divider?: boolean;
  actionId?: string;
  actionLabel?: string;
  onAction?: () => void;
  actionMain?: boolean;
  style?: ViewStyle;
  children?: JSX.Element | (JSX.Element | null)[];
}) {
  const ink = () => (p.tone === "danger" ? c().dangerInk : c().ink3);
  return (
    <View
      testID={p.testID}
      role={p.tone === "danger" ? "alert" : "status"}
      accessibilityLiveRegion={p.tone === "danger" ? "assertive" : "polite"}
      style={{
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 24,
        paddingVertical: 32,
        gap: 10,
        ...p.style,
      }}
    >
      {p.divider === false ? null : (
        <View style={{ width: 20, height: 1, backgroundColor: c().lineStrong }} />
      )}
      <Text style={{ ...font(12.5, ink()), textAlign: "center" }}>{p.label}</Text>
      {p.children}
      {p.actionLabel && p.onAction ? (
        <Btn
          id={p.actionId}
          label={p.actionLabel}
          size={12}
          density="sm"
          framed={!p.actionMain}
          main={p.actionMain}
          style={p.actionMain ? undefined : { backgroundColor: c().surface }}
          onPress={p.onAction}
        />
      ) : null}
    </View>
  );
}

export function SectionHeading(p: {
  level?: number;
  testID?: string;
  tooltip?: string;
  accessibilityLabel?: string;
  style?: TextStyle;
  children: JSX.Element | string | (string | number | JSX.Element | null)[];
}) {
  const tip = createDelayedTip();
  return (
    <Text
      testID={p.testID}
      role="header"
      accessibilityLevel={p.level ?? 2}
      accessibilityLabel={p.accessibilityLabel}
      tooltip={tipBubble(p.tooltip, "top", tip.open())}
      onMouseEnter={() => {
        if (p.tooltip) tip.enter();
      }}
      onMouseLeave={() => tip.leave()}
      style={p.style}
    >
      {p.children}
    </Text>
  );
}

export function PanelHeader(p: { style?: ViewStyle; children: JSX.Element | (JSX.Element | null)[] }) {
  return (
    <View
      style={{
        ...row,
        minHeight: scaledDim.subbar(),
        paddingHorizontal: dim.pad,
        paddingVertical: 6,
        gap: 8,
        borderBottomWidth: 1,
        borderColor: c().line,
        ...p.style,
      }}
    >
      {p.children}
    </View>
  );
}

// 首帧就铺好目标布局，慢请求只启动脉冲，不替换节点或清空面板。
export function Skeleton(p: { code?: boolean; log?: boolean; worktree?: boolean; animate?: boolean }) {
  const motion = () => p.animate === false ? {} : pulse("skeleton");
  if (p.worktree) {
    return (
      <View
        testID={p.animate === false ? "worktreePlaceholder" : "worktreeSkeleton"}
        style={{ ...fill, padding: 24, gap: 16, overflow: "hidden", ...motion() }}
      >
        <View style={{ ...row, gap: 10 }}>
          <View style={{ width: 16, height: 16, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeleton }} />
          <View style={{ width: 180, height: 16, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeleton }} />
          <View style={fill} />
          <View style={{ width: 92, height: 26, borderRadius: dim.radius, backgroundColor: c().skeletonAlt }} />
          <View style={{ width: 76, height: 26, borderRadius: dim.radius, backgroundColor: c().skeletonAlt }} />
        </View>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ width: 52, height: 18, borderRadius: dim.radiusSm, backgroundColor: c().skeletonAlt }} />
          <View style={{ width: 72, height: 18, borderRadius: dim.radiusSm, backgroundColor: c().skeletonAlt }} />
        </View>
        <View
          style={{
            maxWidth: 640,
            padding: 16,
            gap: 14,
            borderRadius: dim.radiusLg,
            borderWidth: 1,
            borderColor: c().line,
            backgroundColor: c().contentBg,
          }}
        >
          <View style={{ gap: 6 }}>
            <View style={{ width: 64, height: 10, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeleton }} />
            <View style={{ width: "78%", height: 13, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeleton }} />
          </View>
          <View style={{ height: 1, backgroundColor: c().skeletonLine }} />
          <View style={{ ...row, gap: 24 }}>
            {[96, 72, 84].map((w) => (
              <View style={{ gap: 6 }}>
                <View style={{ width: 48, height: 10, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeleton }} />
                <View style={{ width: w, height: 13, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeletonAlt }} />
              </View>
            ))}
          </View>
        </View>
      </View>
    );
  }
  return (
    <View style={{ ...fill, padding: dim.pad, overflow: "hidden", gap: p.code ? 11 : 18, ...motion() }}>
      {Array.from({ length: p.code ? 22 : 6 }, (_, i) => (
        <View style={{ ...row, gap: 12 }}>
          <View
            style={{
              width: p.code ? 28 : 14,
              height: p.code ? 11 : 14,
              borderRadius: dim.radiusSkeleton,
              backgroundColor: c().skeleton,
            }}
          />
          <View style={{ gap: 6, width: (42 + ((i * 19) % 42) + "%") as `${number}%` }}>
            <View style={{ height: p.code ? 11 : 12, borderRadius: dim.radiusSkeleton, backgroundColor: c().skeleton }} />
            {!p.code && !p.log ? (
              <View style={{ height: 9, width: "58%", borderRadius: dim.radiusSkeleton, backgroundColor: c().skeletonAlt }} />
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

export function ToolbarGroup(p: {
  testID?: string;
  gap?: number;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  return (
    <View
      testID={p.testID}
      style={{
        ...row,
        height: scaledControlHeight("md"),
        gap: p.gap ?? toolbarTokens.itemGap,
        flexShrink: 0,
        ...p.style,
      }}
    >
      {p.children}
    </View>
  );
}

export function ToolbarSeparator(p: {
  testID?: string;
  compact?: boolean;
  marginHorizontal?: number;
  style?: ViewStyle;
}) {
  const margin = p.marginHorizontal ?? (p.compact ? space.sm : toolbarTokens.groupGap);
  return (
    <View
      testID={p.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: toolbarTokens.dividerWidth,
        height: toolbarTokens.dividerHeight,
        backgroundColor: c().lineStrong,
        marginHorizontal: margin,
        alignSelf: "center",
        flexShrink: 0,
        pointerEvents: "none",
        ...p.style,
      }}
    />
  );
}
