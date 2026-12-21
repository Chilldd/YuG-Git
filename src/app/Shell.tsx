import { Motion } from "../ui/motion";
import { cleanup, computed, effect, keymap, lifecycle, signal, wakeCount, Text, View } from "nsh";
import { ResizablePanelGroup, ResizablePanel } from "nsh/base";
import { Window } from "nsh/desktop";
import {
  pathOf,
  type GitService,
} from "../contracts/git";
import { dim, fill, font, palette as c, tabular } from "../design/theme";
import { Btn, EmptyState, Skeleton } from "../ui/controls";
import { Files, OverviewFiles } from "../features/Files";
import { OverviewDetail, HistoryDetail } from "./DiffViews";
import { TopBar } from "../features/Navigation";
import { BranchesFlyout } from "../features/BranchesFlyout";
import { RepositoriesBar } from "../features/RepositoriesBar";
import { RemoteSyncControls } from "../features/RemoteSyncControls";
import { PreviewDialog } from "../features/PreviewDialog";
import { CommitPanel } from "../features/CommitPanel";
import { History, SidebarCommitCard, SidebarHistoryDetailError } from "../features/History";
import { WorkspaceBannerSlot } from "./ShellBanners";
import { ConfirmDialog } from "./ConfirmDialog";
import { EmptyRepoPanel, ErrorPanel, Footer } from "./ShellChrome";
import { StashDialog } from "../features/StashDialog";
import { WorktreeList } from "../features/Worktrees";
import { WorktreeDetail } from "./WorktreeViews";
import { createState, type State } from "./state";

function Workspace(props: { s: State }) {
  const s = props.s;
  const h = s.logState;
  const hasRepo = computed(() => !!s.repo());
  const hasInitError = computed(() => !!s.initError());
  const hasWorkspaceError = computed(() => !!s.workspaceError());
  const ready = computed(() => !!s.overview());
  const hasFiles = computed(() => s.overviewFiles().length > 0);
  const view = () => (s.tab() === "worktrees" ? "w" : s.tab() === "history" ? "h" : "c");
  const stashTrigger = s.capabilities.stash ? (
    <Btn
      id="stashTrigger"
      icon="stash"
      accessibilityLabel={s.stashState.count() > 0 ? `暂存箱 ${s.stashState.count()}` : "打开暂存箱"}
      tip="打开暂存箱 (Stash)"
      density="sm"
      style={{ paddingHorizontal: 6, gap: 4 }}
      onPress={s.stashState.openDialog}
    >
      {s.stashState.count() > 0 ? (
        <Text
          testID="stashCount"
          style={{ ...font(11, c().accent), ...tabular, lineHeight: 14, fontWeight: 600, numberOfLines: 1 }}
        >
          {String(s.stashState.count())}
        </Text>
      ) : null}
    </Btn>
  ) : null;
  const paneStatus = computed(() => {
    if (s.skeleton()) return "s";
    if (hasInitError()) return "init";
    if (!hasRepo()) return "emptyRepo";
    if (hasWorkspaceError()) return "err";
    return hasFiles() ? "files" : "clean";
  });
  const leftModeKey = computed(() => {
    const status = paneStatus();
    const mode = status === "s" ? "s" : status === "files" || status === "clean" ? "r" : "e";
    return `${view()}:${mode}`;
  });
  const rightPaneKey = computed(() => `${s.settledRepo()}:${view()}:${paneStatus()}`);
  const listScope = computed(() => `${s.settledRepo()}:${view()}:${hasFiles() ? "1" : "0"}`);
  const historyCommit = () => h.info()?.commit.id;
  const handle = () => ({ backgroundColor: c().line });
  cleanup(
    keymap.bind(
      {
        "alt+shift+[": () => s.save({ left: Math.max(s.minLeft(), s.left() - 24) }),
        "alt+shift+]": () => s.save({ left: Math.min(s.maxLeft(), s.left() + 24) }),
        "alt+shift+0": () => s.save(s.history() ? { left: dim.left, log: dim.log } : { left: dim.left }),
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
      <ResizablePanelGroup
        axis="horizontal"
        style={fill}
        handleStyle={handle()}
        handleThumbStyle={{ opacity: 0 }}
        handleAccessibilityLabel="调整侧边栏宽度"
      >
        <ResizablePanel
          testID="sidebar"
          onLayout={(e) => s.measured.set(e.bounds.size.width)}
          size={s.left()}
          minSize={s.minLeft()}
          maxSize={s.maxLeft()}
          onResize={(e) => s.save({ left: e.size })}
          style={{ backgroundColor: c().chrome }}
        >
          <Motion scene="pane" surface="chrome" value={leftModeKey()} direction={s.transitionDirection()} style={fill}>
            {s.skeleton() ? (
              <Skeleton />
            ) : hasInitError() || !hasRepo() || hasWorkspaceError() ? (
              <EmptyState
                divider={false}
                label={
                  hasInitError()
                    ? "设置初始化未完成"
                    : !hasRepo()
                      ? "尚未打开仓库"
                      : "工作树读取失败"
                }
                style={{ ...fill, padding: 24 }}
              />
            ) : s.tab() === "worktrees" ? (
              <WorktreeList s={s} />
            ) : s.history() ? (
              h.detailError() ? (
                <SidebarHistoryDetailError
                  s={s}
                  error={h.detailError()!}
                  footer={ready() ? <SidebarCommitCard s={s} /> : null}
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
                  footer={ready() ? <SidebarCommitCard s={s} /> : null}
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
                  ready() && (hasFiles() || s.commitGate.canAmend())
                    ? <CommitPanel s={s} />
                    : null
                }
              />
            )}
          </Motion>
        </ResizablePanel>
        <ResizablePanel minSize={340}>
          <Motion scene="pane" surface="canvas" value={rightPaneKey()} direction={s.transitionDirection()} style={fill}>
            {s.skeleton() ? (
              s.history() ? (
                <View testID="historyPaneSkeleton" style={fill}>
                  <View
                    style={{
                      height: s.log(),
                      backgroundColor: c().chrome,
                      borderBottomWidth: 1,
                      borderColor: c().line,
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
            ) : hasInitError() ? (
              <ErrorPanel
                error={s.initError()!}
                retryLabel="重试初始化"
                onRetry={() => void s.bootstrap()}
              />
            ) : !hasRepo() ? (
              <EmptyRepoPanel s={s} />
            ) : hasWorkspaceError() ? (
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
            ) : s.tab() === "worktrees" ? (
              <WorktreeDetail s={s} />
            ) : s.history() ? (
              <ResizablePanelGroup
                  axis="vertical"
                  style={fill}
                  handleStyle={handle()}
                  handleThumbStyle={{ opacity: 0 }}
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
              <OverviewDetail s={s} file={s.activeOverviewFile()} />
            )}
          </Motion>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}

export function Shell(props: { service: GitService }) {
  const service = props.service;
  const s = createState(service);
  const focused = signal(true);
  const minimized = signal(false);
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

  return (
    <Window
      id="main"
      title="yug-git"
      titleBar={{ style: "hidden", height: dim.bar }}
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
      <View style={{ ...fill, backgroundColor: c().canvas }}>
        <TopBar
          s={s}
          branches={<BranchesFlyout s={s} />}
          repositories={<RepositoriesBar s={s} />}
          remoteSync={<RemoteSyncControls s={s} />}
        />
        <WorkspaceBannerSlot s={s} />
        <Workspace s={s} />
        <Footer s={s} />
        <PreviewDialog s={s} />
        <StashDialog s={s} />
        <ConfirmDialog s={s} />
      </View>
    </Window>
  );
}
