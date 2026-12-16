import {
  Canvas,
  Path2D,
  Text,
  View,
  createMotion,
  cleanup,
  effect,
  reduceMotion,
  type JSX,
  type ViewStyle,
  type Signal,
} from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { border, dim, fill, font, motion, palette as c, pulse, row } from "../design/theme";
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
};
type IconName = keyof typeof paths;
export function Icon(p: {
  name: IconName;
  color?: string;
  rotate?: boolean;
  solid?: boolean;
  busy?: boolean;
}) {
  return (
    <Canvas
      style={{
        width: p.name === "check" ? 10 : 14,
        height: p.name === "check" ? 10 : 14,
        ...motion(200, "transform"),
        transform: p.rotate ? "rotate(-90deg)" : "rotate(0deg)",
        ...(p.busy ? pulse(680) : {}),
      }}
      draw={(ctx) => {
        const scale = (p.name === "check" ? 10 : 14) / 24;
        ctx.scale(scale, scale);
        ctx.strokeStyle = p.color ?? c().ink2;
        ctx.lineWidth = p.name === "check" ? 2.8 : 1.6;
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
        gap: 5,
        height: dim.control,
        minHeight: 0,
        paddingHorizontal: p.label ? 9 : 6,
        paddingVertical: 0,
        borderRadius: dim.radius,
        borderWidth: 0,
        backgroundColor: p.main ? c().ctaBg : p.selected ? c().selected : "transparent",
        ...(p.framed || p.main ? border() : {}),
        ...motion(),
        ...p.style,
      }}
      hoverStyle={{ backgroundColor: p.main ? c().ctaHover : c().hover }}
      activeStyle={{ backgroundColor: p.main ? c().ctaBg : c().selected }}
      focusVisibleStyle={{ outlineWidth: 1, outlineColor: c().accent }}
    >
      {p.dot ? <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: p.dot }} /> : null}
      {p.icon ? <Icon name={p.icon} color={ink()} busy={p.busy} /> : null}
      {p.label ? (
        <Text
          style={{
            numberOfLines: 1,
            ...font(p.size ?? 13, ink()),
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
        ...border(),
        height: 34,
        borderRadius: 7,
        borderColor: c().line,
        paddingHorizontal: 10,
        gap: 8,
        backgroundColor: c().canvas,
      }}
      focusWithinStyle={{ borderColor: c().lineStrong }}
    >
      <Icon name="search" />
      <Input
        testID={p.id}
        value={p.value()}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onChange={(e) => p.value.set(e.value)}
        style={{
          ...fill,
          ...font(13),
          height: 27,
          padding: 0,
          borderWidth: 0,
          backgroundColor: "transparent",
        }}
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
  const fade = () => (reduceMotion() ? {} : { opacity: 0, transform: "translateY(-4px)" });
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
        ...border(),
        width: p.width,
        borderRadius: 12,
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 10,
        gap: 8,
        ...motion(200, "opacity, transform"),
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
    void fade.play({ keyframes: { opacity: [0.78, 1] }, duration: 180, easing: "easeOut" });
  });
  cleanup(() => fade.stop());
  return fade.opacity;
}
export function Reveal(p: { style?: ViewStyle; children: JSX.Element }) {
  const opacity = contentOpacity();
  return <View style={{ ...p.style, opacity }}>{p.children}</View>;
}
export function Skeleton(p: { code?: boolean; log?: boolean }) {
  return (
    <View style={{ ...fill, padding: 16, overflow: "hidden", gap: p.code ? 12 : 22, ...pulse() }}>
      {Array.from({ length: p.code ? 22 : 6 }, (_, i) => (
        <View style={{ ...row, gap: 12 }}>
          <View
            style={{ width: p.code ? 30 : 14, height: 12, borderRadius: 3, backgroundColor: c().pillBg }}
          />
          <View style={{ gap: 7, width: (44 + ((i * 17) % 40) + "%") as `${number}%` }}>
            <View style={{ height: 12, borderRadius: 3, backgroundColor: c().pillBg }} />
            {!p.code && !p.log ? (
              <View style={{ height: 9, width: "60%", backgroundColor: c().surface }} />
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}
