import { Text, View, computed, signal, type ViewStyle } from "nsh";
import { dim, font, monoFont, palette as c, row, tabular } from "../design/theme";
import { feedback, springMotion } from "./motion";
import { Icon } from "./icons";
import { Btn } from "./inputs";

type Tone = "neutral" | "accent" | "add" | "del";

export function Badge(p: {
  label: string;
  tone?: Tone;
  mono?: boolean;
  bordered?: boolean;
  size?: number;
  weight?: number;
  tooltip?: string;
  accessibilityLabel?: string;
  style?: ViewStyle;
}) {
  const tone = () => p.tone ?? "neutral";
  const bg = () =>
    ({
      neutral: c().pillBg,
      accent: c().accentSoft,
      add: c().addBadgeBg,
      del: c().delBadgeBg,
    })[tone()];
  const fg = () =>
    ({
      neutral: c().ink2,
      accent: c().accent,
      add: c().addInk,
      del: c().delInk,
    })[tone()];
  const bc = () => (tone() === "accent" ? c().accentBorder : c().line);
  const textStyle = () =>
    p.mono ? monoFont(p.size ?? 11, fg()) : { ...font(p.size ?? 11, fg()), ...tabular };
  return (
    <View
      accessible={p.accessibilityLabel ? true : undefined}
      accessibilityLabel={p.accessibilityLabel}
      tooltip={p.tooltip ?? p.label}
      style={{
        paddingHorizontal: 6.5,
        paddingVertical: 2,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bg(),
        ...feedback("field", "background-color, border-color"),
        ...(p.bordered ? { borderWidth: 1, borderColor: bc() } : {}),
        ...p.style,
      }}
    >
      <Text
        accessibilityElementsHidden={p.accessibilityLabel ? true : undefined}
        style={{
          ...textStyle(),
          lineHeight: Math.round((p.size ?? 11) * 1.2),
          fontWeight: p.weight ?? 500,
          numberOfLines: 1,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

export function DiffStat(p: { added: number; deleted: number; size?: number; accessibilityLabel?: string }) {
  const size = () => p.size ?? 12;
  const lineHeight = () => Math.max(17, Math.round(size() * 1.3));
  return (
    <View
      accessible
      accessibilityLabel={p.accessibilityLabel ?? `新增 ${p.added} 行，删除 ${p.deleted} 行`}
      style={{ ...row, gap: 6, flexShrink: 0 }}
    >
      <Text
        accessibilityElementsHidden
        style={{ ...monoFont(size(), c().addInk), lineHeight: lineHeight(), fontWeight: 500, numberOfLines: 1 }}
      >
        {"+" + p.added}
      </Text>
      <Text
        accessibilityElementsHidden
        style={{ ...monoFont(size(), c().delInk), lineHeight: lineHeight(), fontWeight: 500, numberOfLines: 1 }}
      >
        {"−" + p.deleted}
      </Text>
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
  const tone = () => p.tone ?? "neutral";
  const fg = () =>
    ({
      neutral: c().ink3,
      accent: c().accent,
      add: c().addInk,
      del: c().delInk,
    })[tone()];
  return (
    <View
      accessible
      accessibilityLabel={p.accessibilityLabel ?? describeStatusCode(p.label, p.blocked)}
      style={{
        ...row,
        width: p.blocked ? undefined : 22,
        minWidth: 22,
        height: 18,
        paddingHorizontal: p.blocked ? 4 : 0,
        gap: p.blocked ? 3 : 0,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        borderWidth: p.blocked ? 1 : 0,
        borderColor: p.blocked ? fg() : "transparent",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        backgroundColor: p.emphasize || p.blocked ? c().delBadgeBg : "transparent",
      }}
    >
      {p.blocked ? <Icon name="blocked" size={10} color={fg()} /> : null}
      <Text
        accessibilityElementsHidden
        style={{
          ...monoFont(11, fg()),
          lineHeight: 13,
          fontWeight: 600,
          textAlign: "center",
          numberOfLines: 1,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

// 首次测量或恢复初始选择时直接定位，用户选择后再启用弹簧过渡。
export function indicatorSelection<T extends number | string | boolean>(active: () => T, select: (key: T) => void) {
  const initial = active();
  const moved = signal(false);
  return {
    animate: () => moved() || (initial !== "" && active() !== initial),
    select(key: T) {
      moved.set(true);
      select(key);
    },
  };
}

export function SlidingUnderline(p: {
  rect?: { x: number; width: number };
  inset?: number;
  left?: number;
  bottom?: number;
  animate?: boolean;
}) {
  const inset = () => p.inset ?? 0;
  const x = () => (p.rect?.x ?? 0) + inset();
  const width = () => Math.max(0, (p.rect?.width ?? 0) - 2 * inset());
  let lastRect: { x: number; width: number } | undefined;
  const animate = () => {
    const rect = p.rect;
    const moved = p.animate !== false && rect !== undefined && lastRect !== undefined;
    lastRect = rect;
    return moved;
  };
  return (
    <View
      style={{
        position: "absolute",
        bottom: p.bottom ?? 0,
        left: p.left ?? 0,
        width: 100,
        height: 2,
        borderRadius: 1,
        backgroundColor: c().accent,
        transformOrigin: "left center",
        transform: `translateX(${x()}px) scaleX(${width() / 100})`,
        opacity: p.rect ? 1 : 0,
        pointerEvents: "none",
        ...(animate() ? springMotion("indicator") : {}),
      }}
    />
  );
}

export function Segmented(p: {
  options: readonly string[];
  active: number;
  onSelect: (index: number) => void;
  accessibilityLabel?: string;
}) {
  const rects = signal<Record<number, { x: number; width: number }>>({});
  const selection = indicatorSelection(() => p.active, (i) => p.onSelect(i));
  const activeRect = computed(() => rects()[p.active]);
  const baseWidth = () => rects()[0]?.width || activeRect()?.width || 1;
  return (
    <View
      role="radiogroup"
      accessibilityLabel={p.accessibilityLabel}
      onKeyDown={(e) => {
        if (!p.options.length) return;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          selection.select((p.active + 1) % p.options.length);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          selection.select((p.active - 1 + p.options.length) % p.options.length);
        }
      }}
      style={{
        ...row,
        backgroundColor: c().hover,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().controlBorder,
        padding: 2,
      }}
    >
      <View style={{ ...row, gap: 2 }}>
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            borderRadius: dim.radiusSm,
            borderCurve: "continuous",
            backgroundColor: c().surfaceElevated,
            boxShadow: c().segmentShadow,
            width: baseWidth(),
            transformOrigin: "left center",
            transform: `translateX(${activeRect()?.x ?? 0}px) scaleX(${(activeRect()?.width ?? 0) / baseWidth()})`,
            opacity: activeRect() ? 1 : 0,
            pointerEvents: "none",
            ...(selection.animate() ? springMotion("indicator") : {}),
          }}
        />
        {p.options.map((label, i) => (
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
              label={label}
              role="radio"
              size={12}
              density="xs"
              accessibilityState={{ checked: p.active === i, selected: p.active === i }}
              style={{
                paddingHorizontal: 9,
                borderWidth: 0,
                backgroundColor: "transparent",
                boxShadow: undefined,
              }}
              selected={p.active === i}
              onPress={() => selection.select(i)}
            />
          </View>
        ))}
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
        backgroundColor: c().accent,
        pointerEvents: "none",
      }}
    />
  );
}

// 列表共享单根滑动指示条，仅驱动 GPU transform / opacity，避免逐行销毁重建与重排。
export function SlidingActiveBar(p: {
  index: number;
  row: { height: number; marginBottom?: number };
  inset: number;
  left?: number;
}) {
  let lastY: number | undefined;
  let lastVisible = false;
  const visible = () => p.index >= 0;
  const currentY = () => p.index * (p.row.height + (p.row.marginBottom ?? 0)) + p.inset;
  const animate = () => {
    const shown = visible();
    const next = shown ? currentY() : undefined;
    const moved = lastY !== undefined && next !== undefined && next !== lastY;
    const revealed = !lastVisible && shown && lastY !== undefined;
    const hidden = lastVisible && !shown;
    lastVisible = shown;
    if (shown) lastY = next;
    return moved || revealed || hidden;
  };
  return (
    <View
      style={{
        position: "absolute",
        left: p.left ?? 8,
        top: 0,
        width: 2.5,
        height: p.row.height - 2 * p.inset,
        borderRadius: 2,
        backgroundColor: c().accent,
        opacity: visible() ? 1 : 0,
        transform: `translateY(${visible() ? currentY() : (lastY ?? 0)}px) scaleY(${visible() ? 1 : 0.25})`,
        pointerEvents: "none",
        ...(animate() ? springMotion("indicator") : {}),
      }}
    />
  );
}
