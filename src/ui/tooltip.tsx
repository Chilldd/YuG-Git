import { cleanup, signal, Text, View, type JSX } from "nsh";
import { Tooltip } from "nsh/base";
import { dim, palette as c, row, scalePx, textToken } from "../design/theme";
import { tooltipTransition, type TooltipPlacement } from "./motion";

// 每个控件独立的悬停延迟控制器，关闭引擎内置的 300ms 相邻按钮秒弹宽限期。
export function createDelayedTip(delayMs = 800) {
  const open = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  cleanup(clear);
  return {
    open,
    enter() {
      clear();
      timer = setTimeout(() => {
        timer = undefined;
        open.set(true);
      }, delayMs);
    },
    leave() {
      clear();
      if (open()) open.set(false);
    },
  };
}

function splitTipShortcut(text: string): { label: string; shortcut?: string } {
  const match = /^(.+?)（([^（）]{1,24})）$/.exec(text);
  if (!match) return { label: text };
  const candidate = match[2]!.trim();
  // 仅拆分快捷键样式（含 Windows 修饰键、macOS 修饰符与方向/回车键），避免误拆普通中文补充说明。
  if (/^[A-Za-z0-9+\-\s/↑↓←→⌘⇧⌥⌃↩⌫⏎[\]]+$/.test(candidate)) {
    return { label: match[1]!.trim(), shortcut: candidate };
  }
  return { label: text };
}

// 统一悬停提示气泡：跟随当前主题，采用同心圆角、清晰正文与等高轻键帽。
export function tipBubble(
  text?: string | null,
  placement: TooltipPlacement = "top",
  open?: boolean,
): JSX.Element | undefined {
  const content = text?.trim();
  if (!content) return undefined;
  const transition = tooltipTransition();
  const controlled = open !== undefined;
  const parts = splitTipShortcut(content);
  const chipHeight = scalePx(18);
  return (
    <Tooltip
      testID="tooltipBubble"
      open={controlled ? open : undefined}
      placement={placement}
      delay={controlled ? Infinity : 800}
      offset={6}
      margin={8}
      startingStyle={transition.startingStyle()}
      endingStyle={transition.endingStyle()}
      style={{
        ...row,
        gap: 8,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().tooltipBorder,
        backgroundColor: c().tooltipBg,
        boxShadow: c().tooltipShadow,
        paddingLeft: 11,
        paddingRight: parts.shortcut ? 7 : 11,
        paddingVertical: 6,
        maxWidth: scalePx(360),
        ...transition.baseStyle(),
      }}
    >
      <Text
        testID="tooltipLabel"
        style={{
          ...textToken("captionStrong", c().tooltipInk),
          flexShrink: 1,
          minWidth: 0,
        }}
      >
        {parts.label}
      </Text>
      {parts.shortcut ? (
        <View
          style={{
            height: chipHeight,
            paddingHorizontal: 6,
            borderRadius: 4,
            borderCurve: "continuous",
            backgroundColor: c().tooltipChipBg,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Text
            style={{
              ...textToken("shortcut", c().tooltipChipInk),
              numberOfLines: 1,
            }}
          >
            {parts.shortcut}
          </Text>
        </View>
      ) : null}
    </Tooltip>
  );
}
