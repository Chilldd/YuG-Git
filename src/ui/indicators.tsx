import { Text, View, cleanup, computed, keymap, signal, type ViewRef, type ViewStyle } from "nsh";
import { dim, palette as c, row, scaledControlHeight, textToken } from "../design/theme";
import {
  createSelectionGate,
  createSlidingBar,
  createSlidingIndicator,
  interactionTransition,
} from "./motion";
import { Icon, type IconName } from "./icons";
import { Btn } from "./inputs";
import { createDelayedTip, tipBubble } from "./tooltip";

type Tone =
  | "neutral"
  | "accent"
  | "add"
  | "del"
  | "head"
  | "current"
  | "branch"
  | "remote"
  | "tag"
  | "modified"
  | "renamed"
  | "untracked"
  | "conflict";

export function Badge(p: {
  testID?: string;
  label: string;
  icon?: IconName;
  tone?: Tone;
  mono?: boolean;
  bordered?: boolean;
  size?: number;
  weight?: 400 | 500 | 600;
  tooltip?: string;
  accessibilityLabel?: string;
  style?: ViewStyle;
}) {
  const hasIcon = computed(() => !!p.icon);
  const tone = () => p.tone ?? "neutral";
  const colors = () => {
    const t = c();
    switch (tone()) {
      case "accent":
        return { bg: t.accentSoft, ink: t.accent, border: t.accentBorder };
      case "add":
        return { bg: t.statusAddedBg, ink: t.statusAddedInk, border: t.statusAddedBorder };
      case "del":
        return { bg: t.statusDeletedBg, ink: t.statusDeletedInk, border: t.statusDeletedBorder };
      case "modified":
        return { bg: t.statusModifiedBg, ink: t.statusModifiedInk, border: t.statusModifiedBorder };
      case "renamed":
        return { bg: t.statusRenamedBg, ink: t.statusRenamedInk, border: t.statusRenamedBorder };
      case "untracked":
        return { bg: t.statusUntrackedBg, ink: t.statusUntrackedInk, border: t.statusUntrackedBorder };
      case "conflict":
        return { bg: t.statusConflictBg, ink: t.statusConflictInk, border: t.statusConflictBorder };
      case "head":
        return { bg: t.graphRefHeadBg, ink: t.graphRefHeadInk, border: t.graphRefHeadBg };
      case "current":
        return { bg: t.graphRefCurrentBg, ink: t.graphRefCurrentInk, border: t.graphRefCurrentBorder };
      case "branch":
        return { bg: t.graphRefBranchBg, ink: t.graphRefBranchInk, border: t.graphRefBranchBorder };
      case "remote":
        return { bg: t.graphRefRemoteBg, ink: t.graphRefRemoteInk, border: t.graphRefRemoteBorder };
      case "tag":
        return { bg: t.graphRefTagBg, ink: t.graphRefTagInk, border: t.graphRefTagBorder };
      case "neutral":
      default:
        return { bg: t.pillBg, ink: t.ink2, border: t.line };
    }
  };
  const textStyle = () =>
    p.mono ? { ...textToken("shortcut", colors().ink), fontWeight: 500 as const } : textToken("badge", colors().ink);
  const tip = createDelayedTip();
  const tipText = () => p.tooltip;
  return (
    <View
      testID={p.testID}
      accessible={p.accessibilityLabel ? true : undefined}
      accessibilityLabel={p.accessibilityLabel}
      tooltip={tipBubble(tipText(), "top", tip.open())}
      onMouseEnter={() => {
        if (tipText()) tip.enter();
      }}
      onMouseLeave={() => tip.leave()}
      style={{
        flexDirection: "row",
        gap: p.icon ? 3 : 0,
        paddingHorizontal: 6.5,
        paddingVertical: 2,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors().bg,
        ...interactionTransition("field", "background-color, border-color"),
        ...(p.bordered
          ? {
              borderWidth: 1,
              borderColor: colors().border,
              ...(tone() === "remote" ? { borderStyle: "dashed" as const } : {}),
            }
          : {}),
        ...p.style,
      }}
    >
      <If when={hasIcon()}>
        <Icon name={p.icon!} size={11} color={colors().ink} />
      </If>
      <Text
        accessibilityElementsHidden={p.accessibilityLabel ? true : undefined}
        style={{
          ...textStyle(),
          ...(p.weight !== undefined ? { fontWeight: p.weight } : {}),
          numberOfLines: 1,
          flexShrink: 1,
          minWidth: 0,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

/** 统一计数徽标：用于仓库数、导航页签数与侧栏文件总数，确保高度、圆角与等宽数字完全一致。 */
export function CountPill(p: {
  testID?: string;
  value: string;
  active?: boolean;
  tone?: "track" | "accent" | "subtle" | "transparent";
  role?: "status";
  liveRegion?: "polite";
  style?: ViewStyle;
}) {
  const bg = () => {
    if (p.tone === "transparent") return "transparent";
    if (p.tone === "accent") return c().reviewCtaBg;
    if (p.tone === "subtle") return c().subToolbarBg;
    return c().segTrackBg;
  };
  const ink = () => (p.tone === "accent" ? c().reviewCtaInk : p.active ? c().ink : c().ink3);
  return (
    <View
      style={{
        minWidth: 18,
        height: 18,
        paddingHorizontal: 5,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        backgroundColor: bg(),
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        ...p.style,
      }}
    >
      <Text
        testID={p.testID}
        role={p.role}
        accessibilityLiveRegion={p.liveRegion}
        style={{
          ...textToken("badge", ink()),
          numberOfLines: 1,
        }}
      >
        {p.value}
      </Text>
    </View>
  );
}

export function DiffStat(p: {
  added: number;
  deleted: number;
  size?: number;
  blocks?: boolean;
  accessibilityLabel?: string;
}) {
  const blockTones = computed<readonly ("add" | "del" | "neutral")[]>(() => {
    const total = p.added + p.deleted;
    if (total <= 0) return ["neutral", "neutral", "neutral", "neutral", "neutral"];
    let addSlots = Math.round((p.added / total) * 5);
    if (p.added > 0 && addSlots === 0) addSlots = 1;
    if (p.deleted > 0 && addSlots === 5) addSlots = 4;
    const delSlots = p.deleted > 0 ? 5 - addSlots : 0;
    return [
      ...Array<"add">(addSlots).fill("add"),
      ...Array<"del">(delSlots).fill("del"),
      ...Array<"neutral">(Math.max(0, 5 - addSlots - delSlots)).fill("neutral"),
    ];
  });
  return (
    <View
      accessible
      accessibilityLabel={p.accessibilityLabel ?? `新增 ${p.added} 行，删除 ${p.deleted} 行`}
      style={{ ...row, gap: 5, flexShrink: 0 }}
    >
      <Text
        accessibilityElementsHidden
        style={{ ...textToken("monoStrong", c().addInk), numberOfLines: 1 }}
      >
        {"+" + p.added}
      </Text>
      <Text
        accessibilityElementsHidden
        style={{ ...textToken("monoStrong", c().delInk), numberOfLines: 1 }}
      >
        {"−" + p.deleted}
      </Text>
      <If when={!!p.blocks}>
        <View accessibilityElementsHidden style={{ ...row, gap: 2, marginLeft: 2 }}>
          {blockTones().map((tone) => (
            <View
              style={{
                width: 4.5,
                height: 4.5,
                borderRadius: 1.5,
                backgroundColor:
                  tone === "add" ? c().addBar : tone === "del" ? c().delBar : c().line,
              }}
            />
          ))}
        </View>
      </If>
    </View>
  );
}

const statusCodeLabels: Record<string, string> = {
  M: "已修改",
  A: "已新增",
  D: "已删除",
  R: "已重命名",
  C: "已复制",
  T: "类型变更",
  U: "未跟踪的新文件",
  "!": "存在合并冲突",
  "?": "未跟踪",
  "·": "无改动",
};

export function describeStatusCode(label: string, blocked?: boolean): string {
  let base: string;
  if (label.length === 2 && statusCodeLabels[label[0]!] && statusCodeLabels[label[1]!]) {
    base = `暂存区${statusCodeLabels[label[0]!]}，工作区${statusCodeLabels[label[1]!]}`;
  } else {
    base = statusCodeLabels[label] ?? `状态 ${label}`;
  }
  return blocked ? `${base}，暂不可提交` : base;
}

export function StatusCodeMark(p: {
  label: string;
  tone?: Tone;
  emphasize?: boolean;
  blocked?: boolean;
  accessibilityLabel?: string;
}) {
  const statusKind = () => {
    if (p.blocked || p.label.includes("!")) return "conflict";
    if (p.label.includes("?") || p.label.includes("U")) return "untracked";
    if (p.label.includes("R") || p.label.includes("C")) return "renamed";
    if (p.label.includes("A")) return "added";
    if (p.label.includes("D")) return "deleted";
    if (p.label.includes("M") || p.label.includes("T")) return "modified";
    if (p.tone === "add") return "added";
    if (p.tone === "del") return "deleted";
    if (p.tone === "accent") return "modified";
    return "unchanged";
  };
  const colors = () => {
    const t = c();
    switch (statusKind()) {
      case "added":
        return { bg: t.stAddedBg, ink: t.stSolidInk };
      case "modified":
        return { bg: t.stModifiedBg, ink: t.stSolidInk };
      case "deleted":
        return { bg: t.stDeletedBg, ink: t.stSolidInk };
      case "renamed":
        return { bg: t.stRenamedBg, ink: t.stSolidInk };
      case "untracked":
        return { bg: t.stUntrackedBg, ink: t.stSolidInk };
      case "conflict":
        return { bg: t.stConflictBg, ink: t.stSolidInk };
      case "unchanged":
      default:
        return { bg: "transparent", ink: t.ink3 };
    }
  };
  const useTextPill = () => p.label.length > 1 || statusKind() === "renamed" || statusKind() === "unchanged";
  const iconName = (): IconName | null => {
    if (useTextPill()) return null;
    switch (statusKind()) {
      case "added":
        return "plus";
      case "modified":
        return "changes";
      case "deleted":
        return "minus";
      case "untracked":
        return "question";
      case "conflict":
        return "blocked";
      default:
        return null;
    }
  };
  const showFill = () => statusKind() !== "unchanged";
  return (
    <View
      accessible
      accessibilityLabel={p.accessibilityLabel ?? describeStatusCode(p.label, p.blocked)}
      style={{
        ...row,
        width: p.label.length > 1 ? undefined : 16,
        minWidth: 16,
        height: 16,
        paddingHorizontal: p.label.length > 1 ? 4 : 0,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        backgroundColor: showFill() ? colors().bg : "transparent",
      }}
    >
      {iconName() ? (
        <Icon name={iconName()!} size={10} color={colors().ink} />
      ) : (
        <Text
          accessibilityElementsHidden
          style={{
            ...textToken("shortcut", colors().ink),
            fontSize: 10,
            lineHeight: 14,
            fontWeight: 600,
            textAlign: "center",
            numberOfLines: 1,
          }}
        >
          {p.label}
        </Text>
      )}
    </View>
  );
}

// 首次测量或恢复初始选择时直接定位，用户选择后再启用弹簧过渡。
export const indicatorSelection = createSelectionGate;

export function SlidingUnderline(p: {
  activeKey?: string | number;
  rect?: { x: number; width: number };
  inset?: number;
  left?: number;
  bottom?: number;
  top?: number;
  height?: number;
  radius?: number;
  color?: string;
  borderWidth?: number;
  borderColor?: string;
  boxShadow?: string;
  animate?: boolean;
}) {
  const indicator = createSlidingIndicator({
    key: () => (p.activeKey !== undefined ? p.activeKey : p.rect ? `${p.rect.x}:${p.rect.width}` : ""),
    rect: () => p.rect,
    inset: () => p.inset ?? 0,
    baseWidth: () => 100,
    animate: () => p.animate !== false,
    spring: "underline",
  });
  return (
    <View
      style={{
        position: "absolute",
        ...(p.top !== undefined ? { top: p.top } : { bottom: p.bottom ?? 0 }),
        left: p.left ?? 0,
        width: 100,
        height: p.height ?? 2,
        borderRadius: p.radius ?? 1,
        borderCurve: "continuous",
        backgroundColor: p.color ?? c().accent,
        ...(p.borderWidth ? { borderWidth: p.borderWidth, borderColor: p.borderColor } : {}),
        ...(p.boxShadow ? { boxShadow: p.boxShadow } : {}),
        ...indicator.style,
      }}
    />
  );
}

export function Segmented(p: {
  options: readonly (string | { label?: string; icon?: IconName; accessibilityLabel: string; tip?: string })[];
  active: number;
  onSelect: (index: number) => void;
  accessibilityLabel?: string;
}) {
  const controls = new Map<number, ViewRef>();
  function focusOption(index: number) {
    selection.select(index);
    controls.get(index)?.focus();
  }
  let unbind: (() => void) | undefined;
  function releaseKeys() {
    unbind?.();
    unbind = undefined;
  }
  cleanup(releaseKeys);
  function bindKeys() {
    releaseKeys();
    const next = () => focusOption((p.active + 1) % p.options.length);
    const previous = () => focusOption((p.active + p.options.length - 1) % p.options.length);
    unbind = keymap.bind({
      ArrowRight: next, ArrowDown: next, ArrowLeft: previous, ArrowUp: previous,
      Home: () => focusOption(0), End: () => focusOption(p.options.length - 1),
    }, { forFocus: true });
  }
  const rects = signal<Record<number, { x: number; width: number }>>({});
  const selection = createSelectionGate(() => p.active, (i) => p.onSelect(i));
  const activeRect = computed(() => rects()[p.active]);
  const baseWidth = () => rects()[0]?.width || activeRect()?.width || 1;
  const indicator = createSlidingIndicator({
    key: () => p.active,
    rect: activeRect,
    baseWidth,
    animate: selection.animate,
    spring: "responsive",
  });
  return (
    <View
      role="radiogroup"
      accessibilityLabel={p.accessibilityLabel}
      onFocusIn={bindKeys}
      onFocusOut={releaseKeys}
      style={{
        ...row,
        height: scaledControlHeight("md"),
        backgroundColor: c().segTrackBg,
        borderRadius: dim.radius + 1,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().segTrackBorder,
        padding: 1,
      }}
    >
      <View style={{ ...row, height: "100%", gap: 2 }}>
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            borderRadius: dim.radius - 1,
            borderCurve: "continuous",
            backgroundColor: c().segActiveBg,
            borderWidth: 1,
            borderColor: c().segActiveBorder,
            boxShadow: c().segmentShadow,
            width: baseWidth(),
            ...indicator.style,
          }}
        />
        {p.options.map((option, i) => {
          const item = typeof option === "string" ? { label: option, accessibilityLabel: option } : option;
          return (
          <View
            onLayout={(e) => {
              const { x } = e.bounds.origin;
              const { width } = e.bounds.size;
              const prev = rects()[i];
              if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.width - width) > 0.5) {
                rects.set({ ...rects(), [i]: { x, width } });
              }
            }}
          >
            <Btn
              label={item.label}
              icon={item.icon}
              tip={item.tip}
              accessibilityLabel={item.accessibilityLabel}
              role="radio"
              controlRef={(node) => {
                if (node) controls.set(i, node);
                else controls.delete(i);
              }}
              size={12}
              density="sm"
              color={p.active === i ? c().ink : c().ink3}
              weight={p.active === i ? 500 : 400}
              accessibilityState={{ checked: p.active === i, selected: p.active === i }}
              style={{
                height: scaledControlHeight("md") - 4,
                minHeight: scaledControlHeight("md") - 4,
                paddingHorizontal: item.label ? 9 : 6,
                borderWidth: 0,
                backgroundColor: "transparent",
                boxShadow: undefined,
              }}
              hoverStyle={{ backgroundColor: p.active === i ? "transparent" : c().hover }}
              activeStyle={{
                backgroundColor: p.active === i ? "transparent" : c().pressed,
                boxShadow: undefined,
              }}
              selected={p.active === i}
              onPress={() => focusOption(i)}
            />
          </View>
          );
        })}
      </View>
    </View>
  );
}

export function ActiveBar(p: { inset?: number }) {
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: p.inset ?? 8,
        bottom: p.inset ?? 8,
        width: 2.5,
        borderRadius: 2,
        backgroundColor: c().selectionBar,
        pointerEvents: "none",
      }}
    />
  );
}

// 列表共享单根滑动指示条，仅驱动原生 UI 线程 AnimatedValue transform / opacity，支持随时中断反向且缩放零漂移。
export function SlidingActiveBar(p: {
  spring?: "fileSelection" | "responsive";
  index: number;
  row: { height: number; marginBottom?: number };
  inset: number;
  left?: number;
  inactive?: boolean;
}) {
  const bar = createSlidingBar({
    index: () => p.index,
    rowHeight: () => p.row.height,
    rowGap: () => p.row.marginBottom ?? 0,
    inset: () => p.inset,
    spring: p.spring ?? "responsive",
  });
  return (
    <View
      style={{
        position: "absolute",
        left: p.left ?? 8,
        top: 0,
        width: 2.5,
        height: p.row.height - 2 * p.inset,
        borderRadius: 2,
        backgroundColor: p.inactive ? c().selectionBarInactive : c().selectionBar,
        ...bar.style,
      }}
    />
  );
}

/** 轻量 ahead/behind 同步计数：细线箭头 + 等宽数字，无冗余胶囊底，用于侧栏分支、概览与状态栏。 */
export function AheadBehindBadge(p: {
  ahead?: number | null;
  behind?: number | null;
  showSynced?: boolean;
  alignRight?: boolean;
  minWidth?: number;
  color?: string;
  style?: ViewStyle;
}) {
  const ahead = () => p.ahead ?? 0;
  const behind = () => p.behind ?? 0;
  const hasDelta = () => ahead() > 0 || behind() > 0;
  const fg = () => p.color ?? c().ink3;
  return (
    <If when={hasDelta() || !!p.showSynced}>
      <View
        accessibilityLabel={
          hasDelta()
            ? [ahead() > 0 ? `领先 ${ahead()}` : "", behind() > 0 ? `落后 ${behind()}` : ""]
                .filter(Boolean)
                .join("，")
            : "已同步"
        }
        style={{
          ...row,
          gap: 6,
          minWidth: p.minWidth,
          justifyContent: p.alignRight ? "flex-end" : "flex-start",
          flexShrink: 0,
          ...p.style,
        }}
      >
        {hasDelta() ? (
          <>
            {ahead() > 0 ? (
              <View style={{ ...row, gap: 2 }}>
                <Icon name="arrowUp" size={10} color={fg()} />
                <Text style={{ ...textToken("shortcut", fg()), fontSize: 11, fontWeight: 500, numberOfLines: 1 }}>
                  {String(ahead())}
                </Text>
              </View>
            ) : null}
            {behind() > 0 ? (
              <View style={{ ...row, gap: 2 }}>
                <Icon name="arrowDown" size={10} color={fg()} />
                <Text style={{ ...textToken("shortcut", fg()), fontSize: 11, fontWeight: 500, numberOfLines: 1 }}>
                  {String(behind())}
                </Text>
              </View>
            ) : null}
          </>
        ) : (
          <Text style={{ ...textToken("caption", c().ink3), fontSize: 11, numberOfLines: 1 }}>已同步</Text>
        )}
      </View>
    </If>
  );
}
