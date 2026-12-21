import { feedback } from "../ui/motion";
import { View, Text } from "nsh";
import { Btn, Icon } from "../ui/controls";
import { palette as c, row, font, border, dim, tabular } from "../design/theme";
import type { State } from "../app/state";

export function RemoteSyncControls(props: { s: State }) {
  const s = props.s;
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
        height: dim.control,
        overflow: "hidden",
        backgroundColor: "transparent",
        borderColor: c().controlBorder,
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
          if (kind === "pull") return "仅快进拉取并同步远端更新";
          return unpublished() ? "发布当前分支到远端" : "推送当前分支到远端";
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
              height: dim.control - 2,
              paddingHorizontal: 9,
              borderRadius: 0,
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
            <View style={{ ...row, gap: 5 }}>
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
                      ...feedback("status", "opacity, transform"),
                    }}
                  />
                ) : null}
              </View>
              <Text
                style={{
                  ...font(12.5, highlight() ? c().ink : c().ink2),
                  lineHeight: 15,
                  fontWeight: highlight() ? 500 : 400,
                  ...tabular,
                }}
              >
                {label()}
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
              </Text>
            </View>
          </Btn>
        );
      })}
    </View>
  );
}
