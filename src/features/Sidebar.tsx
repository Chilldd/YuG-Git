import { computed, signal, Scroll, Text, View, type JSX, type ViewRef } from "nsh";
import type { LocalBranch } from "../contracts/git";
import { shortcutLabel } from "../design/shortcuts";
import {
  dim,
  fill,
  palette as c,
  row,
  scalePx,
  scaledDim,
  tabular,
  textToken,
} from "../design/theme";
import {
  AheadBehindBadge,
  Btn,
  FocusableRow,
  Icon,
  RowActionMenu,
  TitleBarSurface,
  type RowActionItem,
} from "../ui/controls";
import type { IconName } from "../ui/icons";
import { FadeLabel, interactionTransition } from "../ui/motion";
import type { State, WorkspaceTab } from "../app/state";

const MAX_INLINE_BRANCHES = 6;
const NAV_ROW_HEIGHT = 30;
const NAV_ROW_GAP = 2;

interface NavEntry {
  key: WorkspaceTab;
  id: string;
  label: string;
  icon: IconName;
  tileBg: () => string;
  shortcut: string;
  disabled: () => boolean;
  count?: () => string;
  isNeeds?: boolean;
}

function branchDotColor(index: number): string {
  const t = c();
  const colors = [t.branchDot1, t.branchDot2, t.branchDot3, t.branchDot4, t.branchDot5];
  return colors[index % colors.length]!;
}

function SidebarSectionHeader(p: {
  title: string;
  collapsed: boolean;
  action?: JSX.Element | null;
}) {
  if (p.collapsed) {
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          height: 1,
          backgroundColor: c().sideLine,
          marginVertical: 8,
          marginHorizontal: 6,
        }}
      />
    );
  }
  return (
    <View
      style={{
        ...row,
        height: 20,
        marginTop: 14,
        marginBottom: 4,
        paddingHorizontal: 8,
        gap: 6,
      }}
    >
      <Text style={{ ...fill, ...textToken("navSection", c().ink3), numberOfLines: 1 }}>
        {p.title}
      </Text>
      {p.action ?? null}
    </View>
  );
}

function SidebarBranchRow(p: {
  s: State;
  branch: () => LocalBranch;
  dotIndex: () => number;
  branchBlocked: () => boolean;
}) {
  const s = p.s;
  const b = p.branch;
  const hovered = signal(false);
  const menuFocused = signal(false);
  const isCurrent = () => b().isCurrent;
  const ab = () => b().upstream?.aheadBehind ?? null;
  const showMenu = () => !isCurrent() && s.capabilities.branchWrite && (hovered() || menuFocused());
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
        label: "删除分支",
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
      style={{
        ...row,
        height: scalePx(30),
        marginBottom: 1,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        paddingLeft: 8,
        paddingRight: 4,
        gap: 6,
        backgroundColor: isCurrent() ? c().sideSelected : "transparent",
        ...interactionTransition("selection", "background-color"),
      }}
      hoverStyle={{ backgroundColor: isCurrent() ? c().sideSelected : c().sideHover }}
    >
      <FocusableRow
        id={`sideBranch-${b().name}`}
        role="button"
        focusable={!p.branchBlocked()}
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
          gap: 8,
          opacity: p.branchBlocked() && !isCurrent() ? 0.5 : 1,
        }}
      >
        {/* 与主导航 20px 瓷砖同槽居中对齐，使全部文字左缘成一条直线 */}
        <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <View
            style={{
              width: isCurrent() ? 12 : 6,
              height: isCurrent() ? 12 : 6,
              borderRadius: 6,
              backgroundColor: isCurrent() ? c().branchCurrentRing : "transparent",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: isCurrent() ? c().ink : branchDotColor(p.dotIndex()),
              }}
            />
          </View>
        </View>
        <Text
          style={{
            ...fill,
            ...textToken(isCurrent() ? "fileListSelected" : "fileList", isCurrent() ? c().ink : c().ink2),
            fontWeight: isCurrent() ? 600 : 500,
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
      <If when={showMenu()}>
        <RowActionMenu
          id={`sideBranchMenu-${b().name}`}
          popup={s.popup}
          accessibilityLabel={`分支 ${b().name} 操作`}
          items={actions()}
          onFocusChange={(f) => menuFocused.set(f)}
        />
      </If>
    </View>
  );
}

export function Sidebar(props: {
  s: State;
  collapsed: () => boolean;
  projectSwitcher: JSX.Element;
  branchesTrigger: JSX.Element;
  themeControl: JSX.Element;
  settingsControl: JSX.Element;
  overviewTabRef?: (node: ViewRef | null) => void;
}) {
  const s = props.s;
  const collapsed = () => props.collapsed();
  const tabRefs = new Map<WorkspaceTab, ViewRef>();
  const rowHeight = () => scalePx(NAV_ROW_HEIGHT);

  const primaryEntries: readonly NavEntry[] = [
    {
      key: "overview",
      id: "tabOverview",
      label: "概览",
      icon: "home",
      tileBg: () => c().tileOverview,
      shortcut: shortcutLabel("tabOverview"),
      disabled: () => false,
      isNeeds: true,
    },
  ];

  const repoEntries: readonly NavEntry[] = [
    {
      key: "changes",
      id: "tabChanges",
      label: "改动",
      icon: "changes",
      tileBg: () => c().tileChanges,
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
      tileBg: () => c().tileHistory,
      shortcut: shortcutLabel("tabHistory"),
      disabled: () => !s.capabilities.history,
    },
    {
      key: "worktrees",
      id: "tabWorktrees",
      label: "工作树",
      icon: "worktree",
      tileBg: () => c().tileWorktree,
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
      icon: "stash",
      tileBg: () => c().tileStash,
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
    const countText = () => entry.count?.() ?? "";
    const needs = () => (entry.isNeeds ? s.needsCount() : 0);
    const showNeedsBadge = () => entry.isNeeds && !!s.repo() && !s.workspaceError() && !s.skeleton() && needs() > 0;
    const showCleanCheck = () => entry.isNeeds && !!s.repo() && !s.workspaceError() && !s.skeleton() && needs() === 0 && !!s.overview();
    const tipText = () => {
      const base = `${entry.label}（${entry.shortcut}）`;
      if (entry.isNeeds && s.overview()) {
        return needs() > 0 ? `${entry.label} · ${needs()} 处待处理（${entry.shortcut}）` : `${entry.label} · 状态良好（${entry.shortcut}）`;
      }
      const cnt = countText();
      return cnt ? `${entry.label} · ${cnt}（${entry.shortcut}）` : base;
    };

    return (
      <View style={{ position: "relative", marginBottom: NAV_ROW_GAP }}>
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
          accessibilityLabel={
            entry.isNeeds && needs() > 0
              ? `${entry.label} ${needs()} 处待处理`
              : countText()
                ? `${entry.label} ${countText()}`
                : entry.label
          }
          tooltip={collapsed() ? tipText() : `${entry.label}（${entry.shortcut}）`}
          onPress={() => {
            if (!disabled()) s.setTab(entry.key);
          }}
          style={{
            ...row,
            height: rowHeight(),
            paddingHorizontal: collapsed() ? 0 : 8,
            justifyContent: collapsed() ? "center" : "flex-start",
            gap: collapsed() ? 0 : 8,
            borderRadius: dim.radius,
            borderCurve: "continuous",
            backgroundColor: active() ? c().sideSelected : "transparent",
            opacity: disabled() ? 0.45 : 1,
            ...interactionTransition("selection", "background-color"),
          }}
          hoverStyle={disabled() ? undefined : { backgroundColor: active() ? c().sideSelected : c().sideHover }}
        >
          {/* 20×20 彩色圆角图标瓷砖，与原型风格一致 */}
          <View
            style={{
              width: 20,
              height: 20,
              borderRadius: 6,
              borderCurve: "continuous",
              backgroundColor: entry.tileBg(),
              boxShadow: c().surfaceShadow,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Icon
              name={entry.icon}
              size={11.5}
              color={c().tileIconInk}
            />
          </View>
          <If when={!collapsed()}>
            <Text
              style={{
                ...fill,
                ...textToken(active() ? "fileListSelected" : "navTab", active() ? c().ink : c().ink2),
                fontWeight: active() ? 600 : 500,
                numberOfLines: 1,
              }}
            >
              {entry.label}
            </Text>
          </If>
          <If when={!collapsed() && showNeedsBadge()}>
            <FadeLabel value={String(needs())}>
              <View
                testID="needsBadge"
                style={{
                  minWidth: 18,
                  height: 18,
                  paddingHorizontal: 5,
                  borderRadius: 9,
                  backgroundColor: c().badgeNeedsBg,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{
                    ...textToken("shortcut", c().badgeNeedsInk),
                    fontSize: 11,
                    fontWeight: 600,
                    numberOfLines: 1,
                  }}
                >
                  {String(needs())}
                </Text>
              </View>
            </FadeLabel>
          </If>
          <If when={!collapsed() && showCleanCheck()}>
            <View
              testID="needsBadgeOk"
              style={{
                width: 18,
                height: 18,
                borderRadius: 9,
                backgroundColor: c().successBg,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Icon name="check" size={10} color={c().successInk} />
            </View>
          </If>
          <If when={!collapsed() && !!countText()}>
            <FadeLabel value={countText()}>
              <Text
                testID={`${entry.id}Count`}
                style={{
                  ...textToken("caption", active() ? c().ink2 : c().ink3),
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
        </FocusableRow>
        {/* 折叠态右上角小角标 */}
        <If when={collapsed() && (showNeedsBadge() || (entry.key === "changes" && !!countText()))}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              position: "absolute",
              top: 2,
              right: 2,
              minWidth: 14,
              height: 14,
              paddingHorizontal: 3,
              borderRadius: 7,
              backgroundColor: showNeedsBadge() ? c().badgeNeedsBg : c().pillBg,
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none",
            }}
          >
            <Text
              style={{
                ...textToken("shortcut", showNeedsBadge() ? c().badgeNeedsInk : c().ink),
                fontSize: 9,
                fontWeight: 600,
                numberOfLines: 1,
              }}
            >
              {showNeedsBadge() ? String(needs()) : countText()}
            </Text>
          </View>
        </If>
      </View>
    );
  }

  return (
    <View
      testID="appSidebar"
      style={{
        width: collapsed() ? dim.navSidebarCollapsed : dim.navSidebar,
        flexShrink: 0,
        height: "100%",
        backgroundColor: c().sideBg,
        borderRightWidth: 1,
        borderColor: c().sideLine,
      }}
    >
      {/* 顶部标题栏区：项目切换 + 折叠侧栏按钮，保留原生窗口拖拽 */}
      <TitleBarSurface
        style={{
          height: scaledDim.bar(),
          paddingHorizontal: collapsed() ? 6 : 10,
          gap: 4,
          backgroundColor: c().sideBg,
          justifyContent: collapsed() ? "center" : "space-between",
          flexShrink: 0,
        }}
      >
        <View style={{ ...row, ...fill, gap: 4, justifyContent: collapsed() ? "center" : "flex-start" }}>
          <View style={collapsed() ? { flexShrink: 0 } : { ...fill, minWidth: 0 }}>
            {props.projectSwitcher}
          </View>
          <If when={!collapsed()}>
            <Btn
              id="sideToggle"
              icon="sidebar"
              tip={`折叠侧栏（${shortcutLabel("toggleSidebar")}）`}
              accessibilityLabel="折叠侧栏"
              expanded={!collapsed()}
              density="sm"
              style={{
                width: 26,
                height: 26,
                minHeight: 26,
                paddingHorizontal: 0,
                borderRadius: dim.radius,
                borderWidth: 0,
                backgroundColor: "transparent",
              }}
              hoverStyle={{ backgroundColor: c().sideHover }}
              onPress={s.toggleSidebar}
            />
          </If>
        </View>
      </TitleBarSurface>

      {/* 折叠态独立展开按钮行 */}
      <If when={collapsed()}>
        <View style={{ alignItems: "center", paddingHorizontal: 8, paddingBottom: 6 }}>
          <Btn
            id="sideToggle"
            icon="sidebar"
            tip={`展开侧栏（${shortcutLabel("toggleSidebar")}）`}
            accessibilityLabel="展开侧栏"
            expanded={false}
            density="sm"
            style={{
              width: 34,
              height: 26,
              minHeight: 26,
              paddingHorizontal: 0,
              borderRadius: dim.radius,
              borderWidth: 0,
              backgroundColor: "transparent",
            }}
            hoverStyle={{ backgroundColor: c().sideHover }}
            onPress={s.toggleSidebar}
          />
        </View>
      </If>

      {/* 中部可滚动导航 + 本地分支 */}
      <Scroll
        style={{ ...fill, paddingHorizontal: collapsed() ? 8 : 10, paddingTop: 4, paddingBottom: 8 }}
        smoothWheel
      >
        <View
          testID="tabs"
          role="tablist"
          accessibilityLabel="主导航"
          onKeyDown={handleTabKeyDown}
        >
          {primaryEntries.map(renderNavItem)}
          <SidebarSectionHeader title="仓库" collapsed={collapsed()} />
          {repoEntries.map(renderNavItem)}
        </View>

        {/* 本地分支区 */}
        <If when={!!s.repo() && !s.workspaceError()}>
          <SidebarSectionHeader
            title="本地分支"
            collapsed={collapsed()}
            action={
              !collapsed() ? (
                <View style={{ flexShrink: 0 }}>{props.branchesTrigger}</View>
              ) : null
            }
          />
          <If
            when={!collapsed()}
            else={
              <View style={{ alignItems: "center", paddingTop: 2 }}>
                {props.branchesTrigger}
              </View>
            }
          >
            <If when={!s.skeleton()} else={
              <View style={{ gap: 4, paddingHorizontal: 8, paddingVertical: 4 }}>
                <View style={{ height: 14, width: "68%", borderRadius: 4, backgroundColor: c().skeleton }} />
                <View style={{ height: 14, width: "52%", borderRadius: 4, backgroundColor: c().skeletonAlt }} />
              </View>
            }>
              <View>
                <Each of={inlineBranches()} key={(item) => item.name}>
                  {(item, idx) => (
                    <SidebarBranchRow
                      s={s}
                      branch={item}
                      dotIndex={() => Math.max(0, idx() - 1)}
                      branchBlocked={branchBlocked}
                    />
                  )}
                </Each>
                <If when={hiddenBranchCount() > 0}>
                  <FocusableRow
                    id="sideMoreBranches"
                    role="button"
                    focusable
                    accessibilityLabel={`查看全部 ${sortedBranches().length} 个分支`}
                    onPress={() => s.popup.set(s.popup() === "branches" ? "" : "branches")}
                    style={{
                      ...row,
                      height: scalePx(28),
                      paddingHorizontal: 8,
                      borderRadius: dim.radius,
                      gap: 8,
                      ...interactionTransition("hover", "background-color"),
                    }}
                    hoverStyle={{ backgroundColor: c().sideHover }}
                  >
                    <View style={{ width: 20, alignItems: "center" }}>
                      <Icon name="more" size={13} color={c().ink3} />
                    </View>
                    <Text style={textToken("caption", c().ink3)}>
                      {`全部 ${sortedBranches().length} 个分支…`}
                    </Text>
                  </FocusableRow>
                </If>
              </View>
            </If>
          </If>
        </If>

        {/* 暂存区独立分组（与原型四段侧栏结构一致） */}
        <View onKeyDown={handleTabKeyDown}>
          <SidebarSectionHeader title="暂存区" collapsed={collapsed()} />
          {stashEntries.map(renderNavItem)}
        </View>
      </Scroll>

      {/* 底部工具区：极简高效（刷新 / 主题 / 设置） */}
      <View
        style={{
          borderTopWidth: 1,
          borderColor: c().sideLine,
          paddingHorizontal: collapsed() ? 8 : 10,
          paddingVertical: 7,
          flexShrink: 0,
        }}
      >
        <View
          style={{
            flexDirection: collapsed() ? "column" : "row",
            alignItems: "center",
            justifyContent: collapsed() ? "center" : "space-between",
            gap: 6,
          }}
        >
          <If when={!collapsed()}>
            <Btn
              id="refresh"
              icon="refresh"
              label="刷新"
              tip={`刷新当前工作树（${shortcutLabel("refresh")}）`}
              busy={s.refreshing()}
              disabled={!s.repo() || !!s.busy() || s.loading() || s.refreshing()}
              density="sm"
              size={12}
              style={{
                paddingHorizontal: 8,
                gap: 5,
                borderRadius: dim.radius,
              }}
              onPress={() => void s.refresh()}
            />
          </If>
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
