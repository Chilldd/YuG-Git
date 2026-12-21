import { Text, View, computed, reduceMotion, windowSize, type Signal, type ViewStyle } from "nsh";
import { Input, Select as BaseSelect, type SelectItem } from "nsh/base";
import { border, controlSize, dim, fill, focusRingStyle, font, monoFont, palette as c, row } from "../design/theme";
import { feedback } from "./motion";
import { Icon } from "./icons";

export function TextField(p: {
  value: Signal<string>;
  hint?: string;
  id?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  mono?: boolean;
  focus?: boolean;
  submit?: () => void;
  style?: ViewStyle;
}) {
  return (
    <View
      style={{
        ...row,
        ...border(dim.radiusMd),
        height: controlSize.lg.height,
        borderColor: c().controlBorder,
        paddingHorizontal: 10,
        backgroundColor: p.disabled ? c().surface : c().canvas,
        opacity: p.disabled ? 0.6 : 1,
        ...feedback("field", "border-color, background-color"),
        ...p.style,
      }}
      focusWithinStyle={
        p.disabled
          ? undefined
          : {
              borderColor: c().focusRing,
              outlineWidth: 1,
              outlineColor: c().focusRing,
              outlineOffset: 0,
            }
      }
    >
      <Input
        testID={p.id}
        accessibilityLabel={p.accessibilityLabel ?? p.hint}
        value={p.value()}
        disabled={p.disabled}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onChange={(e) => p.value.set(e.value)}
        style={{
          ...fill,
          ...(p.mono ? monoFont(12.5, c().ink) : font(12.5, c().ink)),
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

export function Select(p: {
  id?: string;
  items: SelectItem[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  density?: "sm" | "md" | "lg";
  width?: number;
  style?: ViewStyle;
}) {
  const density = () => controlSize[p.density ?? "md"];
  const selectedItem = computed(() => p.items.find((item) => item.value === p.value));
  const label = () => selectedItem()?.title ?? p.placeholder ?? "请选择";
  const enterFrom = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: `inset(0 0 10% 0 round ${dim.radiusOverlay}px)`,
        };
  const exitTo = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: `inset(0 0 8% 0 round ${dim.radiusOverlay}px)`,
          ...feedback("popupExit", "opacity, clip-path"),
        };
  return (
    <BaseSelect
      testID={p.id}
      items={p.items}
      value={p.value}
      disabled={p.disabled}
      placeholder={p.placeholder}
      accessibilityLabel={p.accessibilityLabel ?? p.placeholder}
      onChange={(e) => {
        if (e.value !== null) p.onChange(e.value);
      }}
      placement="bottom"
      align="start"
      offset={6}
      margin={dim.overlayMargin}
      cover={false}
      popupStartingStyle={enterFrom()}
      popupEndingStyle={exitTo()}
      popupStyle={{
        ...border(dim.radiusOverlay),
        borderColor: c().lineStrong,
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 4,
        minWidth: p.width ?? 140,
        maxWidth: Math.max(220, windowSize().width - dim.overlayMargin * 2),
        overflow: "hidden",
        opacity: 1,
        clipPath: `inset(0 0 0 0 round ${dim.radiusOverlay}px)`,
        ...feedback("popup", "opacity, clip-path"),
      }}
      listStyle={{
        maxHeight: Math.min(280, Math.max(120, windowSize().height - dim.overlayMargin * 2 - 120)),
      }}
      itemClass="group rounded-[6px] focus:bg-muted selected:bg-muted/70 disabled:opacity-45"
      itemStyle={{
        ...row,
        height: 30,
        paddingHorizontal: 10,
        ...font(12.5, c().ink),
        lineHeight: 16,
      }}
      groupStyle={{
        paddingHorizontal: 10,
        paddingTop: 6,
        paddingBottom: 3,
      }}
      trigger={
        <View
          style={{
            ...row,
            ...border(density().radius),
            height: density().height,
            paddingHorizontal: density().paddingHorizontal,
            gap: 6,
            borderColor: c().controlBorder,
            backgroundColor: p.disabled ? c().surface : c().canvas,
            opacity: p.disabled ? 0.55 : 1,
            cursor: p.disabled ? "not-allowed" : "pointer",
            ...(p.width !== undefined ? { width: p.width } : {}),
            ...feedback("field", "border-color, background-color"),
            ...p.style,
          }}
          hoverStyle={p.disabled ? undefined : { borderColor: c().ink2, backgroundColor: c().hover }}
          focusVisibleStyle={focusRingStyle()}
        >
          <Text
            style={{
              ...fill,
              ...font(12.5, selectedItem() ? c().ink : c().ink3),
              lineHeight: 16,
              fontWeight: 500,
              numberOfLines: 1,
            }}
          >
            {label()}
          </Text>
          <Icon name="down" size={12} color={c().ink3} />
        </View>
      }
    />
  );
}
