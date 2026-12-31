import { View, Text, windowSize } from "nsh";
import { Btn, Icon } from "../ui/controls";
import { dim, palette as c, row, scaledControlHeight, tabular, textScale, textToken } from "../design/theme";
import type { State } from "../app/state";

export function RemoteSyncControls(props: { s: State; compact?: () => boolean; stripWidth?: () => number }) {
  const s = props.s;
  const compact = () => props.compact?.() ?? windowSize().width < 980 * textScale();
  const remoteDisabled = () =>
    !s.repo() ||
    !!s.busy() ||
    s.loading() ||
    s.refreshing() ||
    !s.capabilities.remoteSync ||
    !s.overview();
  const itemHeight = () => scaledControlHeight("md");
  return (
    <View
      style={{
        ...row,
        height: itemHeight(),
        flexShrink: 0,
        gap: 6,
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
        const isPrimaryPush = () =>
          kind === "push" && (aheadVisible() || unpublished()) && !remoteDisabled();
        const label = () =>
          kind === "fetch" ? "获取" : kind === "pull" ? "拉取" : unpublished() ? "发布" : "推送";
        const disabledReason = () => {
          if (!s.capabilities.remoteSync) return "暂不支持远程同步";
          if (!s.repo()) return "请先打开本地仓库";
          if (s.busy()) return s.activeOperation()?.label ?? "当前正在执行操作，请稍候";
          if (s.refreshing()) return "正在刷新仓库状态，请稍候";
          if (s.loading() || !s.overview()) return "正在读取仓库状态，请稍候";
          return "";
        };
        const tip = () => {
          const reason = disabledReason();
          if (reason) return reason;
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
        const fgColor = () =>
          remoteDisabled()
            ? c().inkDisabled
            : isPrimaryPush()
              ? c().ctaInk
              : kind === "pull" && behindVisible()
                ? c().ink
                : c().ink2;
        const accessibleName = () => (showCount() ? `${label()} ${count()}` : label());
        const iconOnly = () => kind === "fetch" || (compact() && !isPrimaryPush());
        return (
          <Btn
            id={kind}
            main={isPrimaryPush()}
            framed={!isPrimaryPush()}
            accessibilityLabel={accessibleName()}
            accessibilityHint={tip()}
            tip={tip()}
            busy={s.busy() === kind}
            style={{
              height: itemHeight(),
              minHeight: itemHeight(),
              width: iconOnly() ? itemHeight() : undefined,
              paddingHorizontal: iconOnly() ? 0 : isPrimaryPush() ? 10 : 9,
              borderRadius: dim.radius,
              ...(isPrimaryPush()
                ? {}
                : {
                    backgroundColor: c().secondaryBtnBg,
                    borderColor: c().secondaryBtnBorder,
                  }),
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
            <View style={{ ...row, gap: iconOnly() ? 0 : 5 }}>
              <Icon
                name={kind === "push" ? "arrowUp" : kind === "pull" ? "arrowDown" : "fetch"}
                size={13}
                color={fgColor()}
                busy={s.busy() === kind}
              />
              {iconOnly() ? null : (
                <Text
                  style={{
                    ...textToken(
                      isPrimaryPush() ? "button" : kind === "pull" && behindVisible() ? "fileListSelected" : "captionStrong",
                      fgColor(),
                    ),
                    ...tabular,
                    numberOfLines: 1,
                  }}
                >
                  {label()}
                </Text>
              )}
              {!iconOnly() && showCount() ? (
                <View
                  style={{
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 5,
                    borderRadius: 5,
                    backgroundColor: isPrimaryPush() ? c().ctaHi : c().pillBg,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text
                    style={{
                      ...textToken("micro", fgColor()),
                      numberOfLines: 1,
                    }}
                  >
                    {String(count())}
                  </Text>
                </View>
              ) : null}
            </View>
          </Btn>
        );
      })}
    </View>
  );
}
