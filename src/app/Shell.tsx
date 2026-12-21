import { Collapse, DialogSurface, Motion, feedback, pulse, dialogAnimation } from "../ui/motion";
import { computed, effect, lifecycle, signal, untracked, wakeCount, Scroll, Text, View, type JSX } from "nsh";
import { Dialog, ResizablePanelGroup, ResizablePanel } from "nsh/base";
import { Window } from "nsh/desktop";
import { pathOf, type GitError, type GitService, type OngoingOperation } from "../contracts/git";
import { dim, fill, font, monoFont, palette as c, row, border, tabular } from "../design/theme";
import {
  Banner,
  BrandLogo,
  Btn,
  EmptyState,
  Flyout,
  PanelHeader,
  Skeleton,
} from "../ui/controls";
import { Files, OverviewFiles } from "../features/Files";
import { Diff, OverviewDetail, HistoryDetail } from "../features/Diff";
import { TopBar } from "../features/Navigation";
import { CommitReport, OperationStatusBanner, PreviewDialog } from "../features/PreviewDialog";
import { CommitPanel } from "../features/CommitPanel";
import { History } from "../features/History";
import { StashDialog } from "../features/StashDialog";
import { WorktreeDetail, WorktreeList } from "../features/Worktrees";
import { t } from "nsh/i18n";
import { createState, type State } from "./state";
import type { NoticeRetry } from "./operations";

const operationLabel: Record<OngoingOperation, string> = {
  merge: "合并 (Merge)",
  rebase: "变基 (Rebase)",
  cherryPick: "挑选提交 (Cherry-pick)",
  revert: "回退提交 (Revert)",
};

function footerHeadLabel(s: State): string {
  const entry = s.settledRepoEntry();
  if (!entry) return "尚未打开仓库";
  const name = s.displayName(entry);
  if (s.capabilities.demoControls) return `${name} · ${s.data()?.branch ?? "…"}`;
  const head = s.overview()?.head;
  if (!head) return `${name} · ${s.workspaceError() ? "读取失败" : "…"}`;
  if (head.kind === "unborn") return `${name} · ${head.branch ?? "main"} (尚无提交)`;
  if (head.kind === "detached") return `${name} · 分离 HEAD`;
  return `${name} · ${head.branch ?? "…"}`;
}

function Footer(props: { s: State }) {
  const s = props.s;
  function scenario(key: "empty" | "blocked" | "conflict") {
    if (s.busy()) return;
    const value = !s[key]();
    s.reset();
    s.setHistory(false);
    s[key].set(value);
  }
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
      {s.capabilities.demoControls ? (
        <View style={{ ...row, gap: 4 }}>
          {(["empty", "blocked", "conflict"] as const).map((k, i) => (
            <Btn
              label={["空工作区", "模拟受阻", "模拟冲突"][i]}
              selected={s[k]()}
              size={11}
              density="xs"
              onPress={() => scenario(k)}
            />
          ))}
        </View>
      ) : null}
      <View style={{ width: 1, height: 12, backgroundColor: c().line }} />
      <Flyout
        open={s.popup}
        id="theme"
        width={148}
        end
        above
        trigger={<Btn label={t("theme")} size={11} density="xs" />}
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

function Blocker(props: { s: State; overflow?: JSX.Element | null }) {
  const s = props.s;
  const paths = () => s.files().slice(0, 2).map(pathOf).join("    ");
  const ink = () => (s.conflict() ? c().dangerInk : c().warnInk);
  return (
    <Banner reveal tone={s.conflict() ? "danger" : "warn"} style={{ gap: 6 }}>
      <View style={{ ...row, gap: 8 }}>
        <Text style={{ ...fill, ...font(12.5, ink()), fontWeight: 500 }}>
          操作受阻 · {s.conflict() ? "请先解决文件冲突" : "本地修改可能被覆盖，请先提交或撤销相关改动"}
        </Text>
        <Btn
          label={s.raw() ? "收起原始输出" : "查看 Git 原始输出"}
          size={12}
          framed
          density="sm"
          style={{ backgroundColor: c().surface }}
          onPress={() => s.raw.set(!s.raw())}
        />
        <Btn label="知道了" size={12} framed density="sm" onPress={() => s.blocked.set(false)} />
        {props.overflow ?? null}
      </View>
      <Text style={monoFont(11.5, ink())}>{paths()}</Text>
      <Collapse open={s.raw()}>
        <View
          style={{
            ...border(dim.radius),
            borderColor: c().line,
            backgroundColor: c().canvas,
            padding: 10,
            marginTop: 2,
          }}
        >
          <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>
            error: {s.conflict() ? "unmerged files" : "Your local changes would be overwritten by checkout"}
            {"\n"}
            {paths()}
            {"\n"}Aborting
          </Text>
        </View>
      </Collapse>
    </Banner>
  );
}

function NoticeBanner(props: {
  error: () => GitError | undefined;
  retry?: () => NoticeRetry | undefined;
  disabled?: () => boolean;
  onOpenStash?: () => void;
  overflow?: JSX.Element | null;
  onDismiss: () => void;
}) {
  const showRaw = signal(false);
  effect(() => {
    void props.error();
    showRaw.set(false);
  });
  return (
    <Banner reveal tone="danger" style={{ gap: 6 }}>
      <View style={{ ...row, gap: 10 }}>
        <View style={{ ...fill, gap: 2 }}>
          <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500 }}>
            {props.error()?.operation}失败 · {props.error()?.reason}
          </Text>
          {props.error()?.nextStep ? (
            <Text style={{ ...font(12, c().ink2), lineHeight: 17 }}>
              {props.error()?.nextStep}
            </Text>
          ) : null}
        </View>
        {props.error()?.kind === "localChangesBlocked" && props.onOpenStash ? (
          <Btn
            id="openStashFromNotice"
            icon="stash"
            label="打开暂存箱"
            size={12}
            framed
            disabled={props.disabled?.()}
            density="sm"
            style={{ backgroundColor: c().surface }}
            onPress={props.onOpenStash}
          />
        ) : null}
        {props.retry?.() ? (
          <Btn
            id="retryNotice"
            label={props.retry()!.label}
            size={12}
            framed
            disabled={props.disabled?.()}
            density="sm"
            style={{ backgroundColor: c().surface }}
            onPress={() => props.retry?.()?.run()}
          />
        ) : null}
        {props.error()?.diagnostics ? (
          <Btn
            id="toggleNoticeDiagnostics"
            label={showRaw() ? "收起原始输出" : "查看原始输出"}
            size={12}
            framed
            density="sm"
            style={{ backgroundColor: c().surface }}
            onPress={() => showRaw.set(!showRaw())}
          />
        ) : null}
        <Btn
          id="dismissNotice"
          label="知道了"
          size={12}
          framed
          density="sm"
          style={{ backgroundColor: c().surface }}
          onPress={props.onDismiss}
        />
        {props.overflow ?? null}
      </View>
      {props.error()?.affectedPaths.length ? (
        <View style={{ gap: 2 }}>
          <Text style={{ ...font(11.5, c().ink3), fontWeight: 500, ...tabular }}>
            受影响文件（{props.error()!.affectedPaths.length}）
          </Text>
          <Text style={{ ...monoFont(11.5, c().dangerInk), lineHeight: 17, userSelect: "text" }}>
            {props.error()!.affectedPaths.join("    ")}
          </Text>
        </View>
      ) : null}
      <Collapse open={showRaw() && !!props.error()?.diagnostics}>
        <View
          style={{
            ...border(dim.radius),
            borderColor: c().line,
            backgroundColor: c().canvas,
            padding: 10,
            marginTop: 2,
          }}
        >
          <Scroll style={{ maxHeight: 120 }} smoothWheel>
            <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>
              {props.error()?.diagnostics}
            </Text>
          </Scroll>
        </View>
      </Collapse>
    </Banner>
  );
}

type BannerEntry = {
  key: string;
  render: (overflow: JSX.Element | null) => JSX.Element;
};

function WorkspaceBannerSlot(props: { s: State }) {
  const s = props.s;
  const selectedKey = signal("");
  const entries = computed<BannerEntry[]>(() => {
    const list: BannerEntry[] = [];
    const gitErr = s.gitError();
    if (gitErr) {
      list.push({
        key: "gitError",
        render: (overflow) => (
          <Banner tone="danger" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
              Git 不可用 · {gitErr.reason}（{gitErr.nextStep}）
            </Text>
            <Btn
              id="retryGit"
              label="重新检测"
              size={12}
              framed
              density="sm"
              style={{ backgroundColor: c().surface }}
              onPress={() => void s.bootstrap()}
            />
            {overflow}
          </Banner>
        ),
      });
    }
    const activeOp = s.activeOperation();
    if (activeOp?.showBanner) {
      list.push({
        key: `activeOp:${activeOp.id}`,
        render: (overflow) => (
          <OperationStatusBanner
            tone="info"
            busy
            reveal
            title={activeOp.label}
            details={activeOp.detail}
            overflow={overflow}
          />
        ),
      });
    }
    const conflicts = !s.capabilities.demoControls ? s.conflictFiles() : [];
    if (conflicts.length > 0) {
      const ongoing = s.overview()?.operation;
      list.push({
        key: "conflict",
        render: (overflow) => (
          <Banner reveal tone="danger" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500, ...tabular }}>
              {ongoing
                ? `${operationLabel[ongoing]}产生冲突`
                : "工作树存在合并冲突"}
              {" · "}共 {conflicts.length} 个冲突文件，请在编辑器中解决后点击刷新
            </Text>
            <Btn
              id="refreshConflict"
              label="刷新状态"
              size={12}
              framed
              disabled={!!s.busy() || s.refreshing()}
              density="sm"
              style={{ backgroundColor: c().surface }}
              onPress={() => void s.refresh()}
            />
            {overflow}
          </Banner>
        ),
      });
    }
    if (s.blocked()) {
      list.push({
        key: "blocked",
        render: (overflow) => <Blocker s={s} overflow={overflow} />,
      });
    }
    if (s.noticeError()) {
      list.push({
        key: "notice",
        render: (overflow) => (
          <NoticeBanner
            error={s.noticeError}
            retry={s.noticeRetry}
            disabled={() => !!s.busy() || s.refreshing()}
            onOpenStash={s.capabilities.stash ? s.stashState.openDialog : undefined}
            overflow={overflow}
            onDismiss={s.dismissNotice}
          />
        ),
      });
    }
    const commitReport = s.submission.report();
    const highPriorityCommit =
      !!commitReport &&
      (commitReport.review || commitReport.refresh || !!commitReport.retryPush || commitReport.tone === "danger");
    if (highPriorityCommit) {
      list.push({
        key: "commitReport",
        render: (overflow) => <CommitReport s={s} overflow={overflow} />,
      });
    }
    if (!s.capabilities.demoControls && s.overview()?.operation && conflicts.length === 0) {
      const ongoing = s.overview()!.operation!;
      list.push({
        key: "ongoingOp",
        render: (overflow) => (
          <Banner tone="warn" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().warnInk), fontWeight: 500 }}>
              正在进行 {operationLabel[ongoing]}，当前工作树只读
            </Text>
            {overflow}
          </Banner>
        ),
      });
    }
    if (!s.capabilities.demoControls && s.overview()?.head.kind === "detached") {
      const sha = (s.overview()!.head.commit ?? "").slice(0, 7);
      list.push({
        key: "detached",
        render: (overflow) => (
          <Banner tone="warn" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().warnInk), fontWeight: 500, ...tabular }}>
              当前处于分离 HEAD 状态（{sha}），提交功能只读
            </Text>
            {overflow}
          </Banner>
        ),
      });
    }
    if (commitReport && !highPriorityCommit) {
      list.push({
        key: "commitReport",
        render: (overflow) => <CommitReport s={s} overflow={overflow} />,
      });
    }
    const opReport = s.operationReport();
    if (opReport) {
      list.push({
        key: "opReport",
        render: (overflow) => (
          <OperationStatusBanner
            tone={opReport.tone}
            reveal
            title={opReport.title}
            details={opReport.details}
            overflow={overflow}
            actions={
              <>
                {opReport.refresh ? (
                  <Btn
                    label="重新读取"
                    size={12}
                    framed
                    disabled={!!s.busy() || s.refreshing()}
                    density="sm"
                    style={{ backgroundColor: c().surface }}
                    onPress={() => void s.refresh()}
                  />
                ) : null}
                {opReport.retry ? (
                  <Btn
                    label={opReport.retry.label}
                    size={12}
                    framed
                    disabled={!!s.busy() || s.refreshing()}
                    density="sm"
                    style={{ backgroundColor: c().surface }}
                    onPress={opReport.retry.run}
                  />
                ) : null}
                <Btn
                  id="dismissOperationReport"
                  label="关闭提示"
                  size={12}
                  framed
                  density="sm"
                  style={{ backgroundColor: c().surface }}
                  onPress={s.dismissOperationReport}
                />
              </>
            }
          />
        ),
      });
    }
    return list;
  });

  let prevTopKey = "";
  effect(() => {
    const list = entries();
    const topKey = list[0]?.key ?? "";
    const picked = untracked(selectedKey);
    if (topKey !== prevTopKey) {
      prevTopKey = topKey;
      if (picked !== "") selectedKey.set("");
    } else if (picked && !list.some((item) => item.key === picked)) {
      selectedKey.set("");
    }
  });

  const activeIndex = computed(() => {
    const list = entries();
    if (!list.length) return -1;
    const picked = selectedKey();
    const idx = picked ? list.findIndex((item) => item.key === picked) : 0;
    return idx >= 0 ? idx : 0;
  });

  const current = computed(() => {
    const idx = activeIndex();
    return idx >= 0 ? entries()[idx] : undefined;
  });

  return (
    <View testID="workspaceBannerSlot">
      {(() => {
        const item = current();
        if (!item) return null;
        const total = entries().length;
        const idx = activeIndex();
        const overflow =
          total > 1 ? (
            <View style={{ ...row, gap: 6, flexShrink: 0 }}>
              <Text
                testID="bannerOverflowCount"
                style={{ ...monoFont(11, c().ink3), fontWeight: 500 }}
              >
                {`${idx + 1}/${total}`}
              </Text>
              <Btn
                id="bannerOverflowNext"
                label="下一条"
                tip={`共 ${total} 条提示，点击切换查看`}
                size={11.5}
                framed
                density="dense"
                style={{ backgroundColor: c().surface }}
                onPress={() => {
                  const list = entries();
                  const nextIdx = (idx + 1) % list.length;
                  selectedKey.set(list[nextIdx]!.key);
                }}
              />
            </View>
          ) : null;
        return item.render(overflow);
      })()}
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
        <Text style={{ ...font(14.5, c().ink), fontWeight: 600 }}>
          {props.error.operation}失败
        </Text>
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

function splitCommitMessage(message: string): { subject: string; body: string } {
  const lines = message.trim().split(/\r?\n/);
  const subject = (lines[0] ?? "").trim();
  const body = lines.slice(1).join("\n").trim();
  return { subject, body };
}

function SidebarCommitCard(props: { s: State }) {
  const h = props.s.logState;
  const fullMessage = computed(() => {
    const current = h.current();
    if (!current) return "";
    const detailInfo = h.info();
    if (detailInfo && detailInfo.commit.id === current.fullSha) {
      return detailInfo.commit.message;
    }
    return h.currentSummary()?.message ?? current.subject;
  });
  const message = computed(() => splitCommitMessage(fullMessage()));
  return (
    <View>
      {h.current() ? (
        <View
          testID="historyCommitCard"
          style={{
            paddingHorizontal: dim.barInset,
            paddingTop: 11,
            paddingBottom: 11,
            gap: 8,
            backgroundColor: c().chrome,
            borderTopWidth: 1,
            borderColor: c().line,
          }}
        >
          <Scroll style={{ maxHeight: 140 }} smoothWheel>
            <View
              role="button"
              focusable
              tooltip="点击复制提交说明"
              onPress={() => void props.s.copy(fullMessage())}
              style={{
                gap: 5,
                paddingVertical: 2,
                borderRadius: dim.radiusSm,
                borderCurve: "continuous",
                cursor: "pointer",
                ...feedback("row", "background-color"),
              }}
              hoverStyle={{ backgroundColor: c().hover }}
              focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
            >
              <Text style={{ ...font(13.5, c().ink), fontWeight: 600, lineHeight: 19 }}>
                {message().subject || "(无提交说明)"}
              </Text>
              {message().body ? <Text style={{ ...font(12, c().ink2), lineHeight: 18 }}>{message().body}</Text> : null}
            </View>
          </Scroll>
          <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
            <View style={{ ...row, ...fill, gap: 5 }}>
              <Text style={{ ...font(11.5, c().ink2), fontWeight: 500, numberOfLines: 1, flexShrink: 1 }}>
                {h.current()!.author}
              </Text>
              <Text style={font(11, c().ink3)}>·</Text>
              <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>
                {h.current()!.date}
              </Text>
            </View>
            <Btn
              id="copyCommitSha"
              tip="点击复制完整提交 ID"
              density="xs"
              style={{
                paddingHorizontal: 5,
                flexShrink: 0,
              }}
              onPress={() => void props.s.copy(h.current()!.fullSha)}
            >
              <Text style={{ ...monoFont(11, c().ink3), fontWeight: 400, numberOfLines: 1 }}>
                {h.current()!.sha}
              </Text>
            </Btn>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function SidebarHistoryDetailError(props: { s: State; error: GitError; footer?: JSX.Element | null }) {
  const h = props.s.logState;
  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: dim.barInset, gap: 8 }}>
        <Text style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
          改动文件
        </Text>
      </PanelHeader>
      <EmptyState
        testID="sidebarHistoryDetailError"
        tone="danger"
        divider={false}
        label="提交文件读取失败"
        style={{ ...fill, paddingHorizontal: 20 }}
        actionId="retrySidebarHistoryDetail"
        actionLabel="重试读取"
        onAction={h.retryDetail}
      >
        <Text style={{ ...font(12, c().ink2), lineHeight: 17, textAlign: "center" }}>
          {props.error.reason}
        </Text>
      </EmptyState>
      {props.footer ?? null}
    </View>
  );
}

function EmptyRepoPanel(props: { s: State }) {
  const s = props.s;
  return (
    <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12, padding: 36 }}>
      <BrandLogo size={28} color={c().ink} />
      <View style={{ width: 28, height: 1, backgroundColor: c().lineStrong, marginVertical: 2 }} />
      <Text style={{ ...font(17, c().ink), fontWeight: 500, letterSpacing: -0.25 }}>
        尚未打开本地 Git 仓库
      </Text>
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
  const items = computed(() => (s.history() ? h.files() : s.files()));
  const active = computed(() =>
    s.history() ? h.file() : s.file(),
  );
  const hasRepo = computed(() => !!s.repo());
  const hasInitError = computed(() => !!s.initError());
  const hasWorkspaceError = computed(() => !!s.workspaceError());
  const ready = computed(() => (s.capabilities.demoControls ? !!s.data() : !!s.overview()));
  const hasFiles = computed(() =>
    s.capabilities.demoControls ? s.files().length > 0 : s.overviewFiles().length > 0,
  );
  const view = () => (s.tab() === "worktrees" ? "w" : s.tab() === "history" ? "h" : "c");
  const stashTrigger = s.capabilities.stash ? (
    <Btn
      id="stashTrigger"
      icon="stash"
      tip="打开暂存箱 (Stash)"
      density="sm"
      style={{ paddingHorizontal: 6, gap: 4, height: 26 }}
      onPress={s.stashState.openDialog}
    >
      {s.stashState.count() > 0 ? (
        <Text
          testID="stashCount"
          style={{ ...monoFont(11, c().accent), fontWeight: 600, numberOfLines: 1 }}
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
  const historyCommit = () => (s.capabilities.demoControls ? h.current()?.fullSha : h.info()?.commit.id);
  const handle = () => ({ backgroundColor: c().line });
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
            ) : s.history() || s.capabilities.demoControls ? (
              s.history() ? (
                !s.capabilities.demoControls && h.detailError() ? (
                  <SidebarHistoryDetailError
                    s={s}
                    error={h.detailError()!}
                    footer={ready() ? <SidebarCommitCard s={s} /> : null}
                  />
                ) : (
                  <Files
                    s={s}
                    items={items()}
                    active={active()}
                    readOnly
                    loading={h.detailLoading()}
                    select={(f) => h.path.set(pathOf(f))}
                    scope={listScope()}
                    revision={historyCommit()}
                    footer={ready() && !s.capabilities.demoControls ? <SidebarCommitCard s={s} /> : null}
                  />
                )
              ) : (
                <Files
                  s={s}
                  items={items()}
                  active={active()}
                  select={(f) => s.selected.set(pathOf(f))}
                  scope={listScope()}
                  headerExtra={stashTrigger}
                  footer={ready() && hasFiles() ? <CommitPanel s={s} /> : null}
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
                  ready() && (hasFiles() || (s.overview()?.head.kind === "branch" && !s.overview()?.operation))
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
            ) : s.history() || s.capabilities.demoControls ? (
              s.history() ? (
                <ResizablePanelGroup
                  axis="vertical"
                  style={fill}
                  handleStyle={handle()}
                  handleThumbStyle={{ opacity: 0 }}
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
                    {s.capabilities.demoControls ? <Diff s={s} file={active()} commit={h.current()} /> : <HistoryDetail s={s} />}
                  </ResizablePanel>
                </ResizablePanelGroup>
              ) : (
                <Diff s={s} file={active()} />
              )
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
        <TopBar s={s} />
        <WorkspaceBannerSlot s={s} />
        <Workspace s={s} />
        <Footer s={s} />
        <PreviewDialog s={s} />
        <StashDialog s={s} />
        <Dialog
          role="alertdialog"
          backdropStyle={{ backgroundColor: c().scrim }}
          open={!!s.confirm()}
          onOpenChange={(e) => {
            if (!e.open) s.confirm.set(undefined);
          }}
          animation={dialogAnimation()}
          style={{
            margin: "auto",
            backgroundColor: "transparent",
          }}
        >
          <DialogSurface
            open={!!s.confirm()}
            style={{
              gap: 20,
              width: 388,
            }}
          >
            <View style={{ gap: 8 }}>
              <Text style={{ ...font(14, c().ink), lineHeight: 22, fontWeight: 500 }}>
                {s.confirm()?.message}
              </Text>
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
          </DialogSurface>
        </Dialog>
      </View>
    </Window>
  );
}
