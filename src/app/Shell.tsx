import { FadeLabel, interactionTransition } from "../ui/motion";
import { cleanup, computed, effect, keymap, lifecycle, signal, wakeCount, Text, View, type JSX, type ViewRef } from "nsh";
import { ResizablePanelGroup, ResizablePanel, type ResizeHandleContext } from "../ui/controls";
import { Window } from "nsh/desktop";
import {
  pathOf,
  type GitService,
} from "../contracts/git";
import { dim, fill, font, palette as c, scaledDim, tabular } from "../design/theme";
import { Btn, Skeleton } from "../ui/controls";
import { Files, OverviewFiles } from "../features/Files";
import { OverviewDetail, HistoryDetail } from "./DiffViews";
import { TopBar } from "../features/Navigation";
import { BranchesFlyout } from "../features/BranchesFlyout";
import { RepositoriesBar } from "../features/RepositoriesBar";
import { RemoteSyncControls } from "../features/RemoteSyncControls";
import { PreviewDialog } from "../features/PreviewDialog";
import { CommitPanel } from "../features/CommitPanel";
import { History, SidebarCommitCard, SidebarHistoryDetailError } from "../features/History";
import { ReaderCorners } from "../ui/ReaderCorners";
import { WorkspaceBannerSlot } from "./ShellBanners";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExternalToolsDialog } from "./ExternalToolsDialog";
import { CloneDialog } from "./CloneDialog";
import { EmptyRepoPanel, ErrorPanel, Footer } from "./ShellChrome";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { shortcutBinding, shortcutLabel } from "../design/shortcuts";
import { StashDialog } from "../features/stash/StashDialog";
import { WorktreeList } from "../features/Worktrees";
import { WorktreeDetail } from "./WorktreeViews";
import { createState, type State } from "./state";

function SplitHandle(ctx: ResizeHandleContext) {
  const active = ctx.state === "pressed" || ctx.state === "dragging";
  const hovered = ctx.state === "hovered";
  const vertical = ctx.axis === "horizontal";
  const seamColor = active ? c().accent : hovered ? c().accentBorder : vertical ? "transparent" : c().lineStrong;
  const gripVisible = active || hovered;
  return (
    <View
      style={{
        position: "relative",
        width: vertical ? (active ? 2 : 1) : "100%",
        height: vertical ? "100%" : (active ? 2 : 1),
        backgroundColor: seamColor,
        alignItems: "center",
        justifyContent: "center",
        ...interactionTransition("press", "background-color"),
      }}
    >
      <View
        style={{
          position: "absolute",
          width: vertical ? 4 : 24,
          height: vertical ? 24 : 4,
          borderRadius: 2,
          backgroundColor: active ? c().accent : hovered ? c().accentBorder : c().controlBorder,
          opacity: gripVisible ? 0.9 : 0.48,
          pointerEvents: "none",
          ...interactionTransition("press", "opacity, background-color"),
        }}
      />
    </View>
  );
}

/** Optional in-window accessory sharing the mounted reader. No second data fetch. */
export type WorkspaceAccessory = (state: State) => JSX.Element;

function Workspace(props: { s: State; accessory?: WorkspaceAccessory }) {
  const s = props.s;
  const h = s.logState;
  const reader = s.createPatchReader();
  const hasRepo = computed(() => !!s.repo());
  const hasInitError = computed(() => !!s.initError());
  const hasWorkspaceError = computed(() => !!s.workspaceError());
  const ready = computed(() => !!s.overview());
  const hasFiles = computed(() => s.overviewFiles().length > 0);
  const view = () => (s.tab() === "worktrees" ? "w" : s.tab() === "history" ? "h" : "c");
  const hasStash = computed(() => s.stashState.count() > 0);
  const stashTrigger = s.capabilities.stash ? (
    <Btn
      id="stashTrigger"
      icon="stash"
      accessibilityLabel={hasStash() ? `暂存箱 ${s.stashState.count()}` : "打开暂存箱"}
      tip={`打开暂存箱（${shortcutLabel("stash")}）`}
      density="sm"
      style={{ paddingHorizontal: 6, gap: 4 }}
      onPress={s.stashState.openDialog}
    >
      <If when={hasStash()}>
        <FadeLabel value={String(s.stashState.count())}>
          <Text
            testID="stashCount"
            style={{ ...font(11, c().accent), ...tabular, lineHeight: 14, fontWeight: 600, numberOfLines: 1 }}
          >
            {String(s.stashState.count())}
          </Text>
        </FadeLabel>
      </If>
    </Btn>
  ) : null;
  const showCommitPanel = computed(() => ready() && (hasFiles() || s.commitGate.canAmend()));
  const listScope = computed(() => `${s.settledRepo()}:${view()}:${hasFiles() ? "1" : "0"}`);
  const historyCommit = () => h.info()?.commit.id;
  const fullCanvasState = computed(() => hasInitError() || !hasRepo() || hasWorkspaceError());
  cleanup(
    keymap.bind(
      {
        [shortcutBinding("narrowSidebar")]: () => s.save({ left: Math.max(s.minLeft(), s.left() - 24) }),
        [shortcutBinding("widenSidebar")]: () => s.save({ left: Math.min(s.maxLeft(), s.left() + 24) }),
        [shortcutBinding("resetSidebar")]: () => s.save(s.history() ? { left: dim.left, log: dim.log } : { left: dim.left }),
        [shortcutBinding("tabChanges")]: () => s.setTab("changes"),
        [shortcutBinding("tabHistory")]: () => {
          if (s.capabilities.history) s.setTab("history");
        },
        [shortcutBinding("tabWorktrees")]: () => {
          if (s.capabilities.worktreeManage) s.setTab("worktrees");
        },
        [shortcutBinding("refresh")]: () => {
          if (s.repo() && !s.busy() && !s.loading() && !s.refreshing()) void s.refresh();
        },
        [shortcutBinding("branches")]: () => {
          if (s.repo() && !s.activeOperation()?.blocksBranchOps) {
            s.popup.set(s.popup() === "branches" ? "" : "branches");
          }
        },
        [shortcutBinding("stash")]: () => {
          if (s.capabilities.stash && s.repo() && !s.activeOperation()) s.stashState.openDialog();
        },
        [shortcutBinding("search")]: () => {
          if (fullCanvasState()) return;
          if (s.activeSearchTarget() === "diff") {
            s.diffSearchRequestSeq.update((n) => n + 1);
          } else if (s.tab() === "changes" || s.tab() === "history") {
            s.searchRequestSeq.update((n) => n + 1);
          }
        },
        [shortcutBinding("diffSplit")]: () => {
          if (!fullCanvasState()) s.save({ split: !s.pref().split });
        },
        [shortcutBinding("diffWrap")]: () => {
          if (!fullCanvasState()) s.save({ wrap: !s.pref().wrap });
        },
        [shortcutBinding("shortcuts")]: () => s.shortcutsOpen.set(!s.shortcutsOpen()),
      },
      { when: "notEditing" },
    ),
  );
  let lastAxis = "";
  let lastTime = 0;

  return (
    <View
      testID="workspace"
      style={fill}
      onTouchStartCapture={(e) => {
        if (fullCanvasState()) return;
        const axis =
          Math.abs(e.locationX - s.left()) < 5
            ? "left"
            : s.history() && e.locationX > s.left() && Math.abs(e.locationY - s.log()) < 5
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
      ) : (
      <ResizablePanelGroup
        axis="horizontal"
        style={fill}
        renderHandle={SplitHandle}
        handleAccessibilityLabel="调整侧边栏宽度"
      >
        <ResizablePanel
          testID="sidebar"
          onLayout={(e) => s.measured.set(e.bounds.size.width)}
          size={s.left()}
          minSize={s.minLeft()}
          maxSize={s.maxLeft()}
          onResize={(e) => s.save({ left: e.size })}
          style={{ backgroundColor: c().windowBg }}
        >
          <View
            style={{
              ...fill,
              marginLeft: dim.readerInset,
              marginTop: 6,
              marginBottom: 6,
              backgroundColor: c().sidebarBg,
              borderRadius: dim.readerRadius,
              borderCurve: "continuous",
            }}
          >
            {s.skeleton() ? (
              <Skeleton />
            ) : s.tab() === "worktrees" ? (
              <WorktreeList s={s} />
            ) : s.history() ? (
              h.detailError() ? (
                <SidebarHistoryDetailError
                  s={s}
                  error={h.detailError()!}
                  footer={
                    <If when={ready()}>
                      <SidebarCommitCard s={s} />
                    </If>
                  }
                />
              ) : (
                <Files
                  s={s}
                  items={h.files()}
                  active={h.file()}
                  readOnly
                  loading={h.detailLoading()}
                  select={(f) => h.path.set(pathOf(f))}
                  scope={listScope()}
                  revision={historyCommit()}
                  footer={
                    <If when={ready()}>
                      <SidebarCommitCard s={s} />
                    </If>
                  }
                />
              )
            ) : (
              <OverviewFiles
                s={s}
                items={s.overviewFiles()}
                active={s.activeOverviewFile()}
                select={(f) => s.selected.set(f.path)}
                scope={listScope()}
                headerExtra={stashTrigger}
                footer={
                  <If when={showCommitPanel()}>
                    <CommitPanel s={s} />
                  </If>
                }
              />
            )}
          </View>
        </ResizablePanel>
        <ResizablePanel minSize={340}>
          <View
            testID="readerSurface"
            style={{
              ...fill,
              marginRight: dim.readerInset,
              marginLeft: dim.readerInset,
              marginVertical: 6,
              backgroundColor: c().contentBg,
              borderRadius: dim.readerRadius,
              borderCurve: "continuous",
            }}
          >
            {s.skeleton() ? (
              s.tab() === "worktrees" ? (
                <Skeleton worktree />
              ) : s.history() ? (
                <View testID="historyPaneSkeleton" style={fill}>
                  <View
                    style={{
                      height: s.log(),
                      backgroundColor: c().historyBg,
                      borderBottomWidth: 1,
                      borderColor: c().lineSoft,
                    }}
                  >
                    <Skeleton log />
                  </View>
                  <View style={{ ...fill, flexDirection: "row" }}>
                    <Skeleton code />
                    {s.pref().split ? <Skeleton code /> : null}
                  </View>
                </View>
              ) : (
                <View testID="changesPaneSkeleton" style={{ ...fill, flexDirection: "row" }}>
                  <Skeleton code />
                  {s.pref().split ? <Skeleton code /> : null}
                </View>
              )
            ) : s.tab() === "worktrees" ? (
              <WorktreeDetail s={s} />
            ) : s.history() ? (
              <ResizablePanelGroup
                  axis="vertical"
                  style={fill}
                  renderHandle={SplitHandle}
                  handleAccessibilityLabel="调整历史列表高度"
                >
                  <ResizablePanel
                    testID="log"
                    size={s.log()}
                    minSize={140}
                    maxSize={s.maxLog()}
                    onResize={(e) => s.save({ log: e.size })}
                  >
                    <History s={s} h={h} />
                  </ResizablePanel>
                  <ResizablePanel minSize={160}>
                    <HistoryDetail s={s} />
                  </ResizablePanel>
                </ResizablePanelGroup>
            ) : (
              <OverviewDetail s={s} file={s.activeOverviewFile()} reader={reader} />
            )}
            <ReaderCorners />
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
      )}
    </View>
  );
}

export function Shell(props: { service: GitService; accessory?: WorkspaceAccessory }) {
  const service = props.service;
  const s = createState(service);
  const focused = signal(true);
  const minimized = signal(false);
  const stripWidth = signal(0);
  let changesTab: ViewRef | null = null;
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
      s.tab() === "history" ? "历史" : s.tab() === "worktrees" ? "工作树" : "改动";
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
        <TopBar
          s={s}
          stripWidth={stripWidth}
          changesTabRef={(node) => {
            changesTab = node;
          }}
          branches={<BranchesFlyout s={s} stripWidth={stripWidth} />}
          repositories={<RepositoriesBar s={s} stripWidth={stripWidth} />}
          remoteSync={<RemoteSyncControls s={s} stripWidth={stripWidth} />}
        />
        <WorkspaceBannerSlot s={s} fallbackFocus={() => changesTab?.focus()} />
        <Workspace s={s} accessory={props.accessory} />
        <Footer s={s} />
        <PreviewDialog s={s} />
        <StashDialog s={s} />
        <ShortcutsDialog s={s} />
        <ConfirmDialog s={s} />
        <ExternalToolsDialog s={s} />
        <CloneDialog s={s} />
      </View>
    </Window>
  );
}
