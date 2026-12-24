import { cleanup, computed, effect, linkedSignal, Text, View, type JSX, type ViewRef } from "nsh";
import type { State } from "./state";
import type { NoticeRetry } from "./operations";
import { shortSha, type GitError, type OngoingOperation } from "../contracts/git";
import { CommitReport, OperationStatusBanner } from "../features/PreviewDialog";
import { Banner, Btn, type ControlFocusBinder } from "../ui/controls";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { fill, font, monoFont, palette as c, row, tabular } from "../design/theme";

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
  onDismiss: () => void;
  focusControl?: ControlFocusBinder;
}) {
  const showRaw = createDiagnosticsToggle(() => props.error());
  const focus = (key: string) => props.focusControl?.(key) ?? {};
  return (
    <Banner reveal tone="danger" style={{ gap: 6 }}>
      <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
        <View style={{ ...fill, minWidth: 180, gap: 2 }}>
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
          <Text style={{ ...font(11.5, c().ink3), fontWeight: 500, ...tabular }}>
            受影响文件（{props.error()!.affectedPaths.length}）
          </Text>
          <Text style={{ ...monoFont(11.5, c().dangerInk), lineHeight: 17, userSelect: "text" }}>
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
  const refs = new Map<string, ViewRef>();
  const mountOrder = new Map<string, number>();
  let mountSeq = 0;
  let focusedKey: string | null = null;
  let restoreEpoch = 0;
  let blurTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelBlurTimer = () => {
    if (blurTimer !== undefined) {
      clearTimeout(blurTimer);
      blurTimer = undefined;
    }
  };
  cleanup(cancelBlurTimer);

  const bindFocus: ControlFocusBinder = (key) => {
    let current: ViewRef | null = null;
    return {
      controlRef: (node: ViewRef | null) => {
        if (node) {
          current = node;
          refs.set(key, node);
          mountOrder.set(key, ++mountSeq);
        } else if (current && refs.get(key) === current) {
          current = null;
          refs.delete(key);
          mountOrder.delete(key);
        }
      },
      onFocusIn: () => {
        cancelBlurTimer();
        focusedKey = key;
        restoreEpoch++;
      },
    };
  };

  const restoreFocus = (key: string, epoch: number) => {
    if (epoch !== restoreEpoch || focusedKey !== key) return;
    let targetKey = key;
    let target = refs.get(key);
    if (!target) {
      let firstOrder = Infinity;
      for (const [candidateKey, order] of mountOrder) {
        if (order < firstOrder && refs.has(candidateKey)) {
          firstOrder = order;
          targetKey = candidateKey;
        }
      }
      target = refs.get(targetKey);
    }
    if (!target) {
      focusedKey = null;
      props.fallbackFocus?.();
      return;
    }
    cancelBlurTimer();
    focusedKey = targetKey;
    target.focus();
  };

  // 仅追踪当前激活的横幅键列表，避免冲突序号、概览或操作详情微调时卸载重建整个横幅子树。
  const entryKeys = computed((prev?: string[]): string[] => {
    const keys: string[] = [];
    if (s.gitError()) keys.push("gitError");
    const activeOp = s.activeOperation();
    if (activeOp?.showBanner) keys.push(`activeOp:${activeOp.id}`);
    const hasConflicts = s.conflictFiles().length > 0;
    if (hasConflicts) keys.push("conflict");
    if (s.noticeError()) keys.push("notice");
    const commitReport = s.submission.report();
    const highPriorityCommit =
      !!commitReport &&
      (commitReport.review || commitReport.refresh || !!commitReport.retryPush || commitReport.tone === "danger");
    if (highPriorityCommit) keys.push("commitReport");
    if (s.overview()?.operation && !hasConflicts) keys.push("ongoingOp");
    if (s.overview()?.head.kind === "detached") keys.push("detached");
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

  let prevActiveKey = "";
  let prevTotal = 0;
  effect(() => {
    const nextKey = activeKey();
    const nextTotal = entryKeys().length;
    const keyChanged = nextKey !== prevActiveKey;
    const overflowRemoved = prevTotal > 1 && nextTotal <= 1;
    prevActiveKey = nextKey;
    prevTotal = nextTotal;
    if (overflowRemoved) {
      refs.delete("bannerOverflowNext");
      mountOrder.delete("bannerOverflowNext");
    }
    if (!keyChanged && !overflowRemoved) return;
    if (!focusedKey) return;
    const key = focusedKey;
    const epoch = ++restoreEpoch;
    queueMicrotask(() => restoreFocus(key, epoch));
  });

  const renderOverflow = () => (
    <If when={entryKeys().length > 1}>
      <View style={{ ...row, gap: 6, flexShrink: 0 }}>
        <Text
          testID="bannerOverflowCount"
          style={{ ...monoFont(11, c().ink3), fontWeight: 500 }}
        >
          {`${activeIndex() + 1}/${entryKeys().length}`}
        </Text>
        <Btn
          id="bannerOverflowNext"
          label="下一条"
          tip={`共 ${entryKeys().length} 条提示，点击切换查看`}
          size={11.5}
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

  const renderBannerForKey = (key: string): JSX.Element | null => {
    // 仅在激活横幅键切换并卸载旧横幅子树时清空引用表；同一横幅内文本或冲突序号更新不会触发此函数。
    refs.clear();
    mountOrder.clear();
    mountSeq = 0;
    if (!key) return null;
    const kind: BannerKind = key.startsWith("activeOp:") ? "activeOp" : (key as BannerKind);
    const overflow = renderOverflow();
    switch (kind) {
      case "gitError":
        return (
          <Banner tone="danger" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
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
          />
        );
      case "conflict":
        return (
          <Banner reveal tone="danger" style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Text style={{ ...fill, minWidth: 180, ...font(12.5, c().dangerInk), fontWeight: 500, ...tabular }}>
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
                  size={11.5}
                  framed
                  density="xs"
                  style={{ backgroundColor: c().surface }}
                  onPress={() => s.selectConflict(-1)}
                  {...bindFocus("prevConflict")}
                />
                <Btn
                  id="nextConflict"
                  label="下一个冲突"
                  size={11.5}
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
            onOpenStash={s.capabilities.stash ? s.stashState.openDialog : undefined}
            overflow={overflow}
            onDismiss={s.dismissNotice}
            focusControl={bindFocus}
          />
        );
      case "commitReport":
        return <CommitReport s={s} overflow={overflow} focusControl={bindFocus} />;
      case "ongoingOp":
        return (
          <Banner tone="warn" style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <View style={{ ...fill, minWidth: 180, gap: 2 }}>
              <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500 }}>
                {s.overview()?.operation ? `正在进行 ${operationLabel[s.overview()!.operation!]}，当前工作树只读` : ""}
              </Text>
              <Text style={{ ...font(11.5, c().ink2), lineHeight: 16 }}>
                {s.overview()?.operation ? operationNextStep[s.overview()!.operation!] : ""}
              </Text>
            </View>
            <MergeRefreshActions s={s} ongoing={() => s.overview()?.operation} bindFocus={bindFocus} />
            {overflow}
          </Banner>
        );
      case "detached":
        return (
          <Banner tone="warn" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().warnInk), fontWeight: 500, ...tabular }}>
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
      onFocusOut={() => {
        restoreEpoch++;
        cancelBlurTimer();
        blurTimer = setTimeout(() => {
          blurTimer = undefined;
          focusedKey = null;
        }, 0);
      }}
    >
      {renderBannerForKey(activeKey())}
    </View>
  );
}
