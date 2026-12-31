import { Text, View, type JSX, type TextStyle, type ViewStyle } from "nsh";
import { dim, palette as c, row, scaledControlHeight, scaledDim, space, textToken, toolbarTokens } from "../design/theme";
import { Reveal } from "./motion";
import { Icon } from "./icons";
import { AniterialIcon, type AniterialIconName } from "./aniterial";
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
  insetRight?: number;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const tone = () => p.tone ?? "warn";
  const tokens = () => bannerPalette(tone());
  const resolvedRole = () => p.role ?? (tone() === "danger" || tone() === "warn" ? "alert" : "status");
  const resolvedLive = () => p.liveRegion ?? (tone() === "danger" ? "assertive" : "polite");
  const boxStyle = (): ViewStyle => ({
    paddingLeft: dim.pad,
    paddingRight: dim.pad + Math.max(0, p.insetRight ?? 0),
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
            ...textToken("captionStrong", tokens().ink),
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
  illustration?: AniterialIconName;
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
      {p.illustration ? (
        <AniterialIcon name={p.illustration} size={34} playOnMount />
      ) : p.divider === false ? null : (
        <View style={{ width: 20, height: 1, backgroundColor: c().lineStrong }} />
      )}
      <Text style={{ ...textToken("body", ink()), textAlign: "center" }}>{p.label}</Text>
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

/** 统一工具栏紧凑组合容器：用于顶栏 Git 操作簇与 Diff 步进导航，共享 28px 高度、圆角与 1px hairline 边界。 */
export function ToolbarCluster(p: {
  testID?: string;
  tone?: "elevated" | "subtle";
  gap?: number;
  paddingHorizontal?: number;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  return (
    <View
      testID={p.testID}
      style={{
        ...row,
        height: scaledControlHeight("md"),
        gap: p.gap ?? 0,
        paddingHorizontal: p.paddingHorizontal ?? 1,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().clusterBorder,
        backgroundColor: p.tone === "subtle" ? c().clusterSubtleBg : c().clusterBg,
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
        backgroundColor: c().line,
        marginHorizontal: margin,
        alignSelf: "center",
        flexShrink: 0,
        pointerEvents: "none",
        ...p.style,
      }}
    />
  );
}
