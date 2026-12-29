import { Text, View, computed, signal, windowSize, type JSX, type Signal, type ViewRef, type ViewStyle } from "nsh";
import { Input, Select as BaseSelect, type SelectItem } from "nsh/base";
import { border, controlSize, dim, fill, focusRingStyle, font, monoFont, palette as c, row, scalePx, scaledControlHeight } from "../design/theme";
import { interactionTransition, popupTransition } from "./motion";
import { Icon } from "./icons";

export function FormField(p: {
  label?: string;
  accessibilityLabel?: string;
  error?: string;
  hint?: string;
  errorTestID?: string;
  style?: ViewStyle;
  children: (field: {
    accessibilityLabel: string;
    accessibilityDescribedBy: ViewRef | null;
    invalid: boolean;
  }) => JSX.Element;
}) {
  const descriptionRef = signal<ViewRef | null>(null);
  const label = () => p.accessibilityLabel ?? p.label ?? "";
  const invalid = () => !!p.error;
  // Call children once with reactive getters so hint/error changes never remount inputs while typing.
  const fieldContent = p.children({
    get accessibilityLabel() {
      return label();
    },
    get accessibilityDescribedBy() {
      return p.error || p.hint ? descriptionRef() : null;
    },
    get invalid() {
      return invalid();
    },
  });
  return (
    <View style={{ gap: 6, ...p.style }}>
      {p.label ? <Text style={{ ...font(12, c().ink2), fontWeight: 500 }}>{p.label}</Text> : null}
      {fieldContent}
      {p.error ? (
        <Text
          testID={p.errorTestID}
          ref={(el) => {
            if (descriptionRef() !== (el ?? null)) descriptionRef.set(el ?? null);
          }}
          role="alert"
          accessibilityLiveRegion="assertive"
          style={{ ...font(11.5, c().delInk), lineHeight: 16, paddingHorizontal: 2 }}
        >
          {p.error}
        </Text>
      ) : p.hint ? (
        <Text
          ref={(el) => {
            if (descriptionRef() !== (el ?? null)) descriptionRef.set(el ?? null);
          }}
          style={{ ...font(11.5, c().ink3), lineHeight: 16, paddingHorizontal: 2 }}
        >
          {p.hint}
        </Text>
      ) : null}
    </View>
  );
}

export function TextField(p: {
  value: Signal<string>;
  onChange?: (value: string) => void;
  hint?: string;
  id?: string;
  accessibilityLabel?: string;
  accessibilityDescribedBy?: ViewRef | null;
  invalid?: boolean;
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
        height: scaledControlHeight("lg"),
        borderColor: p.disabled ? c().disabledBorder : p.invalid ? c().delInk : c().controlBorder,
        paddingHorizontal: 10,
        backgroundColor: p.disabled ? c().disabledBg : c().canvas,
        opacity: p.disabled ? 0.74 : 1,
        ...interactionTransition("field", "border-color, background-color"),
        ...p.style,
      }}
      focusWithinStyle={
        p.disabled
          ? undefined
          : {
              borderColor: p.invalid ? c().delInk : c().focusRing,
              outlineWidth: 1,
              outlineColor: p.invalid ? c().delInk : c().focusRing,
              outlineOffset: 0,
            }
      }
    >
      <Input
        testID={p.id}
        accessibilityLabel={p.accessibilityLabel ?? p.hint}
        accessibilityDescribedBy={p.accessibilityDescribedBy}
        accessibilityState={p.invalid ? { invalid: true } : undefined}
        value={p.value()}
        disabled={p.disabled}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onChange={(e) => {
          p.value.set(e.value);
          p.onChange?.(e.value);
        }}
        style={{
          ...fill,
          ...(p.mono ? monoFont(12.5, p.disabled ? c().inkDisabled : c().ink) : font(12.5, p.disabled ? c().inkDisabled : c().ink)),
          lineHeight: scalePx(16),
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

export function TextArea(p: {
  id?: string;
  value: Signal<string>;
  accessibilityLabel?: string;
  accessibilityDescribedBy?: ViewRef | null;
  placeholder?: string;
  readonly?: boolean;
  focus?: boolean;
  onChange: (value: string) => void;
  onCompositionChange?: (composing: boolean) => void;
  style?: ViewStyle;
}) {
  return (
    <Input
      testID={p.id}
      accessibilityLabel={p.accessibilityLabel}
      accessibilityDescribedBy={p.accessibilityDescribedBy}
      value={p.value()}
      readonly={p.readonly}
      autoFocus={p.focus}
      multiline
      placeholder={p.placeholder}
      onChange={(e) => p.onChange(e.value)}
      onCompositionChange={(e) => p.onCompositionChange?.(e.composing)}
      style={{
        ...font(13, c().ink),
        lineHeight: scalePx(20),
        placeholderColor: c().ink3,
        caretColor: c().accent,
        padding: 2,
        backgroundColor: "transparent",
        height: scalePx(60),
        textAlignVertical: "top",
        borderWidth: 0,
        outlineWidth: 0,
        ...p.style,
      }}
      focusVisibleStyle={{ outlineWidth: 0 }}
    />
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
  accessibilityDescribedBy?: ViewRef | null;
  invalid?: boolean;
  density?: "sm" | "md" | "lg";
  width?: number;
  style?: ViewStyle;
}) {
  const density = () => controlSize[p.density ?? "md"];
  const selectedItem = computed(() => p.items.find((item) => item.value === p.value));
  const label = () => selectedItem()?.title ?? p.placeholder ?? "请选择";
  const transition = popupTransition();
  return (
    <BaseSelect
      testID={p.id}
      items={p.items}
      value={p.value}
      disabled={p.disabled}
      placeholder={p.placeholder}
      accessibilityLabel={p.accessibilityLabel ?? p.placeholder}
      accessibilityDescribedBy={p.accessibilityDescribedBy}
      accessibilityState={p.invalid ? { invalid: true } : undefined}
      onChange={(e) => {
        if (e.value !== null) p.onChange(e.value);
      }}
      placement="bottom"
      align="start"
      offset={6}
      margin={dim.overlayMargin}
      cover={false}
      popupStartingStyle={transition.startingStyle()}
      popupEndingStyle={transition.endingStyle()}
      popupStyle={{
        ...border(dim.radiusOverlay),
        borderColor: c().lineStrong,
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 4,
        minWidth: p.width ?? 140,
        maxWidth: Math.max(220, windowSize().width - dim.overlayMargin * 2),
        overflow: "hidden",
        ...transition.baseStyle(),
      }}
      listStyle={{
        maxHeight: Math.min(280, Math.max(120, windowSize().height - dim.overlayMargin * 2 - 120)),
      }}
      itemClass="group rounded-[6px] focus:bg-muted focus:outline-2 focus:outline-ring focus:-outline-offset-2 selected:bg-muted/70 disabled:opacity-45"
      itemStyle={{
        ...row,
        height: scalePx(30),
        paddingHorizontal: 10,
        ...font(12.5, c().ink),
        lineHeight: scalePx(16),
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
            height: scaledControlHeight(p.density ?? "md"),
            paddingHorizontal: density().paddingHorizontal,
            gap: 6,
            borderColor: p.disabled ? c().disabledBorder : p.invalid ? c().delInk : c().controlBorder,
            backgroundColor: p.disabled ? c().disabledBg : c().canvas,
            opacity: p.disabled ? 0.72 : 1,
            cursor: p.disabled ? "not-allowed" : "pointer",
            ...(p.width !== undefined ? { width: p.width } : {}),
            ...interactionTransition("field", "border-color, background-color"),
            ...p.style,
          }}
          hoverStyle={p.disabled ? undefined : { borderColor: c().ink2, backgroundColor: c().hover }}
          focusVisibleStyle={focusRingStyle()}
        >
          <Text
            style={{
              ...fill,
              ...font(12.5, p.disabled ? c().inkDisabled : selectedItem() ? c().ink : c().ink3),
              lineHeight: scalePx(16),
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
