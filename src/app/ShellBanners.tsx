import { createBannerFocus } from "./bannerFocus";
import { computed, linkedSignal, Text, View, type JSX } from "nsh";
import type { State } from "./state";
import type { NoticeRetry } from "./operations";
import { shortSha, type GitError, type OngoingOperation } from "../contracts/git";
import { CommitReport, OperationStatusBanner } from "../features/PreviewDialog";
import { Banner, Btn, titleBarOverlayInset, type ControlFocusBinder } from "../ui/controls";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { fill, palette as c, row, tabular, textToken } from "../design/theme";

const operationLabel: Record<OngoingOperation, string> = {
  merge: "合并 (Merge)",
  rebase: "变基 (Rebase)",
  cherryPick: "挑选提交 (Cherry-pick)",
  revert: "回退提交 (Revert)",
};

const operationNextStep: Record<OngoingOperation, string> = {
  merge: "请在终端完成提交，或点击中止合并",
  rebase: "请在终端执行 git rebase --continue 或 --abort，完成后刷新状态",
  cherryPick: "请在终端执行 git cherry-pick --continue 或 --abort，完成后刷新状态",
  revert: "请在终端执行 git revert --continue 或 --abort，完成后刷新状态",
};

function NoticeBanner(props: {
  error: () => GitError | undefined;
  retry?: () => NoticeRetry | undefined;
  disabled?: () => boolean;
  onOpenStash?: () => void;
  overflow?: JSX.Element | null;
  insetRight?: number;
  onDismiss: () => void;
  focusControl?: ControlFocusBinder;
}) {
  const showRaw = createDiagnosticsToggle(() => props.error());
  const focus = (key: string) => props.focusControl?.(key) ?? {};
  return (
    <Banner reveal tone="danger" insetRight={props.insetRight} style={{ gap: 6 }}>
      <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
        <View style={{ ...fill, minWidth: 180, gap: 2 }}>
          <Text style={textToken("fileTitle", c().dangerInk)}>
            {props.error()?.operation}失败 · {props.error()?.reason}
          </Text>
          {props.error()?.nextStep ? (
            <Text style={textToken("caption", c().ink2)}>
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
            {...focus("openStashFromNotice")}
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
            {...focus("retryNotice")}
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
            {...focus("toggleNoticeDiagnostics")}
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
          {...focus("dismissNotice")}
        />
        {props.overflow ?? null}
      </View>
      {props.error()?.affectedPaths.length ? (
        <View style={{ gap: 2 }}>
          <Text style={{ ...textToken("captionStrong", c().ink3), ...tabular }}>
            受影响文件（{props.error()!.affectedPaths.length}）
          </Text>
          <Text style={{ ...textToken("mono", c().dangerInk), userSelect: "text" }}>
            {props.error()!.affectedPaths.join("    ")}
          </Text>
        </View>
      ) : null}
      <DiagnosticsBox open={showRaw()} text={props.error()?.diagnostics} />
    </Banner>
  );
}

type BannerKind =
  | "gitError"
  | "activeOp"
  | "conflict"
  | "notice"
  | "commitReport"
  | "ongoingOp"
  | "detached"
  | "opReport";

function MergeRefreshActions(props: {
  s: State;
  ongoing: () => OngoingOperation | null | undefined;
  bindFocus: ControlFocusBinder;
}) {
  const s = props.s;
  return (
    <>
      {props.ongoing() === "merge" && s.capabilities.branchWrite ? (
        <Btn
          id="abortMerge"
          label="中止合并"
          size={12}
          danger
          disabled={!!s.busy() || s.refreshing()}
          density="sm"
          onPress={() => s.requestAbortMerge()}
          {...props.bindFocus("abortMerge")}
        />
      ) : null}
      <Btn
        id="refreshConflict"
        label="刷新状态"
        size={12}
        framed
        disabled={!!s.busy() || s.refreshing()}
        density="sm"
        style={{ backgroundColor: c().surface }}
        onPress={() => void s.refresh()}
        {...props.bindFocus("refreshConflict")}
      />
    </>
  );
}

export function WorkspaceBannerSlot(props: { s: State; fallbackFocus?: () => void }) {
  const s = props.s;
  const bannerInsetRight = computed(() => titleBarOverlayInset());
  // 仅追踪当前激活的横幅键列表，避免冲突序号、概览或操作详情微调时卸载重建整个横幅子树。
  // 概览页已内置「需要关注」卡片承载持续性状态（冲突、进行中操作、分离 HEAD），不在顶部重复堆叠。
  const entryKeys = computed((prev?: string[]): string[] => {
    const keys: string[] = [];
    const onOverview = s.tab() === "overview" && !s.skeleton() && !s.workspaceError();
    if (s.gitError()) keys.push("gitError");
    const activeOp = s.activeOperation();
    if (activeOp?.showBanner) keys.push(`activeOp:${activeOp.id}`);
    const hasConflicts = s.conflictFiles().length > 0;
    if (hasConflicts && !onOverview) keys.push("conflict");
    if (s.noticeError()) keys.push("notice");
    const commitReport = s.submission.report();
    const highPriorityCommit =
      !!commitReport &&
      (commitReport.review || commitReport.refresh || !!commitReport.retryPush || commitReport.tone === "danger");
    if (highPriorityCommit) keys.push("commitReport");
    if (s.overview()?.operation && !hasConflicts && !onOverview) keys.push("ongoingOp");
    if (s.overview()?.head.kind === "detached" && !onOverview) keys.push("detached");
    if (commitReport && !highPriorityCommit) keys.push("commitReport");
    if (s.operationReport()) keys.push("opReport");
    if (prev && prev.length === keys.length && prev.every((item, i) => item === keys[i])) {
      return prev;
    }
    return keys;
  });

  const selectedKey = linkedSignal(() => {
    void (entryKeys()[0] ?? "");
    return "";
  });

  const activeIndex = computed(() => {
    const list = entryKeys();
    if (!list.length) return -1;
    const picked = selectedKey();
    const idx = picked ? list.findIndex((key) => key === picked) : 0;
    return idx >= 0 ? idx : 0;
  });

  const activeKey = computed(() => {
    const idx = activeIndex();
    return idx >= 0 ? (entryKeys()[idx] ?? "") : "";
  });

  const { bindFocus, onFocusOut, clearControls } = createBannerFocus(activeKey, () => entryKeys().length, () => props.fallbackFocus?.());

  const renderOverflow = () => (
    <If when={entryKeys().length > 1}>
      <View style={{ ...row, gap: 6, flexShrink: 0 }}>
        <Text
          testID="bannerOverflowCount"
          style={textToken("monoStrong", c().ink3)}
        >
          {`${activeIndex() + 1}/${entryKeys().length}`}
        </Text>
        <Btn
          id="bannerOverflowNext"
          label="下一条"
          tip={`共 ${entryKeys().length} 条提示，点击切换查看`}
          size={12}
          framed
          density="dense"
          style={{ backgroundColor: c().surface }}
          onPress={() => {
            const list = entryKeys();
            if (list.length <= 1) return;
            const nextIdx = (activeIndex() + 1) % list.length;
            selectedKey.set(list[nextIdx]!);
          }}
          {...bindFocus("bannerOverflowNext")}
        />
      </View>
    </If>
  );

  const renderBannerForKey = (key: string, insetRight: number): JSX.Element | null => {
    // 仅在激活横幅键切换并卸载旧横幅子树时清空引用表；同一横幅内文本或冲突序号更新不会触发此函数。
    clearControls();
    if (!key) return null;
    const kind: BannerKind = key.startsWith("activeOp:") ? "activeOp" : (key as BannerKind);
    const overflow = renderOverflow();
    switch (kind) {
      case "gitError":
        return (
          <Banner tone="danger" insetRight={insetRight} style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...textToken("fileTitle", c().dangerInk) }}>
              Git 不可用 · {s.gitError()?.reason ?? ""}（{s.gitError()?.nextStep ?? ""}）
            </Text>
            <Btn
              id="retryGit"
              label="重新检测"
              size={12}
              framed
              density="sm"
              style={{ backgroundColor: c().surface }}
              onPress={() => void s.bootstrap()}
              {...bindFocus("retryGit")}
            />
            {overflow}
          </Banner>
        );
      case "activeOp":
        return (
          <OperationStatusBanner
            tone="info"
            busy
            reveal
            title={s.activeOperation()?.label ?? ""}
            details={s.activeOperation()?.detail}
            overflow={overflow}
            insetRight={insetRight}
          />
        );
      case "conflict":
        return (
          <Banner reveal tone="danger" insetRight={insetRight} style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Text style={{ ...fill, minWidth: 180, ...textToken("fileTitle", c().dangerInk), ...tabular }}>
              {(() => {
                const ongoing = s.overview()?.operation;
                const conflicts = s.conflictFiles();
                const activeIdx = s.activeConflictIndex();
                const progressText =
                  activeIdx >= 0
                    ? `第 ${activeIdx + 1}/${conflicts.length} 个冲突`
                    : `共 ${conflicts.length} 个冲突文件`;
                const title = ongoing ? `${operationLabel[ongoing]}产生冲突` : "工作树存在合并冲突";
                return `${title} · ${progressText}，请在编辑器中解决后点击刷新`;
              })()}
            </Text>
            {s.conflictFiles().length > 1 ? (
              <View style={{ ...row, gap: 4, flexShrink: 0 }}>
                <Btn
                  id="prevConflict"
                  label="上一个冲突"
                  size={12}
                  framed
                  density="xs"
                  style={{ backgroundColor: c().surface }}
                  onPress={() => s.selectConflict(-1)}
                  {...bindFocus("prevConflict")}
                />
                <Btn
                  id="nextConflict"
                  label="下一个冲突"
                  size={12}
                  framed
                  density="xs"
                  style={{ backgroundColor: c().surface }}
                  onPress={() => s.selectConflict(1)}
                  {...bindFocus("nextConflict")}
                />
              </View>
            ) : null}
            <MergeRefreshActions s={s} ongoing={() => s.overview()?.operation} bindFocus={bindFocus} />
            {overflow}
          </Banner>
        );
      case "notice":
        return (
          <NoticeBanner
            error={s.noticeError}
            retry={s.noticeRetry}
            disabled={() => !!s.busy() || s.refreshing()}
            onOpenStash={s.capabilities.stash ? s.openStashView : undefined}
            overflow={overflow}
            insetRight={insetRight}
            onDismiss={s.dismissNotice}
            focusControl={bindFocus}
          />
        );
      case "commitReport":
        return <CommitReport s={s} overflow={overflow} insetRight={insetRight} focusControl={bindFocus} />;
      case "ongoingOp":
        return (
          <Banner tone="warn" insetRight={insetRight} style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <View style={{ ...fill, minWidth: 180, gap: 2 }}>
              <Text style={textToken("fileTitle", c().warnInk)}>
                {s.overview()?.operation ? `正在进行 ${operationLabel[s.overview()!.operation!]}，当前工作树只读` : ""}
              </Text>
              <Text style={textToken("caption", c().ink2)}>
                {s.overview()?.operation ? operationNextStep[s.overview()!.operation!] : ""}
              </Text>
            </View>
            <MergeRefreshActions s={s} ongoing={() => s.overview()?.operation} bindFocus={bindFocus} />
            {overflow}
          </Banner>
        );
      case "detached":
        return (
          <Banner tone="warn" insetRight={insetRight} style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...textToken("fileTitle", c().warnInk), ...tabular }}>
              当前处于分离 HEAD 状态（{shortSha(s.overview()?.head.commit ?? null)}），提交功能只读
            </Text>
            {overflow}
          </Banner>
        );
      case "opReport":
        return (
          <OperationStatusBanner
            tone={s.operationReport()?.tone ?? "info"}
            reveal
            title={s.operationReport()?.title ?? ""}
            details={s.operationReport()?.details}
            overflow={overflow}
            insetRight={insetRight}
            actions={
              <>
                {s.operationReport()?.refresh ? (
                  <Btn
                    label="重新读取"
                    size={12}
                    framed
                    disabled={!!s.busy() || s.refreshing()}
                    density="sm"
                    style={{ backgroundColor: c().surface }}
                    onPress={() => void s.refresh()}
                    {...bindFocus("opReportRefresh")}
                  />
                ) : null}
                {s.operationReport()?.retry ? (
                  <Btn
                    label={s.operationReport()!.retry!.label}
                    size={12}
                    framed
                    disabled={!!s.busy() || s.refreshing()}
                    density="sm"
                    style={{ backgroundColor: c().surface }}
                    onPress={() => s.operationReport()?.retry?.run()}
                    {...bindFocus("opReportRetry")}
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
                  {...bindFocus("dismissOperationReport")}
                />
              </>
            }
          />
        );
    }
  };

  return (
    <View
      testID="workspaceBannerSlot"
      onFocusOut={onFocusOut}
    >
      {renderBannerForKey(activeKey(), bannerInsetRight())}
    </View>
  );
}
