import { reduceMotion, windowSize, type JSX, type Signal, type ViewStyle } from "nsh";
import { Dialog, Popover } from "nsh/base";
import { border, dim, font, palette as c } from "../design/theme";
import { DialogSurface, dialogAnimation, feedback } from "./motion";
import { SectionHeading } from "./feedback";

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
