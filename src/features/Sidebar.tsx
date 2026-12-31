import {
  Animated,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  Scroll,
  Text,
  View,
  type CompositeAnimation,
  type JSX,
  type ViewRef,
  type ViewStyle,
} from "nsh";
import type { LocalBranch } from "../contracts/git";
import { shortcutLabel } from "../design/shortcuts";
import {
  dim,
  fill,
  palette as c,
  row,
  scalePx,
  tabular,
  textToken,
} from "../design/theme";
import {
  AheadBehindBadge,
  AniterialIcon,
  Btn,
  FocusableRow,
  Icon,
  RowActionMenu,
  TitleBarSurface,
  type AniterialIconName,
  type RowActionItem,
} from "../ui/controls";
import { FadeLabel, interactionTransition, motionDuration, motionEasing, motionLoading } from "../ui/motion";
import type { State, WorkspaceTab } from "../app/state";

const MAX_INLINE_BRANCHES = 6;
const NAV_ROW_HEIGHT = 30;
const NAV_ROW_GAP = 2;

function sidebarFadeStyle(visible: boolean): ViewStyle {
  return {
    opacity: visible ? 1 : 0,
    transitionProperty: "opacity",
    transitionDuration: reduceMotion()
      ? 0
      : visible
        ? motionDuration.sidebarFadeIn
        : motionDuration.sidebarFadeOut,
    transitionDelay: reduceMotion() ? 0 : visible ? motionDuration.sidebarFadeInDelay : 0,
    // 淡出采用快速 ease-out，确保文字在宽/高裁切边缘到达前先彻底消隐，避免动画中段出现截断或省略号。
    transitionTimingFunction: visible ? motionEasing.enter : motionEasing.sidebar,
  };
}

interface NavEntry {
  key: WorkspaceTab;
  id: string;
  label: string;
  icon: AniterialIconName;
  shortcut: string;
  disabled: () => boolean;
  count?: () => string;
}

function branchDotColor(index: number): string {
  const t = c();
  const colors = [t.branchDot1, t.branchDot2, t.branchDot3, t.branchDot4, t.branchDot5];
  return colors[index % colors.length]!;
}

/** 分支状态圆点：当前活跃分支带柔和低帧率呼吸光晕，减弱动效或侧栏折叠时保持静止。 */
function BranchStatusDot(p: {
  active: () => boolean;
  color: () => string;
  paused: () => boolean;
}) {
  const haloScale = createAnimatedValue(1);
  const haloOpacity = createAnimatedValue(1);
  let breathLoop: CompositeAnimation | null = null;

  function stopBreath() {
    breathLoop?.stop();
    breathLoop = null;
    haloScale.set(1);
    haloOpacity.set(1);
  }

  effect(() => {
    const shouldBreathe = p.active() && !p.paused() && !reduceMotion();
    if (!shouldBreathe) {
      stopBreath();
      return;
    }
    if (breathLoop) return;
    const dur = motionLoading.branchBreath;
    const loop = Animated.loop(
      Animated.parallel([
        Animated.keyframes(haloScale, {
          duration: dur,
          easing: "easeInOut",
          frameRate: motionLoading.pulseFrameRate,
          keyframes: [
            { offset: 0, value: 0.86 },
            { offset: 0.5, value: 1.46 },
            { offset: 1, value: 0.86 },
          ],
        }),
        Animated.keyframes(haloOpacity, {
          duration: dur,
          easing: "easeInOut",
          frameRate: motionLoading.pulseFrameRate,
          keyframes: [
            { offset: 0, value: 0.95 },
            { offset: 0.5, value: 0.22 },
            { offset: 1, value: 0.95 },
          ],
        }),
      ]),
    );
    breathLoop = loop;
    void loop.start();
  });

  cleanup(() => {
    breathLoop?.stop();
    breathLoop = null;
    void haloScale.stop();
    void haloOpacity.stop();
  });

  return (
    <View
      style={{
        position: "relative",
        width: 20,
        height: 20,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <If when={p.active()}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            width: 12,
            height: 12,
            borderRadius: 6,
            backgroundColor: c().branchCurrentRing,
            opacity: haloOpacity,
            transform: [{ scale: haloScale }],
            pointerEvents: "none",
          }}
        />
      </If>
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: p.active() ? c().ink : p.color(),
        }}
      />
    </View>
  );
}

function SidebarSectionHeader(p: {
  title: string;
  collapsed: () => boolean;
}) {
  return (
    <View
      style={{
        position: "relative",
        height: p.collapsed() ? 17 : 18,
        marginTop: p.collapsed() ? 4 : 18,
        marginBottom: p.collapsed() ? 4 : 6,
        overflow: "hidden",
        justifyContent: "center",
      }}
    >
      {/* 展开态分组标题：保持固定宽容器并做纯透明度淡出，收缩过程与折叠态绝不产生省略号 */}
      <View
        accessibilityElementsHidden={p.collapsed()}
        importantForAccessibility={p.collapsed() ? "no-hide-descendants" : "auto"}
        style={{
          ...row,
          height: 18,
          minWidth: 160,
          paddingLeft: 9.5,
          paddingRight: 8,
          pointerEvents: p.collapsed() ? "none" : "auto",
          ...sidebarFadeStyle(!p.collapsed()),
        }}
      >
        <Text style={{ ...fill, ...textToken("navSection", c().sideSectionInk), numberOfLines: 1 }}>
          {p.title}
        </Text>
      </View>
      {/* 折叠态细分割线：替代分组文字，与宽度动画同步淡入 */}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: "absolute",
          left: 8,
          right: 8,
          top: 8,
          height: 1,
          backgroundColor: c().sideLine,
          pointerEvents: "none",
          ...sidebarFadeStyle(p.collapsed()),
        }}
      />
    </View>
  );
}

function SidebarBranchRow(p: {
  s: State;
  branch: () => LocalBranch;
  dotIndex: () => number;
  branchBlocked: () => boolean;
  collapsed: () => boolean;
}) {
  const s = p.s;
  const b = p.branch;
  const hovered = signal(false);
  const rowFocused = signal(false);
  const menuFocused = signal(false);
  let focusToken = 0;
  const isCurrent = () => b().isCurrent;
  const ab = () => b().upstream?.aheadBehind ?? null;
  const hasMenu = () => !isCurrent() && s.capabilities.branchWrite;
  const showMenu = () => hasMenu() && (hovered() || rowFocused() || menuFocused());
  const actions = computed<RowActionItem[]>(() => {
    const branch = b();
    if (branch.isCurrent || !s.capabilities.branchWrite) return [];
    const disabled = !!s.busy() || p.branchBlocked();
    return [
      {
        id: `sideSwitchBranch-${branch.name}`,
        label: "切换到此分支",
        disabled,
        onSelect: () => void s.switchBranch(branch.name),
      },
      { type: "separator" },
      {
        id: `sideUpdateMerge-${branch.name}`,
        label: "更新并合入当前分支",
        disabled,
        onSelect: () => s.requestUpdateAndMergeBranch(branch.name),
      },
      {
        id: `sideMergeBranch-${branch.name}`,
        label: "合并到当前分支",
        disabled,
        onSelect: () => s.requestMergeBranch(branch.name),
      },
      { type: "separator" },
      {
        id: `sideDeleteBranch-${branch.name}`,
        label: "删除分支…",
        destructive: true,
        disabled,
        onSelect: () => s.requestDeleteBranch(branch.name),
      },
    ];
  });

  return (
    <View
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => {
        if (hovered()) hovered.set(false);
      }}
      onFocusIn={() => {
        focusToken++;
        rowFocused.set(true);
      }}
      onFocusOut={() => {
        const token = ++focusToken;
        queueMicrotask(() => {
          if (focusToken === token && rowFocused()) rowFocused.set(false);
        });
      }}
      style={{
        ...row,
        position: "relative",
        height: scalePx(30),
        marginBottom: 1,
        borderRadius: dim.radius + 1,
        borderCurve: "continuous",
        paddingLeft: 9.5,
        paddingRight: 4,
        gap: 6,
        backgroundColor: "transparent",
        ...interactionTransition("selection", "background-color"),
      }}
      hoverStyle={{ backgroundColor: c().sideHover }}
    >
      <FocusableRow
        id={`sideBranch-${b().name}`}
        role="button"
        focusable={!p.collapsed() && !p.branchBlocked()}
        disabled={p.branchBlocked() && !isCurrent()}
        selected={isCurrent()}
        accessibilityLabel={`${b().name}${isCurrent() ? "，当前分支" : ""}`}
        tooltip={
          b().upstream
            ? `${b().name} · 跟踪 ${b().upstream!.name}`
            : b().name
        }
        onPress={() => {
          if (p.branchBlocked()) return;
          if (isCurrent()) return;
          if (s.capabilities.branchWrite) void s.switchBranch(b().name);
        }}
        style={{
          ...row,
          ...fill,
          height: "100%",
          gap: 9,
          paddingRight: hasMenu() ? 24 : 0,
          opacity: p.branchBlocked() && !isCurrent() ? 0.5 : 1,
        }}
      >
        {/* 与主导航 20px 果冻图标同槽居中对齐，当前分支圆点带柔和呼吸光晕 */}
        <BranchStatusDot
          active={isCurrent}
          color={() => branchDotColor(p.dotIndex())}
          paused={p.collapsed}
        />
        <Text
          style={{
            ...fill,
            ...textToken(isCurrent() ? "fileListSelected" : "fileList", isCurrent() ? c().ink : c().ink2),
            numberOfLines: 1,
            textOverflow: "ellipsis-middle",
          }}
        >
          {b().name}
        </Text>
        <If when={!showMenu() && !!ab() && (ab()!.ahead > 0 || ab()!.behind > 0)}>
          <AheadBehindBadge
            ahead={ab()?.ahead}
            behind={ab()?.behind}
            alignRight
            minWidth={40}
            style={{ paddingRight: 4 }}
          />
        </If>
      </FocusableRow>
      <If when={hasMenu()}>
        <View
          style={{
            position: "absolute",
            right: 2,
            top: 0,
            bottom: 0,
            justifyContent: "center",
          }}
        >
          <RowActionMenu
            id={`sideBranchMenu-${b().name}`}
            popup={s.popup}
            accessibilityLabel={`分支 ${b().name} 操作`}
            items={actions()}
            reveal={showMenu()}
            onFocusChange={(f) => menuFocused.set(f)}
          />
        </View>
      </If>
    </View>
  );
}

export function Sidebar(props: {
  s: State;
  collapsed: () => boolean;
  sidebarRef?: (node: ViewRef | null) => void;
  projectSwitcher: JSX.Element;
  branchesTrigger: JSX.Element;
  themeControl: JSX.Element;
  settingsControl: JSX.Element;
  /** 远端同步按钮组，位于「概览」上方并独占一行，随侧栏折叠收起。 */
  remoteSync?: JSX.Element;
  overviewTabRef?: (node: ViewRef | null) => void;
}) {
  const s = props.s;
  const collapsed = () => props.collapsed();
  const tabRefs = new Map<WorkspaceTab, ViewRef>();
  const rowHeight = () => scalePx(NAV_ROW_HEIGHT);
  const togglePlaySeq = signal(0);

  const primaryEntries: readonly NavEntry[] = [
    {
      key: "overview",
      id: "tabOverview",
      label: "概览",
      icon: "home",
      shortcut: shortcutLabel("tabOverview"),
      disabled: () => false,
    },
  ];

  const repoEntries: readonly NavEntry[] = [
    {
      key: "changes",
      id: "tabChanges",
      label: "改动",
      icon: "diff",
      shortcut: shortcutLabel("tabChanges"),
      disabled: () => false,
      count: () => {
        if (!s.repo() || s.workspaceError()) return "";
        const n = s.overviewFiles().length;
        return n > 0 ? String(n) : "";
      },
    },
    {
      key: "history",
      id: "tabHistory",
      label: "历史",
      icon: "history",
      shortcut: shortcutLabel("tabHistory"),
      disabled: () => !s.capabilities.history,
    },
    {
      key: "worktrees",
      id: "tabWorktrees",
      label: "工作树",
      icon: "worktree",
      shortcut: shortcutLabel("tabWorktrees"),
      disabled: () => !s.capabilities.worktreeManage,
      count: () => {
        const n = s.worktreeState.items().length;
        return n > 0 ? String(n) : "";
      },
    },
  ];

  const stashEntries: readonly NavEntry[] = [
    {
      key: "stash",
      id: "tabStash",
      label: "暂存箱",
      icon: "archive",
      shortcut: shortcutLabel("tabStash"),
      disabled: () => !s.capabilities.stash,
      count: () => {
        const n = s.stashState.count();
        return n > 0 ? String(n) : "";
      },
    },
  ];

  const allEntries: readonly NavEntry[] = [...primaryEntries, ...repoEntries, ...stashEntries];

  const sortedBranches = computed<LocalBranch[]>(() => {
    const items = s.overview()?.branches ?? [];
    if (items.length <= 1) return items;
    const current = items.filter((b) => b.isCurrent);
    const others = items.filter((b) => !b.isCurrent);
    return [...current, ...others];
  });
  const inlineBranches = computed(() => sortedBranches().slice(0, MAX_INLINE_BRANCHES));
  const hiddenBranchCount = computed(() => Math.max(0, sortedBranches().length - inlineBranches().length));
  const branchBlocked = computed(() => !!s.activeOperation()?.blocksBranchOps || !!s.workspaceError() || !s.repo());
  const branchBodyHeight = computed(() => {
    if (s.skeleton()) return 40;
    const rowsHeight = inlineBranches().length * (scalePx(30) + 1);
    const moreHeight = hiddenBranchCount() > 0 ? scalePx(28) : 0;
    return rowsHeight + moreHeight;
  });

  function handleTabKeyDown(e: { key: string }) {
    const enabled = allEntries.filter((entry) => !entry.disabled());
    const pos = enabled.findIndex((entry) => entry.key === s.tab());
    if (pos < 0 || enabled.length <= 1) return;
    let nextKey: WorkspaceTab | undefined;
    if (e.key === "ArrowDown") nextKey = enabled[(pos + 1) % enabled.length]!.key;
    else if (e.key === "ArrowUp") nextKey = enabled[(pos - 1 + enabled.length) % enabled.length]!.key;
    else if (e.key === "Home") nextKey = enabled[0]!.key;
    else if (e.key === "End") nextKey = enabled[enabled.length - 1]!.key;
    if (nextKey) {
      s.setTab(nextKey);
      tabRefs.get(nextKey)?.focus();
    }
  }

  function renderNavItem(entry: NavEntry) {
    const active = () => s.tab() === entry.key;
    const disabled = () => entry.disabled();
    const playSeq = signal(0);
    const triggerJelly = () => {
      if (!disabled()) playSeq.update((n) => n + 1);
    };
    const countText = () => entry.count?.() ?? "";
    const tipText = () => {
      const base = `${entry.label}（${entry.shortcut}）`;
      const cnt = countText();
      return cnt ? `${entry.label} · ${cnt}（${entry.shortcut}）` : base;
    };

    const showCollapsedChangesDot = () => entry.key === "changes" && !!countText();

    return (
      <View
        onMouseEnter={triggerJelly}
        style={{ position: "relative", marginBottom: NAV_ROW_GAP }}
      >
        <FocusableRow
          id={entry.id}
          controlRef={(node) => {
            if (node) tabRefs.set(entry.key, node);
            else tabRefs.delete(entry.key);
            if (entry.key === "overview") props.overviewTabRef?.(node);
          }}
          role="tab"
          focusable={!disabled()}
          disabled={disabled()}
          selected={active()}
          accessibilityLabel={countText() ? `${entry.label} ${countText()}` : entry.label}
          tooltip={collapsed() ? tipText() : `${entry.label}（${entry.shortcut}）`}
          onPress={() => {
            if (!disabled()) {
              triggerJelly();
              s.setTab(entry.key);
            }
          }}
          style={{
            ...row,
            height: rowHeight(),
            paddingLeft: 9.5,
            paddingRight: 8,
            justifyContent: "flex-start",
            gap: 9,
            overflow: "hidden",
            borderRadius: dim.radius + 1,
            borderCurve: "continuous",
            backgroundColor: active() ? c().sideSelected : "transparent",
            opacity: disabled() ? 0.45 : 1,
            ...interactionTransition("selection", "background-color"),
          }}
          hoverStyle={disabled() ? undefined : { backgroundColor: active() ? c().sideSelected : c().sideHover }}
        >
          {/* 20×20 Aniterial 果冻彩色图标固定在侧栏中心纵轴（x = 15.5px），折叠/展开全程零横向跳动 */}
          <AniterialIcon name={entry.icon} size={20} playSeq={playSeq} />
          {/* 持久化标签与计数容器：仅通过透明度与宽度裁切过渡，避免子项增删打断原生布局动画 */}
          <View
            accessibilityElementsHidden={collapsed()}
            style={{
              ...row,
              ...fill,
              minWidth: 142,
              gap: 6,
              overflow: "hidden",
              pointerEvents: collapsed() ? "none" : "auto",
              ...sidebarFadeStyle(!collapsed()),
            }}
          >
            <Text
              style={{
                ...fill,
                ...textToken(active() ? "fileListSelected" : "navTab", active() ? c().ink : c().ink2),
                numberOfLines: 1,
              }}
            >
              {entry.label}
            </Text>
            <If when={!!countText()}>
              <FadeLabel value={countText()}>
                <Text
                  testID={`${entry.id}Count`}
                  style={{
                    ...textToken("caption", active() ? c().ink2 : c().sideSectionInk),
                    ...tabular,
                    minWidth: 26,
                    textAlign: "right",
                    numberOfLines: 1,
                  }}
                >
                  {countText()}
                </Text>
              </FadeLabel>
            </If>
          </View>
        </FocusableRow>
        {/* 折叠态右上角紧凑改动状态点：不遮挡图标主体 */}
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            top: 3,
            right: 5,
            width: 8,
            height: 8,
            borderRadius: 4,
            borderWidth: 1.5,
            borderColor: c().sideBg,
            backgroundColor: c().stModifiedBg,
            pointerEvents: "none",
            ...sidebarFadeStyle(collapsed() && showCollapsedChangesDot()),
          }}
        />
      </View>
    );
  }

  return (
    <View
      ref={props.sidebarRef}
      testID="appSidebar"
      style={{
        width: collapsed() ? dim.navSidebarCollapsed : dim.navSidebar,
        flexShrink: 0,
        height: "100%",
        overflow: "hidden",
        backgroundColor: c().sideBg,
        borderRightWidth: 1,
        borderColor: c().sideLine,
      }}
    >
      {/* 顶部标题栏区：与侧栏连续一体的浅灰底色（无底线切割），保留原生窗口拖拽 */}
      <TitleBarSurface
        style={{
          paddingHorizontal: 6,
          gap: 0,
          backgroundColor: c().sideBg,
          justifyContent: "flex-start",
          overflow: "hidden",
          flexShrink: 0,
        }}
      >
        <View style={{ ...row, ...fill, minWidth: 0, overflow: "hidden" }}>
          <View style={{ ...fill, minWidth: 0, overflow: "hidden" }}>
            {props.projectSwitcher}
          </View>
          <View
            accessibilityElementsHidden={collapsed()}
            style={{
              width: collapsed() ? 0 : 28,
              height: 28,
              marginLeft: collapsed() ? 0 : 2,
              overflow: "hidden",
              flexShrink: 0,
              pointerEvents: collapsed() ? "none" : "auto",
              ...sidebarFadeStyle(!collapsed()),
            }}
          >
            <Btn
              id={collapsed() ? "sideToggleCollapseHidden" : "sideToggle"}
              tip={`折叠侧栏（${shortcutLabel("toggleSidebar")}）`}
              accessibilityLabel="折叠侧栏"
              expanded={!collapsed()}
              focusable={!collapsed()}
              accessibilityElementsHidden={collapsed()}
              density="md"
              onMouseEnter={() => togglePlaySeq.update((n) => n + 1)}
              style={{
                width: 28,
                height: 28,
                minHeight: 28,
                paddingHorizontal: 0,
                borderRadius: dim.radius,
                borderWidth: 0,
                backgroundColor: "transparent",
              }}
              hoverStyle={{ backgroundColor: c().sideHover }}
              onPress={() => {
                togglePlaySeq.update((n) => n + 1);
                s.toggleSidebar();
              }}
            >
              <AniterialIcon name="sidebar" size={17} playSeq={togglePlaySeq} />
            </Btn>
          </View>
        </View>
      </TitleBarSurface>

      {/* 折叠态持久化展开按钮槽：通过高度 0 <-> 32 平滑滑出，避免子项增删打断侧栏整体动画 */}
      <View
        accessibilityElementsHidden={!collapsed()}
        style={{
          height: collapsed() ? 32 : 0,
          marginBottom: collapsed() ? 4 : 0,
          paddingHorizontal: 6,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          flexShrink: 0,
          pointerEvents: collapsed() ? "auto" : "none",
          ...sidebarFadeStyle(collapsed()),
        }}
      >
        <Btn
          id={collapsed() ? "sideToggle" : "sideToggleExpandHidden"}
          tip={`展开侧栏（${shortcutLabel("toggleSidebar")}）`}
          accessibilityLabel="展开侧栏"
          expanded={false}
          focusable={collapsed()}
          accessibilityElementsHidden={!collapsed()}
          density="md"
          onMouseEnter={() => togglePlaySeq.update((n) => n + 1)}
          style={{
            width: 39,
            height: 28,
            minHeight: 28,
            paddingHorizontal: 0,
            borderRadius: dim.radius,
            borderWidth: 0,
            backgroundColor: "transparent",
          }}
          hoverStyle={{ backgroundColor: c().sideHover }}
          onPress={() => {
            togglePlaySeq.update((n) => n + 1);
            s.toggleSidebar();
          }}
        >
          <AniterialIcon name="sidebar" size={17} playSeq={togglePlaySeq} />
        </Btn>
      </View>

      {/* 中部可滚动导航 + 本地分支 + 独立暂存区（所有 tab 共享同一 tablist 语义容器） */}
      <Scroll
        style={{ ...fill, paddingHorizontal: 6, paddingTop: 6, paddingBottom: 12 }}
        smoothWheel
      >
        {/* 远端同步按钮组：置于「概览」上方并拉开间隔，折叠时高度收为 0 并淡出。 */}
        <View
          role="group"
          accessibilityLabel="远端同步"
          accessibilityElementsHidden={collapsed()}
          importantForAccessibility={collapsed() ? "no-hide-descendants" : "auto"}
          style={{
            height: collapsed() ? 0 : undefined,
            marginTop: collapsed() ? 0 : 2,
            marginBottom: collapsed() ? 0 : 12,
            overflow: "hidden",
            flexShrink: 0,
            pointerEvents: collapsed() ? "none" : "auto",
            ...sidebarFadeStyle(!collapsed()),
          }}
        >
          {props.remoteSync}
        </View>
        <View
          testID="tabs"
          role="tablist"
          accessibilityLabel="主导航"
          onKeyDown={handleTabKeyDown}
        >
          {primaryEntries.map(renderNavItem)}
          <SidebarSectionHeader title="仓库" collapsed={collapsed} />
          {repoEntries.map(renderNavItem)}

          {/* 本地分支区：触发器与列表均为持久子节点，折叠/展开同步滑移无闪烁 */}
          <If when={!!s.repo() && !s.workspaceError()}>
            <View role="group" accessibilityLabel="本地分支" style={{ position: "relative" }}>
              <SidebarSectionHeader title="本地分支" collapsed={collapsed} />
              <View
                style={{
                  position: "absolute",
                  top: collapsed() ? 25 : 16,
                  left: collapsed() ? 0 : 165,
                  zIndex: 2,
                }}
              >
                {props.branchesTrigger}
              </View>
              <View
                style={{
                  height: collapsed() ? rowHeight() : branchBodyHeight(),
                  overflow: "hidden",
                }}
              >
                <View
                  accessibilityElementsHidden={collapsed()}
                  importantForAccessibility={collapsed() ? "no-hide-descendants" : "auto"}
                  style={{
                    minWidth: 191,
                    pointerEvents: collapsed() ? "none" : "auto",
                    ...sidebarFadeStyle(!collapsed()),
                  }}
                >
                  <If
                    when={!s.skeleton()}
                    else={
                      <View style={{ gap: 4, paddingHorizontal: 10, paddingVertical: 4 }}>
                        <View style={{ height: 14, width: "68%", borderRadius: 4, backgroundColor: c().skeleton }} />
                        <View style={{ height: 14, width: "52%", borderRadius: 4, backgroundColor: c().skeletonAlt }} />
                      </View>
                    }
                  >
                    <View>
                      <Each of={inlineBranches()} key={(item) => item.name}>
                        {(item, idx) => (
                          <SidebarBranchRow
                            s={s}
                            branch={item}
                            dotIndex={() => Math.max(0, idx() - 1)}
                            branchBlocked={branchBlocked}
                            collapsed={collapsed}
                          />
                        )}
                      </Each>
                      <If when={hiddenBranchCount() > 0}>
                        <FocusableRow
                          id="sideMoreBranches"
                          role="button"
                          focusable={!collapsed()}
                          accessibilityLabel={`查看全部 ${sortedBranches().length} 个分支`}
                          onPress={() => s.popup.set(s.popup() === "branches" ? "" : "branches")}
                          style={{
                            ...row,
                            height: scalePx(28),
                            paddingLeft: 10,
                            paddingRight: 8,
                            borderRadius: dim.radius,
                            gap: 9,
                            ...interactionTransition("hover", "background-color"),
                          }}
                          hoverStyle={{ backgroundColor: c().sideHover }}
                        >
                          <View style={{ width: 20, alignItems: "center" }}>
                            <Icon name="more" size={13} color={c().ink3} />
                          </View>
                          <Text style={textToken("caption", c().sideSectionInk)}>
                            {`全部 ${sortedBranches().length} 个分支…`}
                          </Text>
                        </FocusableRow>
                      </If>
                    </View>
                  </If>
                </View>
              </View>
            </View>
          </If>

          {/* 暂存区独立分组 */}
          <SidebarSectionHeader title="暂存区" collapsed={collapsed} />
          {stashEntries.map(renderNavItem)}
        </View>
      </Scroll>

      {/* 底部工具区：持久化三控件，折叠/展开平滑过渡不触发子树卸载 */}
      <View
        style={{
          borderTopWidth: 1,
          borderColor: c().sideLine,
          paddingHorizontal: 6,
          paddingVertical: 10,
          overflow: "hidden",
          flexShrink: 0,
        }}
      >
        <View
          style={{
            flexDirection: collapsed() ? "column" : "row",
            alignItems: "center",
            justifyContent: collapsed() ? "center" : "space-between",
            gap: collapsed() ? 0 : 6,
          }}
        >
          <View
            accessibilityElementsHidden={collapsed()}
            style={{
              height: collapsed() ? 0 : 28,
              width: collapsed() ? 0 : 72,
              overflow: "hidden",
              pointerEvents: collapsed() ? "none" : "auto",
              ...sidebarFadeStyle(!collapsed()),
            }}
          >
            <View style={{ width: 72, flexShrink: 0, alignItems: "flex-start" }}>
              <Btn
                id="refresh"
                icon="refresh"
                label="刷新"
                tip={`刷新当前工作树（${shortcutLabel("refresh")}）`}
                busy={s.refreshing()}
                disabled={!s.repo() || !!s.busy() || s.loading() || s.refreshing()}
                focusable={!collapsed()}
                accessibilityElementsHidden={collapsed()}
                density="sm"
                size={12}
                style={{
                  paddingHorizontal: 8,
                  gap: 5,
                  borderRadius: dim.radius,
                }}
                onPress={() => void s.refresh()}
              />
            </View>
          </View>
          <View
            style={{
              flexDirection: collapsed() ? "column" : "row",
              alignItems: "center",
              gap: 4,
            }}
          >
            {props.themeControl}
            {props.settingsControl}
          </View>
        </View>
      </View>
    </View>
  );
}
