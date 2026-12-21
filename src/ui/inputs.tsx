import {
  Text,
  View,
  reduceMotion,
  signal,
  windowSize,
  type JSX,
  type Signal,
  type ViewStyle,
} from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import {
  border,
  controlSize,
  dim,
  fill,
  font,
  monoFont,
  palette as c,
  row,
  tabular,
} from "../design/theme";
import { feedback, springMotion } from "./motion";
import { Icon, type IconName } from "./icons";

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
  density?: keyof typeof controlSize;
  children?: JSX.Element;
}) {
  const ink = () => p.color ?? (p.main ? c().ctaInk : p.selected ? c().ink : c().ink2);
  const density = () => (p.density ? controlSize[p.density] : undefined);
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
        height: density()?.height ?? dim.control,
        minHeight: 0,
        paddingHorizontal: density()?.paddingHorizontal ?? (p.label ? 10 : 7),
        paddingVertical: 0,
        borderRadius: density()?.radius ?? dim.radius,
        borderCurve: "continuous",
        borderWidth: p.framed || p.main ? 1 : 0,
        borderColor: p.main ? c().ctaBorder : p.framed ? c().controlBorder : "transparent",
        backgroundColor: p.main ? c().ctaBg : p.selected ? c().selected : "transparent",
        boxShadow: p.main ? c().ctaShadow : undefined,
        cursor: p.disabled ? "not-allowed" : "pointer",
        opacity: p.disabled ? 0.52 : 1,
        ...feedback("button"),
        ...p.style,
      }}
      hoverStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.main ? c().ctaHover : p.selected ? c().selected : c().hover,
              borderColor: p.main ? c().ctaBorder : p.framed ? c().ink2 : "transparent",
            }
      }
      activeStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.main ? c().ctaActive : c().softActHover,
              boxShadow: p.main ? c().ctaActiveShadow : p.framed ? c().controlActiveShadow : undefined,
              opacity: 0.94,
              transform: reduceMotion() ? undefined : p.label ? "scale(0.975)" : "scale(0.94)",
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
            ...tabular,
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
        paddingHorizontal: 5,
        paddingVertical: 1.5,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        backgroundColor: "transparent",
        borderWidth: 1,
        borderColor: c().lineSoft,
      }}
    >
      <Text
        style={{
          ...monoFont(10.5, c().ink3),
          lineHeight: 12,
          fontWeight: 400,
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
        ...border(dim.radiusMd),
        height: controlSize.lg.height,
        borderColor: c().controlBorder,
        paddingHorizontal: 10,
        gap: 8,
        backgroundColor: c().canvas,
        ...feedback("field", "border-color, background-color"),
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
      {p.value() ? (
        <Btn
          icon="close"
          tip="清空搜索"
          color={c().ink3}
          style={{
            width: controlSize.xs.height,
            height: controlSize.xs.height,
            paddingHorizontal: 0,
            borderRadius: dim.radiusXs,
            flexShrink: 0,
          }}
          onPress={() => p.value.set("")}
        />
      ) : null}
    </View>
  );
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
        width: 14,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 3.5,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: checked() ? c().cbBg : c().cbBorder,
        backgroundColor: checked() ? c().cbBg : "transparent",
        opacity: p.disabled ? 0.42 : 1,
        cursor: p.disabled ? "not-allowed" : "pointer",
        ...feedback("field", "background-color, border-color, transform"),
      }}
      hoverStyle={p.disabled ? undefined : { borderColor: checked() ? c().cbBg : c().ink3 }}
      activeStyle={p.disabled || reduceMotion() ? undefined : { transform: "scale(0.88)" }}
      indicator={
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            opacity: checked() ? 1 : 0,
            transform: checked() ? "scale(1)" : "scale(0.45)",
            ...springMotion("check"),
          }}
        >
          {p.partial ? (
            <View
              style={{ width: 6.5, height: 1.5, borderRadius: 1, backgroundColor: c().cbInk, pointerEvents: "none" }}
            />
          ) : (
            <Icon name="check" size={9} color={c().cbInk} />
          )}
        </View>
      }
    />
  );
}
