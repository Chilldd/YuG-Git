import { Text, View, reduceMotion, windowSize, type JSX, type Signal, type ViewStyle } from "nsh";
import { Dialog, Menu, MenuItem, MenuSeparator, Popover, TitleBar } from "nsh/base";
import { border, dim, focusRingStyle, font, palette as c, row } from "../design/theme";
import { DialogSurface, dialogAnimation, feedback } from "./motion";
import { SectionHeading } from "./feedback";
import { Icon } from "./icons";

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

export function RowActionMenu(p: {
  id?: string;
  accessibilityLabel: string;
  items: (RowActionItem | null | undefined)[];
}) {
  const activeItems = () => p.items.filter((item): item is RowActionItem => !!item);
  return (
    <>
      {activeItems().length === 0 ? null : (
        <Menu
          placement="bottom"
          align="end"
          offset={4}
          margin={dim.overlayMargin}
          popupStyle={{
            ...border(dim.radiusOverlay),
            borderColor: c().lineStrong,
            backgroundColor: c().overlayBg,
            boxShadow: c().overlayShadow,
            padding: 4,
            minWidth: 140,
            gap: 2,
          }}
          trigger={
            <View
              testID={p.id}
              role="button"
              focusable
              accessibilityLabel={p.accessibilityLabel}
              tooltip="更多操作"
              style={{
                width: dim.minTarget,
                height: dim.minTarget,
                minWidth: dim.minTarget,
                minHeight: dim.minTarget,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: dim.radiusSm,
                borderCurve: "continuous",
                cursor: "pointer",
                flexShrink: 0,
                ...feedback("button", "background-color"),
              }}
              hoverStyle={{ backgroundColor: c().hover }}
              focusVisibleStyle={focusRingStyle()}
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
                <MenuItem
                  testID={item.id}
                  destructive={item.destructive}
                  disabled={item.disabled}
                  tooltip={item.tip}
                  onSelect={item.onSelect}
                  style={{
                    ...row,
                    minHeight: 28,
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    gap: 6,
                    borderRadius: dim.radiusSm,
                    borderCurve: "continuous",
                    opacity: item.disabled ? 0.45 : 1,
                    cursor: item.disabled ? "not-allowed" : "pointer",
                    ...feedback("row", "background-color"),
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
                    style={{
                      ...font(12.5, item.destructive ? c().delInk : c().ink),
                      fontWeight: item.destructive ? 500 : 400,
                    }}
                  >
                    {item.label}
                  </Text>
                </MenuItem>
              ),
            )}
          </>
        </Menu>
      )}
    </>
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
          <SectionHeading level={2} style={{ ...font(16, c().ink), fontWeight: 600 }}>
            {p.title}
          </SectionHeading>
        )}
        {p.children}
      </DialogSurface>
    </Dialog>
  );
}

export function TitleBarSurface(p: {
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  return (
    <TitleBar
      style={{
        ...row,
        height: dim.bar,
        backgroundColor: c().chrome,
        borderBottomWidth: 1,
        borderColor: c().line,
        ...p.style,
      }}
    >
      {p.children}
    </TitleBar>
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
  const viewportWidth = () => Math.max(0, windowSize().width - dim.overlayMargin * 2);
  const viewportHeight = () => Math.max(0, windowSize().height - dim.overlayMargin * 2);
  const enterFrom = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: p.above
            ? `inset(12% 0 0 0 round ${dim.radiusOverlay}px)`
            : `inset(0 0 12% 0 round ${dim.radiusOverlay}px)`,
        };
  const exitTo = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: p.above
            ? `inset(10% 0 0 0 round ${dim.radiusOverlay}px)`
            : `inset(0 0 10% 0 round ${dim.radiusOverlay}px)`,
          ...feedback("popupExit", "opacity, clip-path"),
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
      margin={dim.overlayMargin}
      popupStartingStyle={enterFrom()}
      popupEndingStyle={exitTo()}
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
        opacity: 1,
        clipPath: `inset(0 0 0 0 round ${dim.radiusOverlay}px)`,
        ...feedback("popup", "opacity, clip-path"),
      }}
    >
      {p.children}
    </Popover>
  );
}
