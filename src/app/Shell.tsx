import { Motion, feedback, pulse } from "../ui/motion";
import { cleanup, computed, effect, keymap, lifecycle, linkedSignal, signal, untracked, wakeCount, Scroll, Text, View, type JSX } from "nsh";
import { ResizablePanelGroup, ResizablePanel } from "nsh/base";
import { Window } from "nsh/desktop";
import {
  formatHeadSummary,
  pathOf,
  shortSha,
  type GitError,
  type GitService,
} from "../contracts/git";
import { dim, fill, font, monoFont, palette as c, row, border, tabular } from "../design/theme";
import { BrandLogo, Btn, EmptyState, Flyout, ModalDialog, PanelHeader, SectionHeading, Skeleton } from "../ui/controls";
import { Files, OverviewFiles } from "../features/Files";
import { OverviewDetail, HistoryDetail } from "./DiffViews";
import { TopBar } from "../features/Navigation";
import { BranchesFlyout } from "../features/BranchesFlyout";
import { RepositoriesBar } from "../features/RepositoriesBar";
import { RemoteSyncControls } from "../features/RemoteSyncControls";
import { CommitReport, OperationStatusBanner, PreviewDialog } from "../features/PreviewDialog";
import { CommitPanel } from "../features/CommitPanel";
import { History, SidebarCommitCard, SidebarHistoryDetailError } from "../features/History";
import { WorkspaceBannerSlot } from "./ShellBanners";
import { StashDialog } from "../features/StashDialog";
import { WorktreeList } from "../features/Worktrees";
import { WorktreeDetail } from "./WorktreeViews";
import { t } from "nsh/i18n";
import { createState, type State } from "./state";

function footerHeadLabel(s: State): string {
  const entry = s.settledRepoEntry();
  if (!entry) return "尚未打开仓库";
  const name = s.displayName(entry);
  const summary = formatHeadSummary(s.overview()?.head, !!s.repo(), s.skeleton(), !!s.workspaceError());
  return `${name} · ${summary}`;
}

function Footer(props: { s: State }) {
  const s = props.s;
  return (
    <View
      style={{
        ...row,
        height: dim.foot,
        paddingHorizontal: dim.barInset,
        gap: 8,
        backgroundColor: c().chrome,
        borderTopWidth: 1,
        borderColor: c().line,
      }}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: s.busy() || s.refreshing() || s.loading() ? c().accent : c().dotAccent,
          ...feedback("status", "background-color, opacity"),
          ...(s.busy() || s.refreshing() || s.loading() ? pulse("status") : {}),
        }}
      />
      <View style={{ ...row, ...fill, gap: 8 }}>
        <Motion
          scene="label"
          value={footerHeadLabel(s)}
          direction={s.repoDirection()}
          style={{ flexShrink: 0 }}
        >
          <Text style={{ ...font(11.5, c().ink3), fontWeight: 500, numberOfLines: 1 }}>{footerHeadLabel(s)}</Text>
        </Motion>
        <View style={{ width: 1, height: 12, backgroundColor: c().line }} />
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...fill, ...font(11.5, c().ink2), numberOfLines: 1, ...tabular }}
        >
          {s.status()}
        </Text>
      </View>
      <View style={{ width: 1, height: 12, backgroundColor: c().line }} />
      <Flyout
        open={s.popup}
        id="layout"
        width={216}
        end
        above
        trigger={
          <Btn
            id="layoutTrigger"
            label="布局"
            tip="调整分栏尺寸（支持键盘与单击操作）"
            hasPopup
            expanded={s.popup() === "layout"}
            size={11}
            density="xs"
          />
        }
      >
        <View style={{ gap: 6 }}>
          <SectionHeading level={3} style={{ ...font(11.5, c().ink3), fontWeight: 500, paddingHorizontal: 4 }}>
            侧栏宽度（{s.left()}px）
          </SectionHeading>
          <View style={{ ...row, gap: 4 }}>
            <Btn
              id="narrowSidebar"
              label="收窄"
              tip="减小侧边栏宽度（Alt+Shift+[）"
              framed
              size={11.5}
              density="dense"
              disabled={s.left() <= Math.round(s.minLeft())}
              style={fill}
              onPress={() => s.save({ left: Math.max(s.minLeft(), s.left() - 24) })}
            />
            <Btn
              id="widenSidebar"
              label="加宽"
              tip="增大侧边栏宽度（Alt+Shift+]）"
              framed
              size={11.5}
              density="dense"
              disabled={s.left() >= Math.round(s.maxLeft())}
              style={fill}
              onPress={() => s.save({ left: Math.min(s.maxLeft(), s.left() + 24) })}
            />
            <Btn
              id="resetSidebar"
              label="重置"
              tip="重置侧边栏默认宽度（Alt+Shift+0）"
              framed
              size={11.5}
              density="dense"
              style={fill}
              onPress={() => s.save({ left: dim.left })}
            />
          </View>
          {s.history() ? (
            <>
              <View style={{ height: 1, backgroundColor: c().line, marginVertical: 2 }} />
              <SectionHeading level={3} style={{ ...font(11.5, c().ink3), fontWeight: 500, paddingHorizontal: 4 }}>
                历史列表高度（{s.log()}px）
              </SectionHeading>
              <View style={{ ...row, gap: 4 }}>
                <Btn
                  id="shrinkHistoryPane"
                  label="降低"
                  tip="减小历史列表高度"
                  framed
                  size={11.5}
                  density="dense"
                  disabled={s.log() <= 140}
                  style={fill}
                  onPress={() => s.save({ log: Math.max(140, s.log() - 24) })}
                />
                <Btn
                  id="growHistoryPane"
                  label="增高"
                  tip="增大历史列表高度"
                  framed
                  size={11.5}
                  density="dense"
                  disabled={s.log() >= Math.round(s.maxLog())}
                  style={fill}
                  onPress={() => s.save({ log: Math.min(s.maxLog(), s.log() + 24) })}
                />
                <Btn
                  id="resetHistoryPane"
                  label="重置"
                  tip="重置历史列表默认高度"
                  framed
                  size={11.5}
                  density="dense"
                  style={fill}
                  onPress={() => s.save({ log: dim.log })}
                />
              </View>
            </>
          ) : null}
        </View>
      </Flyout>
      <View style={{ width: 1, height: 12, backgroundColor: c().line }} />
      <Flyout
        open={s.popup}
        id="theme"
        width={148}
        end
        above
        trigger={<Btn label={t("theme")} hasPopup expanded={s.popup() === "theme"} size={11} density="xs" />}
      >
        {(["system", "light", "dark"] as const).map((theme, i) => (
          <Btn
            label={[t("system"), t("light"), t("dark")][i]}
            selected={s.pref().theme === theme}
            density="item"
            style={{ justifyContent: "flex-start" }}
            onPress={() => {
              s.save({ theme });
              s.popup.set("");
            }}
          />
        ))}
      </Flyout>
    </View>
  );
}


function ErrorPanel(props: {
  error: GitError;
  onRetry: () => void;
  retryLabel: string;
  onRelocate?: () => void;
  onRemove?: () => void;
}) {
  return (
    <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 32 }}>
      <View
        role="alert"
        accessibilityLiveRegion="assertive"
        style={{
          width: 460,
          maxWidth: "100%",
          padding: 22,
          gap: 12,
          backgroundColor: c().surface,
          ...border(dim.radiusOverlay),
          borderColor: c().line,
        }}
      >
        <SectionHeading level={2} style={{ ...font(14.5, c().ink), fontWeight: 600 }}>
          {props.error.operation}失败
        </SectionHeading>
        <Text style={{ ...font(13, c().ink2), lineHeight: 20 }}>{props.error.reason}</Text>
        {props.error.target ? (
          <Text style={{ ...monoFont(11.5, c().ink3), numberOfLines: 2 }}>{props.error.target}</Text>
        ) : null}
        {props.error.nextStep ? (
          <Text style={{ ...font(12, c().ink3), lineHeight: 18 }}>{props.error.nextStep}</Text>
        ) : null}
        <View style={{ ...row, gap: 8, paddingTop: 4 }}>
          <Btn id="retryAction" main label={props.retryLabel} onPress={props.onRetry} />
          {props.onRelocate ? (
            <Btn
              id="relocateCurrent"
              framed
              label="重新定位…"
              style={{ backgroundColor: c().canvas }}
              onPress={props.onRelocate}
            />
          ) : null}
          {props.onRemove ? (
            <Btn
              id="removeCurrent"
              framed
              label="从列表移除"
              color={c().delInk}
              style={{ backgroundColor: c().canvas }}
              onPress={props.onRemove}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}


function EmptyRepoPanel(props: { s: State }) {
  const s = props.s;
  return (
    <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12, padding: 36 }}>
      <BrandLogo size={28} color={c().ink} />
      <View style={{ width: 28, height: 1, backgroundColor: c().lineStrong, marginVertical: 2 }} />
      <SectionHeading level={2} style={{ ...font(17, c().ink), fontWeight: 500, letterSpacing: -0.25 }}>
        尚未打开本地 Git 仓库
      </SectionHeading>
      <Text style={{ ...font(12.5, c().ink3), lineHeight: 19, maxWidth: 320, textAlign: "center" }}>
        选择任意本地工作树目录或其子目录以开始查看状态
      </Text>
      <View style={{ paddingTop: 6 }}>
        <Btn
          id="emptyOpenRepo"
          main
          icon="plus"
          label="打开仓库…"
          density="lg"
          onPress={() => void s.pickAndOpenFolder()}
        />
      </View>
    </View>
  );
}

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
      style={{ paddingHorizontal: 6, gap: 4, height: 26 }}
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
        <ModalDialog
          testID="confirmDialog"
          role="alertdialog"
          title={s.confirm()?.message ?? "确认操作"}
          description={(() => {
            const dialog = s.confirm();
            return dialog?.kind === "deleteBranch" ? dialog.detail : undefined;
          })()}
          hideHeading
          open={!!s.confirm()}
          onOpenChange={(e) => {
            if (!e.open) s.confirm.set(undefined);
          }}
          surfaceStyle={{
            gap: 20,
            width: 388,
          }}
        >
          <View style={{ gap: 8 }}>
            <SectionHeading level={2} style={{ ...font(14, c().ink), lineHeight: 22, fontWeight: 500 }}>
              {s.confirm()?.message ?? ""}
            </SectionHeading>
            {(() => {
              const dialog = s.confirm();
              return dialog?.kind === "deleteBranch" && dialog.detail ? (
                <Text style={{ ...font(12.5, c().ink2), lineHeight: 19 }}>{dialog.detail}</Text>
              ) : null;
            })()}
          </View>
          <View style={{ ...row, justifyContent: "flex-end", gap: 8 }}>
            <Btn
              label={t("cancel")}
              framed
              density="lg"
              style={{ paddingHorizontal: 14 }}
              onPress={() => s.confirm.set(undefined)}
            />
            {(() => {
              const dialog = s.confirm();
              const destructive = dialog?.kind === "deleteBranch" && dialog.force;
              const label =
                dialog?.kind === "deleteBranch" && dialog.confirmLabel
                  ? dialog.confirmLabel
                  : t("confirm");
              return (
                <Btn
                  id="confirmAction"
                  main={!destructive}
                  framed={destructive}
                  color={destructive ? c().delInk : undefined}
                  label={label}
                  density="lg"
                  style={{
                    paddingHorizontal: 16,
                    ...(destructive
                      ? { backgroundColor: c().delBg, borderColor: c().delBar }
                      : {}),
                  }}
                  onPress={() => s.confirmDialogAction()}
                />
              );
            })()}
          </View>
        </ModalDialog>
      </View>
    </Window>
  );
}
