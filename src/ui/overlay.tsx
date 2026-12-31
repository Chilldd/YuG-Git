import { cleanup, computed, platform, Text, View, windowSize, type JSX, type Signal, type ViewStyle } from "nsh";
import { Dialog, Menu, MenuItem, MenuSeparator, Popover, TitleBar } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { border, dim, focusRingStyle, palette as c, row, scaledControlHeight, scaledDim, textToken } from "../design/theme";
import {
  DialogSurface,
  dialogAnimation,
  interactionTransition,
  popupTransition,
} from "./motion";
import { SectionHeading } from "./feedback";
import { Icon } from "./icons";
import { createDelayedTip, tipBubble } from "./tooltip";

export type RowActionItem =
  | { type: "separator" }
  | {
      id?: string;
      label: string;
      checked?: boolean;
      destructive?: boolean;
      disabled?: boolean;
      tip?: string;
      onSelect: () => void;
    };

function ActionMenuItem(p: { item: Exclude<RowActionItem, { type: "separator" }> }) {
  const item = p.item;
  const tip = createDelayedTip();
  return (
    <MenuItem
      testID={item.id}
      destructive={item.destructive}
      disabled={item.disabled}
      tooltip={tipBubble(item.tip, "top", tip.open())}
      onMouseEnter={() => {
        if (item.tip) tip.enter();
      }}
      onMouseLeave={() => tip.leave()}
      onSelect={() => {
        tip.leave();
        item.onSelect();
      }}
      style={{
        ...row,
        minHeight: dim.control,
        paddingHorizontal: 12,
        paddingVertical: 4,
        gap: 6,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        opacity: item.disabled ? 0.45 : 1,
        cursor: item.disabled ? "not-allowed" : "default",
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={item.disabled ? undefined : { backgroundColor: c().hover }}
      focusStyle={item.disabled ? undefined : { backgroundColor: c().selected }}
    >
      {item.checked !== undefined ? (
        <View style={{ width: 12, alignItems: "center", justifyContent: "center" }}>
          {item.checked ? <Icon name="check" size={10} color={c().accent} /> : null}
        </View>
      ) : null}
      <Text
        style={textToken(item.destructive ? "button" : "body", item.destructive ? c().delInk : c().ink)}
      >
        {item.label}
      </Text>
    </MenuItem>
  );
}

export function RowActionMenu(p: {
  id?: string;
  popup?: Signal<string>;
  accessibilityLabel: string;
  items: (RowActionItem | null | undefined)[];
  reveal?: boolean;
  onFocusChange?: (focused: boolean) => void;
}) {
  const activeItems = computed(() => p.items.filter((item): item is RowActionItem => !!item));
  const hasItems = computed(() => activeItems().length > 0);
  const transition = popupTransition();
  const tip = createDelayedTip();
  // 与 Flyout 共用窗口的弹层状态。虚拟行可能复用或卸载，只清理自己打开的菜单。
  let owner = "";
  function closeMenu() {
    if (owner && p.popup?.() === owner) p.popup.set("");
    owner = "";
  }
  cleanup(closeMenu);
  return (
    <If when={hasItems()}>
        <Menu
          onOpenChange={(e) => {
            if (e.open && p.id && p.popup) {
              owner = p.id;
              p.popup.set(owner);
            } else closeMenu();
          }}
          placement="bottom"
          align="end"
          offset={4}
          margin={dim.overlayMargin}
          popupStartingStyle={transition.startingStyle()}
          popupEndingStyle={transition.endingStyle()}
          popupStyle={{
            ...border(dim.radiusOverlay),
            borderColor: c().lineStrong,
            backgroundColor: c().overlayBg,
            boxShadow: c().overlayShadow,
            padding: 4,
            minWidth: 168,
            gap: 2,
            ...transition.baseStyle(),
          }}
          trigger={
            <View
              testID={p.id}
              role="button"
              focusable
              accessibilityLabel={p.accessibilityLabel}
              tooltip={tipBubble("更多操作", "top", tip.open())}
              onMouseEnter={() => tip.enter()}
              onMouseLeave={() => tip.leave()}
              style={{
                width: scaledControlHeight("md"),
                height: scaledControlHeight("md"),
                minWidth: dim.minTarget,
                minHeight: dim.minTarget,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: dim.radius,
                borderCurve: "continuous",
                flexShrink: 0,
                opacity: p.reveal === false ? 0 : 1,
                ...interactionTransition("release", "background-color, transform, opacity"),
              }}
              hoverStyle={{
                opacity: 1,
                backgroundColor: c().hover,
                ...interactionTransition("hover", "background-color, opacity"),
              }}
              activeStyle={{ opacity: 1, backgroundColor: c().pressed, ...interactionTransition("press", "background-color, opacity") }}
              focusVisibleStyle={{ opacity: 1, ...focusRingStyle() }}
              onFocus={() => p.onFocusChange?.(true)}
              onBlur={() => p.onFocusChange?.(false)}
            >
              <Icon name="more" size={14} color={c().ink3} />
            </View>
          }
        >
          <>
            {activeItems().map((item) =>
              "type" in item ? (
                <MenuSeparator style={{ height: 1, marginVertical: 3, backgroundColor: c().line }} />
              ) : (
                <ActionMenuItem item={item} />
              ),
            )}
          </>
        </Menu>
    </If>
  );
}

export function ModalDialog(p: {
  testID?: string;
  role?: "dialog" | "alertdialog";
  title: string;
  description?: string;
  open: boolean;
  onOpenChange?: (e: { open: boolean }) => void;
  surfaceStyle?: ViewStyle;
  hideHeading?: boolean;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  return (
    <Dialog
      testID={p.testID}
      role={p.role ?? "dialog"}
      accessibilityLabel={p.title}
      accessibilityDescription={p.description}
      backdropStyle={{ backgroundColor: c().scrim }}
      open={p.open}
      onOpenChange={p.onOpenChange}
      animation={dialogAnimation()}
      style={{ margin: "auto", backgroundColor: "transparent" }}
    >
      <DialogSurface open={p.open} style={p.surfaceStyle}>
        {p.hideHeading ? null : (
          <SectionHeading level={2} style={textToken("pageTitle", c().ink)}>
            {p.title}
          </SectionHeading>
        )}
        {p.children}
      </DialogSurface>
    </Dialog>
  );
}

const WINDOWS_CAPTION_FALLBACK = 138;

/**
 * 仅在无头测试环境（`<TitleBar>` 尚未获知系统窗口控制按钮宽度时）提供 Windows 右上角安全避让。
 * 真实桌面窗口中 `nsh/base` 的 `<TitleBar>` 已自动为重叠窗口控制按钮的一侧预留 `titleBar().right`，
 * 此处不再重复叠加，避免右上角工具按钮异常偏左。
 */
export function titleBarRightInset(): number {
  const right = Math.max(0, titleBar().right);
  if (right > 0) return 0;
  return platform.os === "windows" ? WINDOWS_CAPTION_FALLBACK : 0;
}

/** 顶部横幅等覆盖在系统标题栏区域的内容需要让出的窗口控制按钮宽度。 */
export function titleBarOverlayInset(): number {
  const right = Math.max(0, titleBar().right);
  return right > 0 ? right : titleBarRightInset();
}

export function TitleBarSurface(p: {
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  const barHeight = () => Math.max(scaledDim.bar(), Math.max(0, titleBar().height));
  return (
    <TitleBar
      style={{
        ...row,
        height: barHeight(),
        backgroundColor: c().toolbarBg,
        ...p.style,
      }}
    >
      {p.children}
    </TitleBar>
  );
}

/** 各主视图统一顶部页头：兼具无框窗口拖拽能力，并在真实窗口与测试环境中保持水平垂直居中。 */
export function PageHeader(p: {
  testID?: string;
  bordered?: boolean;
  paddingHorizontal?: number;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null | undefined | false)[];
}) {
  const padX = () => p.paddingHorizontal ?? dim.pageGutter;
  const extraRight = () => titleBarRightInset();
  return (
    <TitleBarSurface
      style={{
        paddingLeft: padX(),
        paddingRight: padX() + extraRight(),
        gap: 10,
        backgroundColor: c().contentBg,
        borderBottomWidth: p.bordered === false ? 0 : 1,
        borderColor: c().lineSoft,
        flexShrink: 0,
        ...p.style,
      }}
    >
      <View
        testID={p.testID}
        style={{
          ...row,
          flex: 1,
          minWidth: 0,
          gap: 10,
        }}
      >
        {p.children}
      </View>
    </TitleBarSurface>
  );
}

export function Flyout(p: {
  label: string;
  id: string;
  open: Signal<string>;
  width: number;
  trigger: JSX.Element;
  children: JSX.Element;
  above?: boolean;
  end?: boolean;
}) {
  const viewportWidth = () => Math.max(0, windowSize().width - dim.overlayMargin * 2);
  const viewportHeight = () => Math.max(0, windowSize().height - dim.overlayMargin * 2);
  const transition = () => popupTransition(p.above ? "top" : "bottom");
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
      offset={4}
      margin={dim.overlayMargin}
      popupStartingStyle={transition().startingStyle()}
      popupEndingStyle={transition().endingStyle()}
      popupStyle={{
        ...border(dim.radiusOverlay),
        borderColor: c().lineStrong,
        width: Math.min(p.width, viewportWidth()),
        maxWidth: viewportWidth(),
        maxHeight: viewportHeight(),
        overflow: "hidden",
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 10,
        gap: 8,
        ...transition().baseStyle(),
      }}
    >
      <View role="group" accessibilityLabel={p.label} style={{ gap: 8, flexShrink: 1 }}>
        {p.children}
      </View>
    </Popover>
  );
}
