import { interactionTransition } from "../ui/motion";
import { View, Text } from "nsh";
import { Btn, Icon } from "../ui/controls";
import { palette as c, row, font, border, dim, scaledDim, tabular, textScale } from "../design/theme";
import type { State } from "../app/state";

export function RemoteSyncControls(props: { s: State; stripWidth?: () => number }) {
  const s = props.s;
  const compact = () => {
    const w = props.stripWidth?.() ?? 0;
    return w > 0 && w < 520 * textScale();
  };
  const remoteDisabled = () =>
    !s.repo() ||
    !!s.busy() ||
    s.loading() ||
    s.refreshing() ||
    !s.capabilities.remoteSync ||
    !s.overview();
  return (
    <View
      style={{
        ...row,
        ...border(dim.radius),
        height: scaledDim.control(),
        backgroundColor: "transparent",
        borderColor: c().controlBorder,
        flexShrink: 0,
      }}
    >
      {(["fetch", "pull", "push"] as const).map((kind) => {
        const counts = () => s.overview()?.head.upstream?.aheadBehind ?? null;
        const behind = () => counts()?.behind ?? 0;
        const ahead = () => counts()?.ahead ?? 0;
        const behindVisible = () => counts() !== null && behind() > 0;
        const aheadVisible = () => counts() !== null && ahead() > 0;
        const unpublished = () =>
          kind === "push" && s.overview()?.head.kind === "branch" && !s.overview()?.head.upstream;
        const count = () => (kind === "push" ? ahead() : behind());
        const showCount = () => {
          if (kind === "fetch") return false;
          return kind === "pull" ? behindVisible() : aheadVisible();
        };
        const highlight = () => {
          if (kind === "fetch") return false;
          if (kind === "pull") return behindVisible();
          return aheadVisible() || unpublished();
        };
        const label = () =>
          kind === "fetch" ? "获取" : kind === "pull" ? "拉取" : unpublished() ? "发布" : "推送";
        const tip = () => {
          if (!s.capabilities.remoteSync) return "暂不支持远程同步";
          if (kind === "fetch") {
            return "从远端获取分支与提交状态（不改动本地）";
          }
          if (kind === "pull") {
            return behindVisible()
              ? `仅快进拉取并同步远端更新（落后 ${behind()}）`
              : "仅快进拉取并同步远端更新";
          }
          if (unpublished()) return "发布当前分支到远端";
          return aheadVisible()
            ? `推送当前分支到远端（领先 ${ahead()}）`
            : "推送当前分支到远端";
        };
        const highlightColor = () => (highlight() ? c().ink : c().ink2);
        const accessibleName = () => (showCount() ? `${label()} ${count()}` : label());
        return (
          <Btn
            id={kind}
            accessibilityLabel={accessibleName()}
            accessibilityHint={tip()}
            tip={tip()}
            busy={s.busy() === kind}
            style={{
              height: scaledDim.control() - 2,
              width: compact() ? Math.round(30 * textScale()) : undefined,
              paddingHorizontal: compact() ? 0 : 9,
              borderTopLeftRadius: kind === "fetch" ? dim.radius - 1 : 0,
              borderBottomLeftRadius: kind === "fetch" ? dim.radius - 1 : 0,
              borderTopRightRadius: kind === "push" ? dim.radius - 1 : 0,
              borderBottomRightRadius: kind === "push" ? dim.radius - 1 : 0,
              borderWidth: 0,
              boxShadow: undefined,
              borderLeftWidth: kind === "fetch" ? 0 : 1,
              borderColor: c().lineSoft,
            }}
            disabled={remoteDisabled()}
            onPress={() =>
              kind === "fetch"
                ? void s.fetchRemote()
                : kind === "pull"
                  ? void s.syncRemote("pull")
                  : s.requestPush()
            }
          >
            <View style={{ ...row, gap: compact() ? 0 : 5 }}>
              <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
                <Icon name={kind} color={highlightColor()} busy={s.busy() === kind} />
                {kind !== "fetch" ? (
                  <View
                    style={{
                      position: "absolute",
                      top: -0.5,
                      right: -2,
                      width: 5,
                      height: 5,
                      borderRadius: 2.5,
                      backgroundColor: c().dotAccent,
                      opacity: highlight() ? 1 : 0,
                      transform: highlight() ? "scale(1)" : "scale(0.25)",
                      ...interactionTransition("status", "opacity, transform"),
                    }}
                  />
                ) : null}
              </View>
              {compact() ? null : (
                <Text
                  style={{
                    ...font(12.5, highlight() ? c().ink : c().ink2),
                    lineHeight: 15,
                    fontWeight: highlight() ? 500 : 400,
                    ...tabular,
                  }}
                >
                  {label()}
                  {kind !== "fetch" ? (
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: highlight() ? c().dotAccent : c().ink2,
                        visibility: showCount() ? "visible" : "hidden",
                        ...tabular,
                      }}
                    >
                      {" " + count()}
                    </Text>
                  ) : null}
                </Text>
              )}
            </View>
          </Btn>
        );
      })}
    </View>
  );
}
