import { Text, View } from "nsh";
import { Btn, Icon, ToolbarCluster } from "../ui/controls";
import { dim, fill, palette as c, scalePx, tabular, textToken } from "../design/theme";
import type { State } from "../app/state";

type SyncKind = "fetch" | "pull" | "push";

/** 按钮组尺寸：28 高的簇内嵌 24 高的等宽按钮，三格铺满侧栏行宽。 */
const clusterHeight = () => scalePx(28);
const buttonHeight = () => clusterHeight() - 4;

/**
 * 远端同步按钮组：获取 / 拉取 / 推送 三格等宽铺满一行，位置不随计数变化。
 * 有待推送提交时推送格提升为实体主按钮；拉取或推送有待同步数量时在文字后标出。
 */
export function RemoteSyncControls(props: { s: State; collapsed?: () => boolean }) {
  const s = props.s;
  const collapsed = () => props.collapsed?.() ?? false;
  const remoteDisabled = () =>
    !s.repo() ||
    !!s.busy() ||
    s.loading() ||
    s.refreshing() ||
    !s.capabilities.remoteSync ||
    !s.overview();
  const counts = () => s.overview()?.head.upstream?.aheadBehind ?? null;
  const behind = () => counts()?.behind ?? 0;
  const ahead = () => counts()?.ahead ?? 0;
  const unpublished = () => s.overview()?.head.kind === "branch" && !s.overview()?.head.upstream;
  const disabledReason = () => {
    if (!s.capabilities.remoteSync) return "暂不支持远程同步";
    if (!s.repo()) return "请先打开本地仓库";
    if (s.busy()) return s.activeOperation()?.label ?? "当前正在执行操作，请稍候";
    if (s.refreshing()) return "正在刷新仓库状态，请稍候";
    if (s.loading() || !s.overview()) return "正在读取仓库状态，请稍候";
    return "";
  };
  const tip = (kind: SyncKind) => {
    const reason = disabledReason();
    if (reason) return reason;
    if (kind === "fetch") return "从远端获取分支与提交状态（不改动本地）";
    if (kind === "pull") return `仅快进拉取并同步远端更新${behind() > 0 ? `（落后 ${behind()}）` : ""}`;
    if (unpublished()) return "发布当前分支到远端";
    return `推送当前分支到远端${ahead() > 0 ? `（领先 ${ahead()}）` : ""}`;
  };
  const isPrimaryPush = () => (ahead() > 0 || unpublished()) && !remoteDisabled();
  const iconColor = (kind: SyncKind) => {
    if (remoteDisabled()) return c().inkDisabled;
    if (kind === "push" && isPrimaryPush()) return c().ctaInk;
    if (kind === "pull" && behind() > 0) return c().ink;
    return c().ink2;
  };
  const badgeCount = (kind: SyncKind) => (kind === "pull" ? behind() : kind === "push" ? ahead() : 0);
  const label = (kind: SyncKind) =>
    kind === "fetch" ? "获取" : kind === "pull" ? "拉取" : unpublished() ? "发布" : "推送";

  return (
    <ToolbarCluster
      testID="remoteSyncGroup"
      tone="subtle"
      gap={1}
      paddingHorizontal={1}
      style={{ height: clusterHeight(), ...fill, flexShrink: 0, boxShadow: undefined }}
    >
      <Each of={["fetch", "pull", "push"] as const} key={(kind) => kind}>
        {(kind) => {
          // 子项回调只执行一次：数量、主按钮态等随状态变化的值都通过取值函数在 JSX 中读取。
          const count = () => badgeCount(kind());
          const primary = () => kind() === "push" && isPrimaryPush();
          const ink = () => iconColor(kind());
          return (
            <Btn
              id={kind()}
              main={primary()}
              accessibilityLabel={count() > 0 ? `${label(kind())} ${count()}` : label(kind())}
              accessibilityHint={tip(kind())}
              tip={tip(kind())}
              busy={s.busy() === kind()}
              disabled={remoteDisabled()}
              focusable={!collapsed()}
              accessibilityElementsHidden={collapsed()}
              style={{
                flex: 1,
                height: buttonHeight(),
                minHeight: buttonHeight(),
                minWidth: 0,
                paddingHorizontal: 2,
                gap: 3,
                borderRadius: dim.radius - 2,
                borderWidth: 0,
                boxShadow: undefined,
                ...(primary() ? {} : { backgroundColor: "transparent" }),
              }}
              hoverStyle={{ backgroundColor: primary() ? c().ctaHover : c().sideHover }}
              onPress={() =>
                kind() === "fetch"
                  ? void s.fetchRemote()
                  : kind() === "pull"
                    ? void s.syncRemote("pull")
                    : s.requestPush()
              }
            >
              <Icon
                name={kind() === "push" ? "arrowUp" : kind() === "pull" ? "arrowDown" : "fetch"}
                size={12}
                color={ink()}
                busy={s.busy() === kind()}
              />
              <Text
                style={{
                  ...textToken("captionStrong", ink()),
                  numberOfLines: 1,
                  flexShrink: 0,
                }}
              >
                {label(kind())}
              </Text>
              <If when={count() > 0}>
                <Text
                  style={{
                    ...textToken("micro", primary() ? c().ctaInk : c().ink3),
                    numberOfLines: 1,
                    flexShrink: 0,
                    ...tabular,
                  }}
                >
                  {String(count())}
                </Text>
              </If>
            </Btn>
          );
        }}
      </Each>
    </ToolbarCluster>
  );
}
