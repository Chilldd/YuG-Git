import { animateNextLayout, delayedLoading, FadeLabel } from "../ui/motion";
import { cleanup, computed, effect, keymap, lifecycle, signal, wakeCount, windowSize, Text, View, type JSX, type ViewRef } from "nsh";
import { Window } from "nsh/desktop";
import { type GitService } from "../contracts/git";
import { diffMetrics, dim, fill, palette as c, row, scalePx, scaledControlHeight, scaledDim, textScale, textToken, toolbarTokens } from "../design/theme";
import {
  Badge,
  Btn,
  DiffPaneSkeleton,
  FileListSkeleton,
  HistoryListSkeleton,
  Icon,
  OverviewSkeleton,
  PageHeader,
  PanelHeaderSkeleton,
  ResizablePanel,
  ResizablePanelGroup,
  SectionHeading,
  SkeletonGroup,
  WorktreeDetailSkeleton,
  WorktreeListSkeleton,
} from "../ui/controls";
import { OverviewFiles } from "../features/Files";
import { OverviewDetail, HistoryDetail } from "./DiffViews";
import { Sidebar } from "../features/Sidebar";
import { Overview } from "../features/Overview";
import { BranchesFlyout } from "../features/BranchesFlyout";
import { RepositoriesBar } from "../features/RepositoriesBar";
import { RemoteSyncControls } from "../features/RemoteSyncControls";
import { PreviewDialog } from "../features/PreviewDialog";
import { CommitPanel } from "../features/CommitPanel";
import { History } from "../features/History";
import { WorkspaceBannerSlot } from "./ShellBanners";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExternalToolsDialog } from "./ExternalToolsDialog";
import { CloneDialog } from "./CloneDialog";
import { EmptyRepoPanel, ErrorPanel, Footer, SidebarSettingsControl, SidebarThemeControl } from "./ShellChrome";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { shortcutBinding } from "../design/shortcuts";
import { StashView } from "../features/stash/StashView";
import { WorktreeList } from "../features/Worktrees";
import { WorktreeDetail } from "./WorktreeViews";
import { createState, type State } from "./state";

/** Optional in-window accessory sharing the mounted reader. No second data fetch. */
export type WorkspaceAccessory = (state: State) => JSX.Element;

function WorkspaceMain(props: { s: State; accessory?: WorkspaceAccessory }) {
  const s = props.s;
  const h = s.logState;
  const w = s.worktreeState;
  const reader = s.createPatchReader();
  const hasRepo = computed(() => !!s.repo());
  const hasInitError = computed(() => !!s.initError());
  const hasWorkspaceError = computed(() => !!s.workspaceError());
  const ready = computed(() => !!s.overview());
  const hasFiles = computed(() => s.overviewFiles().length > 0);
  const showCommitPanel = computed(() => ready() && (hasFiles() || s.commitGate.canAmend()));
  const animateGlobalSkeleton = delayedLoading(() => s.skeleton());
  const readerEstimatedWidth = computed(() =>
    Math.max(360, windowSize().width - (s.sidebarCollapsed() ? dim.navSidebarCollapsed : dim.navSidebar)),
  );
  const listScope = computed(() => `${s.settledRepo()}:${s.tab()}:${hasFiles() ? "1" : "0"}`);
  const fullCanvasState = computed(() => hasInitError() || !hasRepo() || hasWorkspaceError());

  let lastAxis = "";
  let lastTime = 0;

  return (
    <View
      testID="workspace"
      style={{ ...fill, backgroundColor: c().contentBg }}
      onTouchStartCapture={(e) => {
        if (fullCanvasState()) return;
        const axis =
          s.tab() === "changes" && Math.abs(e.locationX - s.left()) < 5
            ? "left"
            : s.history() && Math.abs(e.locationY - s.log()) < 5
              ? "log"
              : "";
        if (axis && axis === lastAxis && Date.now() - lastTime < 400) {
          s.save(axis === "left" ? { left: dim.left } : { log: dim.log });
          lastAxis = "";
        } else {
          lastAxis = axis;
          lastTime = Date.now();
        }
      }}
    >
      {props.accessory?.(s) ?? null}
      {fullCanvasState() ? (
        <View style={fill}>
          <PageHeader bordered={false}>
            <View style={fill} />
          </PageHeader>
          {hasInitError() ? (
            <ErrorPanel
              error={s.initError()!}
              retryLabel="重试初始化"
              onRetry={() => void s.bootstrap()}
            />
          ) : !hasRepo() ? (
            <EmptyRepoPanel s={s} />
          ) : (
            <ErrorPanel
              error={s.workspaceError()!}
              retryLabel="重新读取"
              onRetry={() => void s.load(s.repo())}
              onRelocate={
                s.workspaceError()!.kind === "repositoryUnavailable"
                  ? () => void s.pickAndRelocate(s.repo())
                  : undefined
              }
              onRemove={
                s.workspaceError()!.kind === "repositoryUnavailable"
                  ? () => s.requestRemoveRepository(s.repo())
                  : undefined
              }
            />
          )}
        </View>
      ) : s.skeleton() ? (
        s.overviewTab() ? (
          <OverviewSkeleton
            testID="overviewPaneSkeleton"
            label="正在读取仓库概览"
            animate={animateGlobalSkeleton()}
          />
        ) : s.tab() === "worktrees" ? (
          <View style={fill}>
            <PageHeader>
              <SectionHeading level={1} style={textToken("pageTitle", c().ink)}>
                工作树
              </SectionHeading>
              <View style={fill} />
            </PageHeader>
            <View style={{ ...fill, flexDirection: "row" }}>
              <View style={{ width: s.left(), borderRightWidth: 1, borderColor: c().line, flexShrink: 0 }}>
                <WorktreeListSkeleton animate={animateGlobalSkeleton()} />
              </View>
              <WorktreeDetailSkeleton
                animate={animateGlobalSkeleton()}
                label="正在读取工作树"
              />
            </View>
          </View>
        ) : s.history() ? (
          <SkeletonGroup
            testID="historyPaneSkeleton"
            label="正在读取提交历史"
            style={fill}
          >
            <View
              style={{
                height: s.log(),
                backgroundColor: c().historyBg,
                borderBottomWidth: 1,
                borderColor: c().lineSoft,
                flexShrink: 0,
              }}
            >
              <PanelHeaderSkeleton
                animate={animateGlobalSkeleton()}
                actionCount={1}
                paddingHorizontal={14}
              />
              <HistoryListSkeleton
                width={readerEstimatedWidth()}
                height={Math.max(0, s.log() - scaledDim.subbar())}
                animate={animateGlobalSkeleton()}
              />
            </View>
            <View style={{ ...fill, flexDirection: "row" }}>
              <View style={{ width: s.left(), borderRightWidth: 1, borderColor: c().line, flexShrink: 0 }}>
                <FileListSkeleton
                  tree={s.pref().historyTree}
                  selectable={false}
                  animate={animateGlobalSkeleton()}
                  paddingTop={6}
                  style={fill}
                />
              </View>
              <DiffPaneSkeleton
                split={s.pref().split}
                codeFontSize={s.codeFontSize()}
                animate={animateGlobalSkeleton()}
              />
            </View>
          </SkeletonGroup>
        ) : s.stashTab() ? (
          <StashView s={s} />
        ) : (
          <View testID="changesPaneSkeleton" style={fill}>
            <PageHeader>
              <SectionHeading level={1} style={textToken("pageTitle", c().ink)}>
                改动
              </SectionHeading>
              <View style={fill} />
            </PageHeader>
            <View style={{ ...fill, flexDirection: "row" }}>
              <View style={{ width: s.left(), borderRightWidth: 1, borderColor: c().line, flexShrink: 0 }}>
                <PanelHeaderSkeleton
                  title="改动文件"
                  titleRole="captionStrong"
                  showCounter
                  animate={animateGlobalSkeleton()}
                  actionCount={2}
                  compactActions
                  paddingHorizontal={10}
                  style={{ minHeight: scalePx(diffMetrics.headerMinHeight), paddingTop: 4, paddingBottom: 4 }}
                />
                <FileListSkeleton
                  tree={s.pref().tree}
                  selectable
                  animate={animateGlobalSkeleton()}
                  paddingTop={6}
                  style={fill}
                />
              </View>
              <DiffPaneSkeleton
                label="正在读取仓库状态"
                split={s.pref().split}
                codeFontSize={s.codeFontSize()}
                animate={animateGlobalSkeleton()}
              />
            </View>
          </View>
        )
      ) : s.overviewTab() ? (
        <Overview s={s} remoteSync={<RemoteSyncControls s={s} />} />
      ) : s.stashTab() ? (
        <StashView s={s} />
      ) : s.tab() === "worktrees" ? (
        <View testID="worktreesPage" style={fill}>
          <PageHeader testID="worktreesHeader">
            <View style={{ ...row, gap: 8, ...s.headerMotion }}>
              <SectionHeading level={1} style={textToken("pageTitle", c().ink)}>
                工作树
              </SectionHeading>
              <FadeLabel value={String(w.items().length)}>
                <Badge label={String(w.items().length)} mono />
              </FadeLabel>
            </View>
            <View style={fill} />
            <Btn
              id="refreshWorktrees"
              icon="refresh"
              tip="刷新工作树列表"
              framed
              busy={w.loading()}
              disabled={w.loading() || w.busy() || w.blocked()}
              density="md"
              style={{
                width: scaledControlHeight("md"),
                paddingHorizontal: 0,
                backgroundColor: c().secondaryBtnBg,
                borderColor: c().secondaryBtnBorder,
              }}
              onPress={() => void w.refresh()}
            />
            <Btn
              id="newWorktreeBtn"
              icon="plus"
              label="新建工作树"
              main
              disabled={w.busy() || w.blocked() || !s.repo()}
              density="md"
              style={{ paddingHorizontal: 11, gap: toolbarTokens.iconGap }}
              onPress={w.startCreate}
            />
          </PageHeader>
          <ResizablePanelGroup
            axis="horizontal"
            style={fill}
            handleStyle={{ backgroundColor: "transparent", width: 6 }}
            handleThumbClass="opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-150"
            handleThumbStyle={{ width: 2, height: "100%", borderRadius: 1, backgroundColor: c().accentBorder }}
            handleAccessibilityLabel="调整工作树列表宽度"
          >
            <ResizablePanel
              testID="sidebar"
              onLayout={(e) => s.measured.set(e.bounds.size.width)}
              size={Math.max(280, s.left())}
              minSize={240}
              maxSize={480}
              onResize={(e) => s.save({ left: e.size })}
              style={{
                backgroundColor: c().contentBg,
                borderRightWidth: 1,
                borderColor: c().line,
              }}
            >
              <WorktreeList s={s} hideHeader />
            </ResizablePanel>
            <ResizablePanel minSize={340}>
              <WorktreeDetail s={s} />
            </ResizablePanel>
          </ResizablePanelGroup>
        </View>
      ) : s.history() ? (
        <ResizablePanelGroup
          axis="vertical"
          style={fill}
          handleStyle={{ backgroundColor: "transparent", height: 6 }}
          handleThumbClass="opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-150"
          handleThumbStyle={{ width: "100%", height: 2, borderRadius: 1, backgroundColor: c().accentBorder }}
          handleAccessibilityLabel="调整历史列表高度"
        >
          <ResizablePanel
            testID="log"
            size={s.log()}
            minSize={150}
            maxSize={s.maxLog()}
            onResize={(e) => s.save({ log: e.size })}
          >
            <History s={s} h={h} />
          </ResizablePanel>
          <ResizablePanel minSize={180}>
            <HistoryDetail s={s} listScope={listScope()} />
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <View testID="changesPage" style={fill}>
          <PageHeader testID="changesHeader">
            <View style={{ ...row, gap: 8, minWidth: 0, flexShrink: 1, ...s.headerMotion }}>
              <If
                when={s.overviewFiles().length > 0}
                else={
                  <View style={{ ...row, gap: 6 }}>
                    <Icon name="check" size={13} color={c().successInk} />
                    <SectionHeading level={1} style={textToken("pageTitle", c().ink)}>
                      工作区干净
                    </SectionHeading>
                  </View>
                }
              >
                <SectionHeading level={1} style={textToken("pageTitle", c().ink)}>
                  改动
                </SectionHeading>
                <If when={!!s.overview()?.head.branch}>
                  <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1, flexShrink: 1 }}>
                    {s.overview()!.head.branch}
                  </Text>
                </If>
              </If>
            </View>
            <View style={fill} />
            <RemoteSyncControls s={s} />
          </PageHeader>
          <ResizablePanelGroup
            axis="horizontal"
            style={fill}
            handleStyle={{ backgroundColor: "transparent", width: 6 }}
            handleThumbClass="opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-150"
            handleThumbStyle={{ width: 2, height: "100%", borderRadius: 1, backgroundColor: c().accentBorder }}
            handleAccessibilityLabel="调整文件列表宽度"
          >
            <ResizablePanel
              testID="sidebar"
              onLayout={(e) => s.measured.set(e.bounds.size.width)}
              size={s.left()}
              minSize={s.minLeft()}
              maxSize={s.maxLeft()}
              onResize={(e) => s.save({ left: e.size })}
              style={{
                backgroundColor: c().contentBg,
                borderRightWidth: 1,
                borderColor: c().line,
              }}
            >
              <OverviewFiles
                s={s}
                items={s.overviewFiles()}
                active={s.activeOverviewFile()}
                select={(f) => s.selected.set(f.path)}
                scope={listScope()}
                footer={
                  <If when={showCommitPanel()}>
                    <CommitPanel s={s} />
                  </If>
                }
              />
            </ResizablePanel>
            <ResizablePanel minSize={340}>
              <OverviewDetail s={s} file={s.activeOverviewFile()} reader={reader} />
            </ResizablePanel>
          </ResizablePanelGroup>
        </View>
      )}
    </View>
  );
}

export function Shell(props: { service: GitService; accessory?: WorkspaceAccessory }) {
  const service = props.service;
  const s = createState(service);
  const focused = signal(true);
  const minimized = signal(false);
  let overviewTabNode: ViewRef | null = null;
  let sidebarRef: ViewRef | null = null;
  const currentWindowMode = computed(() => {
    const appState = lifecycle();
    return minimized() || appState === "background"
      ? "background"
      : focused() && appState === "active"
        ? "active"
        : "inactive";
  });

  let prevWindowMode = currentWindowMode();
  effect(() => {
    const nextMode = currentWindowMode();
    if (nextMode !== prevWindowMode) {
      prevWindowMode = nextMode;
      queueMicrotask(() => s.setWindowMode(nextMode));
    }
  });

  let lastWake = wakeCount();
  effect(() => {
    const nextWake = wakeCount();
    if (nextWake !== lastWake) {
      lastWake = nextWake;
      queueMicrotask(() => s.onSystemWake());
    }
  });

  const effectiveSidebarCollapsed = computed(
    () => s.sidebarCollapsed() || windowSize().width < 960 * textScale(),
  );

  // 侧栏折叠/展开原生平滑布局动画：仅锚定侧栏自身及其推移的右侧工作区，不干扰初始挂载。
  let prevCollapsed: boolean | undefined;
  effect(() => {
    const collapsed = effectiveSidebarCollapsed();
    if (prevCollapsed !== undefined && prevCollapsed !== collapsed && sidebarRef) {
      animateNextLayout({ target: sidebarRef, mode: "sidebar" });
    }
    prevCollapsed = collapsed;
  });

  const fullCanvasState = computed(() => !!s.initError() || !s.repo() || !!s.workspaceError());

  const canUseGlobalShortcut = () => !s.hasBlockingModal();

  cleanup(
    keymap.bind(
      {
        [shortcutBinding("tabOverview")]: () => {
          if (canUseGlobalShortcut()) s.setTab("overview");
        },
        [shortcutBinding("tabChanges")]: () => {
          if (canUseGlobalShortcut()) s.setTab("changes");
        },
        [shortcutBinding("tabHistory")]: () => {
          if (canUseGlobalShortcut() && s.capabilities.history) s.setTab("history");
        },
        [shortcutBinding("tabWorktrees")]: () => {
          if (canUseGlobalShortcut() && s.capabilities.worktreeManage) s.setTab("worktrees");
        },
        [shortcutBinding("tabStash")]: () => {
          if (canUseGlobalShortcut() && s.capabilities.stash) s.setTab("stash");
        },
        [shortcutBinding("toggleSidebar")]: () => {
          if (canUseGlobalShortcut()) s.toggleSidebar();
        },
        [shortcutBinding("openRepoSwitcher")]: () => {
          if (!canUseGlobalShortcut()) return;
          s.popup.set(s.popup() === "repos" ? "" : "repos");
        },
        [shortcutBinding("narrowSidebar")]: () => {
          if (canUseGlobalShortcut()) s.save({ left: Math.max(s.minLeft(), s.left() - 24) });
        },
        [shortcutBinding("widenSidebar")]: () => {
          if (canUseGlobalShortcut()) s.save({ left: Math.min(s.maxLeft(), s.left() + 24) });
        },
        [shortcutBinding("resetSidebar")]: () => {
          if (canUseGlobalShortcut()) {
            s.save(s.history() ? { left: dim.left, log: dim.log } : { left: dim.left });
          }
        },
        [shortcutBinding("refresh")]: () => {
          if (canUseGlobalShortcut() && s.repo() && !s.busy() && !s.loading() && !s.refreshing()) void s.refresh();
        },
        [shortcutBinding("branches")]: () => {
          if (canUseGlobalShortcut() && s.repo() && !s.activeOperation()?.blocksBranchOps) {
            s.popup.set(s.popup() === "branches" ? "" : "branches");
          }
        },
        [shortcutBinding("stash")]: () => {
          if (canUseGlobalShortcut() && s.capabilities.stash && s.repo()) {
            s.setTab("stash");
            s.stashFocusRequestSeq.update((n) => n + 1);
          }
        },
        [shortcutBinding("search")]: () => {
          if (!canUseGlobalShortcut() || fullCanvasState()) return;
          if (s.activeSearchTarget() === "diff") {
            s.diffSearchRequestSeq.update((n) => n + 1);
          } else if (s.tab() === "changes" || s.tab() === "history") {
            s.searchRequestSeq.update((n) => n + 1);
          }
        },
        [shortcutBinding("diffSplit")]: () => {
          if (canUseGlobalShortcut() && !fullCanvasState()) s.save({ split: !s.pref().split });
        },
        [shortcutBinding("diffWrap")]: () => {
          if (canUseGlobalShortcut() && !fullCanvasState()) s.save({ wrap: !s.pref().wrap });
        },
        [shortcutBinding("codeFontIncrease")]: () => {
          if (canUseGlobalShortcut()) s.adjustCodeFontSize(1);
        },
        [shortcutBinding("codeFontDecrease")]: () => {
          if (canUseGlobalShortcut()) s.adjustCodeFontSize(-1);
        },
        [shortcutBinding("codeFontReset")]: () => {
          if (canUseGlobalShortcut()) s.resetCodeFontSize();
        },
        [shortcutBinding("shortcuts")]: () => {
          if (s.shortcutsOpen() || !s.hasBlockingModal()) s.shortcutsOpen.set(!s.shortcutsOpen());
        },
      },
      { when: "notEditing" },
    ),
  );

  const windowTitle = computed(() => {
    const repo = s.currentRepo();
    if (!repo) return "yug-git";
    const name = s.displayName(repo);
    const head = s.overview()?.head;
    const headLabel =
      head?.kind === "branch" || head?.kind === "unborn"
        ? head.branch
        : head?.kind === "detached" && head.commit
          ? `HEAD@${head.commit.slice(0, 7)}`
          : "";
    const tabLabel =
      s.tab() === "overview"
        ? "概览"
        : s.tab() === "history"
          ? "历史"
          : s.tab() === "worktrees"
            ? "工作树"
            : s.tab() === "stash"
              ? "暂存箱"
              : "改动";
    return headLabel ? `${name} (${headLabel}) · ${tabLabel} — yug-git` : `${name} · ${tabLabel} — yug-git`;
  });

  return (
    <Window
      id="main"
      title={windowTitle()}
      titleBar={{ style: "hidden", height: scaledDim.bar() }}
      defaultSize={{ width: 1280, height: 800 }}
      minSize={{ width: 900, height: 540 }}
      restoreBounds
      onFocusChange={(e) => {
        focused.set(e.focused);
        if (e.focused) void s.refreshOnFocus();
      }}
      onModeChange={(e) => {
        minimized.set(e.minimized);
      }}
    >
      <View style={{ ...fill, backgroundColor: c().windowBg }}>
        <View style={{ ...fill, flexDirection: "row" }}>
          <Sidebar
            s={s}
            collapsed={effectiveSidebarCollapsed}
            sidebarRef={(el) => {
              sidebarRef = el ?? null;
            }}
            overviewTabRef={(node) => {
              overviewTabNode = node;
            }}
            projectSwitcher={<RepositoriesBar s={s} compact={effectiveSidebarCollapsed} />}
            branchesTrigger={<BranchesFlyout s={s} sidebarMode compact={effectiveSidebarCollapsed} />}
            themeControl={<SidebarThemeControl s={s} collapsed={effectiveSidebarCollapsed} />}
            settingsControl={<SidebarSettingsControl s={s} />}
          />
          <View style={{ ...fill, backgroundColor: c().contentBg }}>
            <WorkspaceBannerSlot s={s} fallbackFocus={() => overviewTabNode?.focus()} />
            <WorkspaceMain s={s} accessory={props.accessory} />
          </View>
        </View>
        <Footer s={s} />
        <PreviewDialog s={s} />
        <ShortcutsDialog s={s} />
        <ConfirmDialog s={s} />
        <ExternalToolsDialog s={s} />
        <CloneDialog s={s} />
      </View>
    </Window>
  );
}
