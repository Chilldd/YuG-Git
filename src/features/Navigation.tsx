import { FadeLabel } from "../ui/motion";
import { computed, platform, signal, View, windowSize, type JSX, type Signal, type ViewRef } from "nsh";
import { titleBar } from "nsh/desktop";
import { BrandLogo, Btn, CountPill, SlidingUnderline, TitleBarSurface, ToolbarCluster, ToolbarGroup, ToolbarSeparator, indicatorSelection } from "../ui/controls";
import { palette as c, row, fill, dim, space, scaledDim, scaledControlHeight, textScale } from "../design/theme";
import { shortcutLabel } from "../design/shortcuts";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

const WINDOWS_CAPTION_FALLBACK = 130;

// TitleBar 已按系统窗口控制按钮自动留白；系统尚未报告标题栏区域时，Windows 上仍预留标准按钮宽度。
function titleBarInsets() {
  const area = titleBar();
  const left = Math.max(0, area.left);
  const right = Math.max(0, area.right);
  const rightControls = right > 0 || platform.os !== "windows" ? 0 : WINDOWS_CAPTION_FALLBACK;
  return { left, right, rightControls };
}

export function TopBar(props: {
  s: State;
  stripWidth?: Signal<number>;
  changesTabRef?: (node: ViewRef | null) => void;
  branches: JSX.Element;
  repositories: JSX.Element;
  remoteSync: JSX.Element;
}) {
  const s = props.s;
  const tabRects = signal<Record<string, { x: number; width: number }>>({});
  const tabRefs = new Map<string, ViewRef>();
  const tabSelection = indicatorSelection(s.tab, s.setTab);
  const localStripWidth = props.stripWidth ?? signal(0);
  const changesNum = () => (s.workspaceError() || !s.repo() ? 0 : s.overviewFiles().length);
  const changesCount = () => String(changesNum());
  const tabs: { key: "changes" | "history" | "worktrees"; id: string; label: string }[] = [
    { key: "changes", id: "tabChanges", label: t("changes") },
    { key: "history", id: "tabHistory", label: t("history") },
    { key: "worktrees", id: "tabWorktrees", label: "工作树" },
  ];
  const activeTabRect = computed(() => tabRects()[s.tab()]);
  const compactBar = () => windowSize().width < 1060 * textScale();

  return (
    <TitleBarSurface style={{ height: scaledDim.bar() }}>
      <View
        style={{
          ...row,
          ...fill,
          height: "100%",
          paddingLeft: dim.barInset,
          paddingRight: dim.barInset + titleBarInsets().rightControls,
          gap: compactBar() ? space.sm : space.md,
        }}
      >
        {/* 左侧主链路：品牌图标 + 仓库切换器 → 页面导航 */}
        <View
          testID="topBarLeft"
          style={{
            ...row,
            flexShrink: 1,
            minWidth: 0,
            gap: space.sm,
          }}
        >
          <View style={{ ...row, width: 18, height: 18, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            <BrandLogo id="brandLogo" size={18} color={c().ink} />
          </View>
          {props.repositories}
        </View>

        <ToolbarSeparator compact={compactBar()} marginHorizontal={compactBar() ? 2 : 4} />

        {/* 轻量桌面分段导航：紧随仓库切换器，形成 仓库 → 视图 → 分支 → 同步 的自然左到右结构 */}
        <View
          testID="tabs"
          role="tablist"
          accessibilityLabel="工作区视图"
          onKeyDown={(e) => {
            const enabledTabs = tabs.filter(
              (entry) =>
                !(entry.key === "history" && !s.capabilities.history) &&
                !(entry.key === "worktrees" && !s.capabilities.worktreeManage),
            );
            const pos = enabledTabs.findIndex((entry) => entry.key === s.tab());
            if (pos < 0 || enabledTabs.length <= 1) return;
            let nextKey: "changes" | "history" | "worktrees" | undefined;
            if (e.key === "ArrowRight") {
              nextKey = enabledTabs[(pos + 1) % enabledTabs.length]!.key;
            } else if (e.key === "ArrowLeft") {
              nextKey = enabledTabs[(pos - 1 + enabledTabs.length) % enabledTabs.length]!.key;
            } else if (e.key === "Home") {
              nextKey = enabledTabs[0]!.key;
            } else if (e.key === "End") {
              nextKey = enabledTabs[enabledTabs.length - 1]!.key;
            }
            if (nextKey) {
              tabSelection.select(nextKey);
              tabRefs.get(nextKey)?.focus();
            }
          }}
          style={{
            ...row,
            flexShrink: 0,
            height: scaledControlHeight("md") + 2,
            padding: 2,
            borderRadius: dim.radius + 1,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: c().segTrackBorder,
            backgroundColor: c().segTrackBg,
          }}
        >
          <View style={{ ...row, height: "100%", gap: 2 }}>
            <SlidingUnderline
              activeKey={s.tab()}
              rect={activeTabRect()}
              inset={0}
              top={0}
              height={scaledControlHeight("md") - 4}
              radius={dim.radius - 1}
              color={c().segActiveBg}
              borderWidth={1}
              borderColor={c().segActiveBorder}
              boxShadow={c().segmentShadow}
              animate={tabSelection.animate()}
            />
            {tabs.map((item) => {
              const active = () => s.tab() === item.key;
              const disabled = () =>
                (item.key === "history" && !s.capabilities.history) ||
                (item.key === "worktrees" && !s.capabilities.worktreeManage);
              const tip = () =>
                item.key === "history" && !s.capabilities.history
                  ? "暂不支持查看历史"
                  : item.key === "worktrees" && !s.capabilities.worktreeManage
                    ? "暂不支持工作树管理"
                    : item.key === "changes"
                      ? `${item.label}（${shortcutLabel("tabChanges")}）`
                      : item.key === "history"
                        ? `${item.label}（${shortcutLabel("tabHistory")}）`
                        : `${item.label}（${shortcutLabel("tabWorktrees")}）`;
              return (
                <View
                  style={{ flexShrink: 0, height: "100%", justifyContent: "center" }}
                  onLayout={(e) => {
                    const { x } = e.bounds.origin;
                    const { width } = e.bounds.size;
                    const prev = tabRects()[item.key];
                    if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.width - width) > 0.5) {
                      tabRects.set({ ...tabRects(), [item.key]: { x, width } });
                    }
                  }}
                >
                  <Btn
                    id={item.id}
                    controlRef={(node) => {
                      if (node) tabRefs.set(item.key, node);
                      else tabRefs.delete(item.key);
                      if (item.key === "changes") props.changesTabRef?.(node);
                    }}
                    role="tab"
                    label={item.label}
                    accessibilityLabel={item.key === "changes" ? `${item.label} ${changesCount()}` : item.label}
                    tip={tip()}
                    selected={active()}
                    disabled={disabled()}
                    size={13}
                    weight={active() ? 600 : 500}
                    color={active() ? c().ink : c().ink2}
                    style={{
                      height: scaledControlHeight("md") - 4,
                      minHeight: scaledControlHeight("md") - 4,
                      paddingHorizontal: compactBar() ? 8 : 11,
                      gap: 5,
                      borderRadius: dim.radius - 1,
                      borderWidth: 0,
                      backgroundColor: "transparent",
                    }}
                    hoverStyle={{ backgroundColor: active() ? "transparent" : c().hover }}
                    activeStyle={{ backgroundColor: active() ? "transparent" : c().pressed }}
                    onPress={() => tabSelection.select(item.key)}
                  >
                    {item.key === "changes" ? (
                      <FadeLabel value={changesCount()}>
                        <CountPill
                          value={changesCount()}
                          active={active()}
                          tone={active() ? "accent" : "transparent"}
                          style={{ height: 17, minWidth: 18 }}
                        />
                      </FadeLabel>
                    ) : null}
                  </Btn>
                </View>
              );
            })}
          </View>
        </View>

        {/* 弹性留白：将分支与 Git 同步操作平稳推向右侧，窄窗自动收缩 */}
        <View style={fill} />

        {/* 右区：分支选择器 + Git 同步操作簇，并与系统窗口控制键明确分隔 */}
        <View
          testID="topBarRight"
          onLayout={(e) => {
            const next = Math.max(0, e.bounds.size.width);
            if (next > 0 && Math.abs(next - localStripWidth()) > 0.5) {
              localStripWidth.set(next);
            }
          }}
          style={{
            ...row,
            flexShrink: 1,
            minWidth: 0,
            justifyContent: "flex-end",
            gap: compactBar() ? space.sm : space.md,
          }}
        >
          <ToolbarGroup testID="topBarBranchGroup" style={{ flexShrink: 1, minWidth: 0 }}>
            {props.branches}
          </ToolbarGroup>
          <ToolbarCluster testID="topBarGitGroup" gap={1} paddingHorizontal={2} style={{ boxShadow: c().surfaceShadow }}>
            <Btn
              id="refresh"
              icon="refresh"
              tip={`刷新当前工作树（${shortcutLabel("refresh")}）`}
              busy={s.refreshing()}
              disabled={!s.repo() || !!s.busy() || s.loading() || s.refreshing()}
              style={{
                width: scaledControlHeight("md") - 4,
                height: scaledControlHeight("md") - 4,
                minHeight: scaledControlHeight("md") - 4,
                paddingHorizontal: 0,
                borderRadius: dim.radius - 1,
                borderWidth: 0,
              }}
              onPress={() => void s.refresh()}
            />
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                width: 1,
                height: 14,
                backgroundColor: c().line,
                marginHorizontal: 2,
                flexShrink: 0,
                pointerEvents: "none",
              }}
            />
            {props.remoteSync}
          </ToolbarCluster>
          <ToolbarSeparator
            testID="topBarWindowControlsSep"
            style={{
              height: 18,
              backgroundColor: c().lineStrong,
              marginLeft: compactBar() ? 4 : 8,
              marginRight: 2,
            }}
          />
        </View>
      </View>
    </TitleBarSurface>
  );
}
