import { FadeLabel, interactionTransition } from "../ui/motion";
import { computed, platform, signal, View, Text, windowSize, type JSX, type Signal, type ViewRef } from "nsh";
import { titleBar } from "nsh/desktop";
import { BrandLogo, Btn, Icon, SlidingUnderline, TitleBarSurface, ToolbarGroup, ToolbarSeparator, indicatorSelection } from "../ui/controls";
import { palette as c, row, fill, focusRingStyle, font, dim, space, scaledDim, scaledControlHeight, tabular, textScale, toolbarTokens, typeScale } from "../design/theme";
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
  const tabGap = 4;
  const brandWidth = 20;
  const tabRects = signal<Record<string, { x: number; width: number }>>({});
  const tabRefs = new Map<string, ViewRef>();
  const tabSelection = indicatorSelection(s.tab, s.setTab);
  const localStripWidth = props.stripWidth ?? signal(0);
  const resizeHovered = signal(false);
  const effectiveStripWidth = () =>
    localStripWidth() || Math.max(0, windowSize().width - s.left() - dim.barInset * 2 - titleBarInsets().rightControls);
  const compactStrip = () => effectiveStripWidth() < 520 * textScale();
  const changesNum = () => (s.workspaceError() || !s.repo() ? 0 : s.overviewFiles().length);
  const changesCount = () => String(changesNum());
  const tabs: { key: "changes" | "history" | "worktrees"; id: string; label: string }[] = [
    { key: "changes", id: "tabChanges", label: t("changes") },
    { key: "history", id: "tabHistory", label: t("history") },
    { key: "worktrees", id: "tabWorktrees", label: "工作树" },
  ];
  const activeTabRect = computed(() => tabRects()[s.tab()]);
  return (
    <TitleBarSurface style={{ height: scaledDim.bar() }}>
      <View
        testID="tabs"
        style={{
          ...row,
          // TitleBar 已为左侧控制按钮留白；扣除后标题栏分隔线与下方侧栏保持对齐。
          width: Math.max(0, (s.measured() ?? s.left()) - titleBarInsets().left),
          height: "100%",
          paddingLeft: dim.barInset + dim.readerInset,
          gap: 6,
          // 保留 1px 透明边，使绝对定位的分栏拖动热区落在父容器内部，避免命中被右侧工具栏覆盖。
          borderRightWidth: 1,
          borderColor: "transparent",
        }}
      >
        <View style={{ ...row, width: brandWidth, flexShrink: 0 }}>
          <BrandLogo id="brandLogo" size={20} color={c().accent} />
        </View>
        <View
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
          style={{ ...row, height: "100%", gap: tabGap, flexShrink: 1, minWidth: 0 }}
        >
          <SlidingUnderline
            activeKey={s.tab()}
            rect={activeTabRect()}
            inset={0}
            top={Math.round((scaledDim.bar() - scaledControlHeight("md")) / 2)}
            height={scaledControlHeight("md")}
            radius={dim.radius}
            color={c().selected}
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
                  density="md"
                  style={{
                    paddingHorizontal: 8,
                    gap: 4,
                    backgroundColor: "transparent",
                  }}
                  onPress={() => tabSelection.select(item.key)}
                >
                  {item.key === "changes" ? (
                    <FadeLabel
                      value={changesCount()}
                      style={{ minHeight: 18, justifyContent: "center", paddingHorizontal: 4, borderRadius: dim.radiusSm, backgroundColor: active() ? "transparent" : c().pillBg }}
                    >
                      <Text
                        style={{
                          ...font(typeScale.xs, active() ? c().ink2 : c().ink3, "ui"),
                          ...tabular,
                          fontWeight: 500,
                          numberOfLines: 1,
                        }}
                      >
                        {changesCount()}
                      </Text>
                    </FadeLabel>
                  ) : null}
                </Btn>
              </View>
            );
          })}
        </View>
        <View
          testID="titleResize"
          role="adjustable"
          focusable
          accessibilityLabel="调整侧边栏宽度"
          accessibilityHint="按左右方向键调整侧栏宽度，按 Enter 或 0 重置默认宽度"
          accessibilityValue={{
            min: Math.round(s.minLeft()),
            max: Math.round(s.maxLeft()),
            now: s.left(),
            text: `${s.left()} 像素`,
          }}
          style={{ position: "absolute", right: -6, width: 12, height: "100%", cursor: "col-resize", alignItems: "center", justifyContent: "center" }}
          focusVisibleStyle={focusRingStyle(0)}
          onMouseEnter={() => resizeHovered.set(true)}
          onMouseLeave={() => resizeHovered.set(false)}
          onKeyDown={(e) => {
            const step = e.modifiers.shift ? 40 : 16;
            if (e.key === "ArrowLeft") {
              s.save({ left: Math.max(s.minLeft(), s.left() - step) });
            } else if (e.key === "ArrowRight") {
              s.save({ left: Math.min(s.maxLeft(), s.left() + step) });
            } else if (e.key === "Home") {
              s.save({ left: Math.round(s.minLeft()) });
            } else if (e.key === "End") {
              s.save({ left: Math.round(s.maxLeft()) });
            } else if (e.key === "Enter" || e.key === "0") {
              s.save({ left: dim.left });
            }
          }}
          onStartShouldSetResponder={() => true}
          onResponderMove={(e) => s.dragged.set(e.pageX)}
          onResponderRelease={() => {
            if (s.dragged() !== undefined) s.save({ left: s.left() });
            s.dragged.set(undefined);
          }}
          onResponderTerminate={() => s.dragged.set(undefined)}
          onPress={(e) => {
            if (e.clickCount === 2) s.save({ left: dim.left });
          }}
        >
          <View
            style={{
              width: s.dragged() !== undefined ? 2 : 1,
              height: "100%",
              backgroundColor:
                s.dragged() !== undefined
                  ? c().accent
                  : resizeHovered()
                    ? c().accentBorder
                    : "transparent",
              pointerEvents: "none",
              ...interactionTransition("press", "background-color"),
            }}
          />
        </View>
      </View>
      <View
        onLayout={(e) => {
          const inset = toolbarTokens.groupGap + dim.barInset + titleBarInsets().rightControls;
          const next = Math.max(0, e.bounds.size.width - inset);
          if (next > 0 && Math.abs(next - localStripWidth()) > 0.5) {
            localStripWidth.set(next);
          }
        }}
        style={{
          ...row,
          ...fill,
          paddingLeft: compactStrip() ? space.sm : toolbarTokens.groupGap,
          paddingRight: dim.barInset + titleBarInsets().rightControls,
          gap: 0,
        }}
      >
        <ToolbarGroup testID="topBarBranchGroup">
          {props.branches}
        </ToolbarGroup>
        <ToolbarSeparator testID="topBarSepBranchRefresh" compact={compactStrip()} />
        <ToolbarGroup testID="topBarRefreshGroup">
          <Btn
            id="refresh"
            icon="refresh"
            tip={`刷新当前工作树（${shortcutLabel("refresh")}）`}
            busy={s.refreshing()}
            disabled={!s.repo() || !!s.busy() || s.loading() || s.refreshing()}
            style={{
              width: dim.control,
              paddingHorizontal: 0,
            }}
            onPress={() => void s.refresh()}
          />
        </ToolbarGroup>
        <ToolbarSeparator testID="topBarSepRefreshGit" compact={compactStrip()} />
        <ToolbarGroup testID="topBarGitGroup">
          {props.remoteSync}
        </ToolbarGroup>
        <ToolbarSeparator testID="topBarSepGitRepos" compact={compactStrip()} />
        {props.repositories}
      </View>
    </TitleBarSurface>
  );
}
