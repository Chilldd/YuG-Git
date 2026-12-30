import { View, Text, windowSize } from "nsh";
import { Btn, Icon } from "../ui/controls";
import { dim, palette as c, row, scaledControlHeight, tabular, textScale, textToken } from "../design/theme";
import type { State } from "../app/state";

export function RemoteSyncControls(props: { s: State; stripWidth?: () => number }) {
  const s = props.s;
  const compact = () => windowSize().width < 1040 * textScale();
  const remoteDisabled = () =>
    !s.repo() ||
    !!s.busy() ||
    s.loading() ||
    s.refreshing() ||
    !s.capabilities.remoteSync ||
    !s.overview();
  const itemHeight = () => scaledControlHeight("md") - 4;
  return (
    <View
      style={{
        ...row,
        height: itemHeight(),
        flexShrink: 0,
        gap: 1,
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
        const fgColor = () =>
          remoteDisabled()
            ? c().inkDisabled
            : isPrimaryPush()
              ? c().reviewCtaInk
              : kind === "pull" && behindVisible()
                ? c().ink
                : c().ink2;
        const accessibleName = () => (showCount() ? `${label()} ${count()}` : label());
        return (
          <Btn
            id={kind}
            tintedMain={isPrimaryPush()}
            accessibilityLabel={accessibleName()}
            accessibilityHint={tip()}
            tip={tip()}
            busy={s.busy() === kind}
            style={{
              height: itemHeight(),
              minHeight: itemHeight(),
              width: compact() && !isPrimaryPush() ? itemHeight() : undefined,
              paddingHorizontal: compact() && !isPrimaryPush() ? 0 : isPrimaryPush() ? 8 : 7,
              marginLeft: isPrimaryPush() ? 2 : 0,
              borderRadius: dim.radius - 1,
              borderWidth: isPrimaryPush() ? 1 : 0,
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
            <View style={{ ...row, gap: compact() && !showCount() ? 0 : 4 }}>
              <Icon name={kind} size={13} color={fgColor()} busy={s.busy() === kind} />
              {compact() && !isPrimaryPush() ? null : (
                <Text
                  style={{
                    ...textToken(isPrimaryPush() ? "captionStrong" : "caption", fgColor()),
                    fontWeight: isPrimaryPush() ? 600 : kind === "pull" && behindVisible() ? 500 : 400,
                    ...tabular,
                    numberOfLines: 1,
                  }}
                >
                  {compact() ? "" : label()}
                  {showCount() ? (compact() ? String(count()) : ` ${count()}`) : ""}
                </Text>
              )}
            </View>
          </Btn>
        );
      })}
    </View>
  );
}
