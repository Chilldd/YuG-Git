import {
  Canvas,
  Path2D,
  Text,
  View,
  computed,
  createMotion,
  cleanup,
  effect,
  reduceMotion,
  signal,
  type JSX,
  type ViewStyle,
  type Signal,
} from "nsh";
import { Button, Checkbox, Input, Popover } from "nsh/base";
import {
  border,
  dim,
  fill,
  font,
  monoFont,
  motion,
  palette as c,
  pulse,
  row,
  springMotion,
  tabular,
} from "../design/theme";

const paths = {
  down: "m6 9 6 6 6-6",
  pull: "M12 4v11m-4.5-4.5 4.5 4.5 4.5-4.5M5 20h14",
  push: "M12 20V9m-4.5 4.5 4.5-4.5 4.5 4.5M5 4h14",
  branch: "M6 3v12M9 18q9 0 9-9 M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  folder: "M4 20h16q2 0 2-2V8q0-2-2-2h-8L9 3H4Q2 3 2 5v13q0 2 2 2Z",
  tree: "M3 4h6v5H3zM13 14h8v5h-8zM6 9v7h7M13 4h8v5h-8z",
  search: "M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l5 5",
  star: "M12 2 15 8 22 9 17 14 18 21 12 18 6 21 7 14 2 9 9 8Z",
  trash: "M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
  plus: "M5 12h14M12 5v14",
  check: "M20 6 9 17l-5-5",
  refresh: "M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5",
};

type IconName = keyof typeof paths;

export function Icon(p: {
  name: IconName;
  size?: number;
  color?: string;
  rotate?: boolean;
  solid?: boolean;
  busy?: boolean;
}) {
  const dimSize = () => p.size ?? (p.name === "check" ? 10 : 14);
  return (
    <Canvas
      style={{
        width: dimSize(),
        height: dimSize(),
        pointerEvents: "none",
        ...motion(200, "transform, opacity"),
        transform: p.rotate ? "rotate(-90deg)" : "rotate(0deg)",
        ...(p.busy ? pulse(680) : {}),
      }}
      draw={(ctx) => {
        const scale = dimSize() / 24;
        ctx.scale(scale, scale);
        ctx.strokeStyle = p.color ?? c().ink2;
        ctx.lineWidth = p.name === "check" ? 2.8 : 1.65;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        const path = new Path2D(paths[p.name]);
        ctx.stroke(path);
        if (p.solid) {
          ctx.fillStyle = p.color ?? c().accent;
          ctx.fill(path);
        }
      }}
    />
  );
}

export function Btn(p: {
  id?: string;
  label?: string;
  labelLineHeight?: number;
  tip?: string;
  icon?: IconName;
  dot?: string;
  weight?: number;
  busy?: boolean;
  selected?: boolean;
  main?: boolean;
  framed?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  style?: ViewStyle;
  color?: string;
  size?: number;
  children?: JSX.Element;
}) {
  const ink = () => p.color ?? (p.main ? c().ctaInk : p.selected ? c().ink : c().ink2);
  return (
    <Button
      testID={p.id ?? p.tip}
      accessibilityLabel={p.tip ?? p.label}
      tooltip={p.tip}
      onPress={p.onPress}
      disabled={p.disabled}
      style={{
        ...row,
        justifyContent: "center",
        gap: 6,
        height: dim.control,
        minHeight: 0,
        paddingHorizontal: p.label ? 10 : 7,
        paddingVertical: 0,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: p.framed || p.main ? 1 : 0,
        borderColor: p.main ? c().ctaBorder : p.framed ? c().line : "transparent",
        backgroundColor: p.main ? c().ctaBg : p.selected ? c().selected : "transparent",
        boxShadow: p.main ? c().ctaShadow : p.framed ? c().controlShadow : undefined,
        cursor: p.disabled ? "not-allowed" : "pointer",
        opacity: p.disabled ? 0.52 : 1,
        ...motion(130, "background-color, color, border-color, opacity, transform"),
        ...p.style,
      }}
      hoverStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.main ? c().ctaHover : p.selected ? c().selected : c().hover,
              borderColor: p.main ? c().ctaBorder : p.framed ? c().lineStrong : "transparent",
            }
      }
      activeStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.main ? c().ctaActive : c().softActHover,
              boxShadow: p.main ? c().ctaActiveShadow : p.framed ? c().controlActiveShadow : undefined,
              opacity: 0.92,
              transform: reduceMotion() ? undefined : "translateY(1px)",
            }
      }
      focusVisibleStyle={{ outlineWidth: 1.5, outlineOffset: 1, outlineColor: c().accentBorder }}
    >
      {p.dot ? (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: p.dot,
          }}
        />
      ) : null}
      {p.icon ? <Icon name={p.icon} color={ink()} busy={p.busy} /> : null}
      {p.label ? (
        <Text
          style={{
            numberOfLines: 1,
            ...font(p.size ?? 12.5, ink()),
            lineHeight: p.labelLineHeight ?? Math.round((p.size ?? 12.5) * 1.2),
            textAlignVertical: "center",
            fontWeight: p.weight ?? (p.main || p.selected ? 500 : 400),
            flexShrink: 1,
          }}
        >
          {p.label}
        </Text>
      ) : null}
      {p.children}
    </Button>
  );
}

export function Kbd(p: { label: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        backgroundColor: c().surface,
        borderWidth: 1,
        borderColor: c().line,
      }}
    >
      <Text
        style={{
          ...monoFont(10.5, c().ink3),
          lineHeight: 12,
          fontWeight: 500,
          numberOfLines: 1,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

export function Search(p: {
  value: Signal<string>;
  hint: string;
  id?: string;
  submit?: () => void;
  focus?: boolean;
}) {
  return (
    <View
      style={{
        ...row,
        ...border(8),
        height: 34,
        borderColor: c().line,
        paddingHorizontal: 10,
        gap: 8,
        backgroundColor: c().canvas,
        ...motion(150, "border-color, background-color"),
      }}
      focusWithinStyle={{
        borderColor: c().accent,
      }}
    >
      <Icon name="search" size={13} color={c().ink3} />
      <Input
        testID={p.id}
        value={p.value()}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onChange={(e) => p.value.set(e.value)}
        style={{
          ...fill,
          ...font(12.5, c().ink),
          lineHeight: 16,
          textAlignVertical: "center",
          placeholderColor: c().ink3,
          caretColor: c().accent,
          height: "100%",
          padding: 0,
          borderWidth: 0,
          backgroundColor: "transparent",
          outlineWidth: 0,
        }}
        focusVisibleStyle={{ outlineWidth: 0 }}
      />
    </View>
  );
}

export function Flyout(p: {
  id: string;
  open: Signal<string>;
  width: number;
  trigger: JSX.Element;
  children: JSX.Element;
  above?: boolean;
  end?: boolean;
}) {
  const fade = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          filter: "blur(6px)",
          clipPath: p.above ? "inset(14% 0 0 0 round 12px)" : "inset(0 0 14% 0 round 12px)",
        };
  return (
    <Popover
      open={p.open() === p.id}
      onOpenChange={(e) => {
        if (e.open) p.open.set(p.id);
        else if (p.open() === p.id) p.open.set("");
      }}
      trigger={p.trigger}
      placement={p.above ? "top" : "bottom"}
      align={p.end ? "end" : "start"}
      offset={8}
      popupStartingStyle={fade()}
      popupEndingStyle={fade()}
      popupStyle={{
        ...border(dim.radiusOverlay),
        borderColor: c().lineStrong,
        width: p.width,
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 10,
        gap: 8,
        filter: "none",
        clipPath: "inset(0 0 0 0 round 12px)",
        ...motion(220, "opacity, filter, clip-path"),
      }}
    >
      {p.children}
    </Popover>
  );
}

// 只在当前内容上播放一次淡入，避免全局布局动画保留上一份文字。
export function contentOpacity(...sources: (() => unknown)[]) {
  const fade = createMotion();
  effect(() => {
    for (const read of sources) read();
    if (reduceMotion()) return;
    void fade.play({ keyframes: { opacity: [0.72, 1] }, duration: 220, easing: "easeOut" });
  });
  cleanup(() => fade.stop());
  return fade.opacity;
}

export function Reveal(p: { style?: ViewStyle; children: JSX.Element }) {
  const opacity = contentOpacity();
  return <View style={{ ...p.style, opacity }}>{p.children}</View>;
}

export function Check(p: {
  on: boolean;
  partial?: boolean;
  disabled?: boolean;
  tip?: string;
  toggle: () => void;
  label: string;
}) {
  const checked = () => p.on || p.partial;
  return (
    <Checkbox
      testID={p.label}
      accessibilityLabel={p.label}
      tooltip={p.tip}
      checked={p.on}
      indeterminate={p.partial}
      disabled={p.disabled}
      onChange={p.disabled ? undefined : p.toggle}
      style={{
        width: 15,
        height: 15,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4.5,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: checked() ? c().cbBg : c().cbBorder,
        backgroundColor: checked() ? c().cbBg : "transparent",
        opacity: p.disabled ? 0.42 : 1,
        cursor: p.disabled ? "not-allowed" : "pointer",
        ...motion(150, "background-color, border-color, transform"),
      }}
      hoverStyle={p.disabled ? undefined : { borderColor: checked() ? c().cbBg : c().ink3 }}
      activeStyle={p.disabled || reduceMotion() ? undefined : { transform: "translateY(0.5px)" }}
      indicator={
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            opacity: checked() ? 1 : 0,
            transform: checked() ? "scale(1)" : "scale(0.5)",
            ...springMotion("opacity, transform", true),
          }}
        >
          {p.partial ? (
            <View
              style={{ width: 7, height: 1.5, borderRadius: 1, backgroundColor: c().cbInk, pointerEvents: "none" }}
            />
          ) : (
            <Icon name="check" size={9.5} color={c().cbInk} />
          )}
        </View>
      }
    />
  );
}

type Tone = "neutral" | "accent" | "add" | "del";

export function Badge(p: {
  label: string;
  tone?: Tone;
  mono?: boolean;
  bordered?: boolean;
  size?: number;
  weight?: number;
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
      style={{
        paddingHorizontal: 6.5,
        paddingVertical: 2,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bg(),
        ...(p.bordered ? { borderWidth: 1, borderColor: bc() } : {}),
        ...p.style,
      }}
    >
      <Text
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

export function Segmented(p: { options: readonly string[]; active: number; onSelect: (index: number) => void }) {
  const rects = signal<Record<number, { x: number; width: number }>>({});
  const activeRect = computed(() => rects()[p.active]);
  return (
    <View
      style={{
        ...row,
        backgroundColor: c().surface,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().line,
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
            width: activeRect()?.width ?? 0,
            transform: `translateX(${activeRect()?.x ?? 0}px)`,
            opacity: activeRect() ? 1 : 0,
            pointerEvents: "none",
            ...springMotion("all"),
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
              size={12}
              style={{
                height: 22,
                paddingHorizontal: 9,
                borderRadius: dim.radiusSm,
                borderWidth: 0,
                backgroundColor: "transparent",
                boxShadow: undefined,
              }}
              selected={p.active === i}
              onPress={() => p.onSelect(i)}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

export function Banner(p: {
  tone?: "warn" | "danger";
  reveal?: boolean;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const boxStyle = (): ViewStyle => ({
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: c().warnBg,
    borderBottomWidth: 1,
    borderColor: c().warnBorder,
    borderLeftWidth: 3,
    borderLeftColor: p.tone === "danger" ? c().delInk : c().accent,
    ...p.style,
  });
  return p.reveal ? (
    <Reveal style={boxStyle()}>{p.children as JSX.Element}</Reveal>
  ) : (
    <View style={boxStyle()}>{p.children}</View>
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

export function PanelHeader(p: { style?: ViewStyle; children: JSX.Element | (JSX.Element | null)[] }) {
  return (
    <View
      style={{
        ...row,
        height: dim.subbar,
        paddingHorizontal: 16,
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

export function Skeleton(p: { code?: boolean; log?: boolean }) {
  return (
    <View style={{ ...fill, padding: 16, overflow: "hidden", gap: p.code ? 11 : 18, ...pulse(1600) }}>
      {Array.from({ length: p.code ? 22 : 6 }, (_, i) => (
        <View style={{ ...row, gap: 12 }}>
          <View
            style={{
              width: p.code ? 28 : 14,
              height: p.code ? 11 : 14,
              borderRadius: 4,
              backgroundColor: c().pillBg,
            }}
          />
          <View style={{ gap: 6, width: (42 + ((i * 19) % 42) + "%") as `${number}%` }}>
            <View style={{ height: p.code ? 11 : 12, borderRadius: 4, backgroundColor: c().pillBg }} />
            {!p.code && !p.log ? (
              <View style={{ height: 9, width: "58%", borderRadius: 4, backgroundColor: c().surface }} />
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}
