import {
  cleanup,
  effect,
  computed,
  signal,
  Text,
  View,
  type AccessibilityRole,
  type AccessibilityState,
  type JSX,
  type KeyEvent,
  type Signal,
  type ViewRef,
  type ViewStyle,
} from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import {
  border,
  buttonTokens,
  controlSize,
  dim,
  fill,
  focusRingStyle,
  palette as c,
  row,
  scaledControlHeight,
  scaledDim,
  tabular,
  textToken,
} from "../design/theme";
import { interactionTransition, springTransition } from "./motion";
import { Icon, type IconName } from "./icons";
import { createDelayedTip, tipBubble } from "./tooltip";

export function createCopyFeedback(durationMs = 1500) {
  const copied = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  return {
    copied,
    mark() {
      copied.set(true);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        copied.set(false);
      }, durationMs);
    },
  };
}

/** Focus wiring passed to controls so a banner slot can keep keyboard focus across rebuilds. */
export type ControlFocusProps = {
  controlRef?: (node: ViewRef | null) => void;
  onFocusIn?: () => void;
  onFocusOut?: () => void;
};

export type ControlFocusBinder = (key: string) => ControlFocusProps;

export function Btn(p: {
  id?: string;
  label?: string;
  labelLineHeight?: number;
  tip?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  role?: AccessibilityRole;
  expanded?: boolean;
  hasPopup?: boolean;
  pressed?: boolean;
  accessibilityState?: AccessibilityState;
  icon?: IconName;
  dot?: string;
  weight?: 400 | 500 | 600;
  busy?: boolean;
  selected?: boolean;
  main?: boolean;
  softMain?: boolean;
  tintedMain?: boolean;
  subtle?: boolean;
  danger?: boolean;
  hoverDanger?: boolean;
  framed?: boolean;
  disabled?: boolean;
  focusable?: boolean;
  accessibilityElementsHidden?: boolean;
  onPress?: () => void;
  onMouseEnter?: () => void;
  controlRef?: (node: ViewRef | null) => void;
  onFocusIn?: () => void;
  onFocusOut?: () => void;
  style?: ViewStyle;
  hoverStyle?: ViewStyle;
  activeStyle?: ViewStyle;
  color?: string;
  size?: number;
  density?: keyof typeof controlSize;
  children?: JSX.Element;
}) {
  const hasDot = computed(() => !!p.dot);
  const hasIcon = computed(() => !!p.icon);
  const hasLabel = computed(() => !!p.label);
  const hovered = signal(false);
  const focused = signal(false);
  const dangerHoverActive = () => !!p.hoverDanger && !p.disabled && (hovered() || focused());
  const muted = () => !!p.disabled && !p.busy;
  const selected = () => !!(p.selected || p.expanded);
  const framed = () => !!(p.framed || p.main || p.softMain || p.tintedMain || p.subtle || p.danger || selected());
  const ink = () =>
    muted()
      ? c().inkDisabled
      : dangerHoverActive()
        ? c().dangerInk
        : (p.color ??
          (p.danger
            ? c().dangerInk
            : p.tintedMain
              ? c().reviewCtaInk
              : p.softMain
                ? c().ctaSoftInk
                : p.main
                  ? c().ctaInk
                  : selected()
                    ? c().controlSelectedInk
                    : c().ink2));
  const density = () => (p.density ? controlSize[p.density] : undefined);
  // 显式无障碍名称优先于可见 label，仅纯图标按钮回退到 tip，避免提示语覆盖可见文字。
  const resolvedLabel = () => p.accessibilityLabel ?? p.label ?? p.tip;
  const resolvedHint = () => {
    if (p.accessibilityHint !== undefined) return p.accessibilityHint;
    const name = resolvedLabel();
    return p.tip && p.tip !== name ? p.tip : undefined;
  };
  const resolvedState = (): AccessibilityState | undefined => {
    if (p.pressed === undefined && !p.accessibilityState) return undefined;
    return {
      ...(p.accessibilityState ?? {}),
      ...(p.pressed !== undefined ? { pressed: p.pressed } : {}),
    };
  };
  const tip = createDelayedTip();
  return (
    <Button
      testID={p.id ?? p.tip}
      accessibilityLabel={resolvedLabel()}
      accessibilityHint={resolvedHint()}
      role={p.role}
      selected={p.selected}
      busy={p.busy}
      expanded={p.expanded}
      hasPopup={p.hasPopup}
      accessibilityState={resolvedState()}
      tooltip={tipBubble(p.tip, "top", tip.open())}
      onMouseEnter={() => {
        if (p.hoverDanger) hovered.set(true);
        if (p.tip) tip.enter();
        p.onMouseEnter?.();
      }}
      onMouseLeave={() => {
        if (p.hoverDanger && hovered()) hovered.set(false);
        tip.leave();
      }}
      onPress={() => {
        tip.leave();
        p.onPress?.();
      }}
      disabled={p.disabled}
      focusable={p.focusable}
      accessibilityElementsHidden={p.accessibilityElementsHidden}
      ref={p.controlRef}
      onFocusIn={() => {
        if (p.hoverDanger) focused.set(true);
        p.onFocusIn?.();
      }}
      onFocusOut={() => {
        if (p.hoverDanger && focused()) focused.set(false);
        p.onFocusOut?.();
      }}
      style={{
        ...row,
        justifyContent: "center",
        gap: buttonTokens.gap,
        height: p.density ? scaledControlHeight(p.density) : scaledDim.control(),
        minWidth: buttonTokens.minWidth,
        minHeight: buttonTokens.minWidth,
        paddingHorizontal: density()?.paddingHorizontal ?? (p.label ? 10 : 7),
        paddingVertical: 0,
        borderRadius: density()?.radius ?? dim.radius,
        borderCurve: "continuous",
        borderWidth: framed() ? buttonTokens.borderWidth : 0,
        borderColor: muted() && framed()
          ? c().disabledBorder
          : p.danger
            ? c().dangerBorder
            : p.tintedMain
              ? c().reviewCtaBorder
              : p.softMain
                ? c().ctaSoftBorder
                : p.main
                  ? c().ctaBorder
                  : selected()
                    ? c().controlSelectedBorder
                    : p.subtle
                      ? c().secondaryBtnBorder
                      : p.framed
                        ? c().buttonBorder
                        : "transparent",
        backgroundColor: p.danger
          ? c().dangerBg
          : p.tintedMain
            ? c().reviewCtaBg
            : p.softMain
              ? c().ctaSoftBg
              : p.main
                ? c().ctaBg
                : selected()
                  ? c().controlSelectedBg
                  : p.subtle
                    ? muted()
                      ? c().disabledBg
                      : c().secondaryBtnBg
                    : muted() && framed()
                      ? c().disabledBg
                      : "transparent",
        cursor: p.disabled ? "not-allowed" : "default",
        ...interactionTransition("release", "background-color, border-color, opacity"),
        ...p.style,
      }}
      hoverStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.danger || p.hoverDanger
                ? c().dangerBg
                : p.tintedMain
                  ? c().reviewCtaHover
                  : p.softMain
                    ? c().ctaSoftHover
                    : p.main
                      ? c().ctaHover
                      : selected()
                        ? c().selectedHover
                        : p.subtle
                          ? c().secondaryBtnHover
                          : c().hover,
              borderColor: p.danger
                ? c().delBar
                : p.hoverDanger
                  ? p.subtle || p.framed
                    ? c().dangerBorder
                    : "transparent"
                  : p.tintedMain
                    ? c().accentBorder
                    : p.softMain
                      ? c().ctaSoftBorder
                      : p.main
                        ? c().ctaBorder
                        : selected()
                          ? c().controlSelectedBorder
                          : p.subtle
                            ? c().lineStrong
                            : p.framed
                              ? c().controlBorder
                              : "transparent",
              ...interactionTransition("hover", "background-color, border-color, opacity"),
              ...p.hoverStyle,
            }
      }
      activeStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.danger || p.hoverDanger
                ? c().delHi
                : p.tintedMain
                  ? c().reviewCtaActive
                  : p.softMain
                    ? c().ctaSoftActive
                    : p.main
                      ? c().ctaActive
                      : selected()
                        ? c().selectedHover
                        : c().pressed,
              boxShadow: (p.main || p.softMain) && !p.danger
                ? c().ctaActiveShadow
                : framed()
                  ? c().controlActiveShadow
                  : undefined,
              ...interactionTransition("press", "background-color, border-color, opacity"),
              ...p.activeStyle,
            }
      }
      focusVisibleStyle={focusRingStyle()}
    >
      <If when={hasDot()}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: p.dot,
          }}
        />
      </If>
      <If when={hasIcon()}>
        <Icon name={p.icon!} size={buttonTokens.iconSize} color={ink()} busy={p.busy} />
      </If>
      <If when={hasLabel()}>
        <Text
          style={{
            numberOfLines: 1,
            ...textToken(
              (p.size !== undefined ? p.size <= 12 : p.density === "xs" || p.density === "dense")
                ? "captionStrong"
                : "button",
              ink(),
            ),
            ...(p.labelLineHeight !== undefined ? { lineHeight: p.labelLineHeight } : {}),
            ...(p.weight !== undefined ? { fontWeight: p.weight } : {}),
            flexShrink: 1,
            ...tabular,
          }}
        >
          {p.label}
        </Text>
      </If>
      {p.children}
    </Button>
  );
}

export function Kbd(p: { label: string; variant?: "inline" | "keycap" }) {
  const keycap = p.variant === "keycap";
  return (
    <View
      style={{
        paddingHorizontal: keycap ? 6 : 5,
        paddingVertical: keycap ? 2 : 1.5,
        borderRadius: keycap ? dim.radiusXs : dim.radiusSm,
        borderCurve: "continuous",
        backgroundColor: keycap ? c().pillBg : "transparent",
        borderWidth: 1,
        borderColor: keycap ? c().line : c().lineSoft,
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          ...textToken("shortcut", c().ink3),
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
  accessibilityLabel?: string;
  accessibilityDescribedBy?: ViewRef | null;
  invalid?: boolean;
  density?: "sm" | "md" | "lg";
  bare?: boolean;
  submit?: () => void;
  onKeyDown?: (e: KeyEvent) => void;
  focus?: boolean;
}) {
  const size = () => controlSize[p.density ?? "lg"];
  return (
    <View
      style={{
        ...row,
        ...(p.bare
          ? { paddingHorizontal: 4, gap: 6, backgroundColor: "transparent" }
          : {
              ...border(size().radius),
              borderColor: p.invalid ? c().delInk : c().line,
              paddingHorizontal: 10,
              gap: 7,
              backgroundColor: c().subToolbarBg,
              ...interactionTransition("field", "border-color, background-color"),
            }),
        height: scaledControlHeight(p.density ?? "lg"),
      }}
      focusWithinStyle={
        p.bare
          ? undefined
          : {
              backgroundColor: c().canvas,
              borderColor: p.invalid ? c().delInk : c().focusRing,
              outlineWidth: 1,
              outlineColor: p.invalid ? c().delInk : c().focusRing,
              outlineOffset: 0,
            }
      }
    >
      <Icon name="search" size={13} color={c().ink3} />
      <Input
        testID={p.id}
        accessibilityLabel={p.accessibilityLabel ?? p.hint}
        accessibilityDescribedBy={p.accessibilityDescribedBy}
        accessibilityState={p.invalid ? { invalid: true } : undefined}
        value={p.value()}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onKeyDown={p.onKeyDown}
        onChange={(e) => p.value.set(e.value)}
        style={{
          ...fill,
          ...textToken("input", c().ink),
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
      {!p.bare && p.value() ? (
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
  caption?: string;
}) {
  const checked = () => p.on || p.partial;
  const isPartial = computed(() => !!p.partial);
  const hasCaption = computed(() => !!p.caption);
  const tip = createDelayedTip();
  return (
    <Checkbox
      testID={p.label}
      accessibilityLabel={p.label}
      tooltip={tipBubble(p.tip, "top", tip.open())}
      onMouseEnter={() => {
        if (p.tip) tip.enter();
      }}
      onMouseLeave={() => tip.leave()}
      checked={p.on}
      indeterminate={p.partial}
      disabled={p.disabled}
      onChange={
        p.disabled
          ? undefined
          : () => {
              tip.leave();
              p.toggle();
            }
      }
      style={{
        ...(hasCaption()
          ? {
              ...row,
              minHeight: dim.minTarget,
              paddingHorizontal: 4,
              paddingVertical: 2,
              gap: 6,
            }
          : {
              width: dim.minTarget,
              height: dim.minTarget,
              minWidth: dim.minTarget,
              minHeight: dim.minTarget,
              alignItems: "center",
              justifyContent: "center",
            }),
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        opacity: p.disabled ? 0.42 : 1,
        cursor: p.disabled ? "not-allowed" : "default",
        flexShrink: hasCaption() ? 1 : 0,
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={p.disabled ? undefined : { backgroundColor: c().hover }}
      activeStyle={p.disabled ? undefined : { backgroundColor: c().pressed, ...interactionTransition("press", "background-color") }}
      focusVisibleStyle={focusRingStyle()}
      indicatorStyle={{
        width: 14,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 3.5,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: checked() ? (p.disabled ? c().disabledBorder : c().cbBg) : p.disabled ? c().disabledBorder : c().cbBorder,
        backgroundColor: checked() ? c().cbBg : "transparent",
        flexShrink: 0,
        ...interactionTransition("selection", "background-color, border-color"),
      }}
      indicator={
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            opacity: checked() ? 1 : 0,
            transform: checked() ? "scale(1)" : "scale(0.45)",
            ...springTransition("snappy", "transform, opacity"),
          }}
        >
          <If when={isPartial()} else={<Icon name="check" size={9} color={c().cbInk} />}>
            <View
              style={{ width: 6.5, height: 1.5, borderRadius: 1, backgroundColor: c().cbInk, pointerEvents: "none" }}
            />
          </If>
        </View>
      }
    >
      <If when={hasCaption()}>
        <Text
          style={{
            ...textToken("caption", c().ink2),
            flexShrink: 1,
          }}
        >
          {p.caption}
        </Text>
      </If>
    </Checkbox>
  );
}

export function FocusableRow(p: {
  id?: string;
  controlRef?: (node: ViewRef | null) => void;
  navigation?: import("./virtualWindow").RowNavigation;
  role?: AccessibilityRole;
  focusable?: boolean;
  disabled?: boolean;
  selected?: boolean;
  expanded?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  tooltip?: string;
  onPress?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (e: KeyEvent) => void;
  style?: ViewStyle;
  hoverStyle?: ViewStyle;
  activeStyle?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const state = (): AccessibilityState | undefined => {
    const merged: AccessibilityState = { ...(p.accessibilityState ?? {}) };
    if (p.disabled !== undefined) merged.disabled = p.disabled;
    if (p.selected !== undefined) merged.selected = p.selected;
    if (p.expanded !== undefined) merged.expanded = p.expanded;
    return Object.keys(merged).length ? merged : undefined;
  };
  const tip = createDelayedTip();
  const pressActiveStyle = () =>
    p.disabled
      ? undefined
      : (p.activeStyle ??
        (p.onPress
          ? {
              backgroundColor: c().pressed,
              ...interactionTransition("press", "background-color"),
            }
          : undefined));
  return (
    <View
      testID={p.id}
      ref={(node) => {
        p.navigation?.controlRef(node ?? null);
        p.controlRef?.(node ?? null);
      }}
      role={p.role ?? "button"}
      focusable={p.focusable ?? !p.disabled}
      accessibilityLabel={p.accessibilityLabel}
      accessibilityHint={p.accessibilityHint}
      accessibilityState={state()}
      tooltip={tipBubble(p.tooltip, "top", tip.open())}
      onMouseEnter={() => {
        if (p.tooltip) tip.enter();
      }}
      onMouseLeave={() => tip.leave()}
      onPress={p.onPress ? () => {
        tip.leave();
        p.navigation?.focus();
        p.onPress?.();
      } : undefined}
      onFocus={() => { p.navigation?.onFocus(); p.onFocus?.(); }}
      onBlur={() => { tip.leave(); p.navigation?.onBlur(); p.onBlur?.(); }}
      onKeyDown={p.onKeyDown}
      style={{
        cursor: p.disabled ? "not-allowed" : "default",
        ...p.style,
      }}
      hoverStyle={p.disabled ? undefined : p.hoverStyle}
      activeStyle={pressActiveStyle()}
      focusVisibleStyle={focusRingStyle()}
    >
      {p.children}
    </View>
  );
}

// 确认区挂载时优先聚焦安全操作；收起后仅归还给仍然存在的触发按钮。
export function createConfirmFocus(open?: () => boolean) {
  let trigger: ViewRef | null = null;
  let cancel: ViewRef | null = null;
  if (open) {
    effect(() => {
      const visible = open();
      if (visible) queueMicrotask(() => { if (open()) cancel?.focus(); });
    });
  }
  return {
    trigger(node: ViewRef | null) { trigger = node; },
    cancel(node: ViewRef | null) {
      cancel = node;
      if (node && !open) queueMicrotask(() => {
        if (cancel === node) node.focus();
      });
    },
    restore() { queueMicrotask(() => trigger?.focus()); },
  };
}
