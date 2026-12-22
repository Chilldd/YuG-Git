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

type BannerEntry = {
  key: string;
  render: (overflow: JSX.Element | null) => JSX.Element;
};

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
              {...bindFocus("retryGit")}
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
    const conflicts = s.conflictFiles();
    if (conflicts.length > 0) {
      const ongoing = s.overview()?.operation;
      const activeIdx = s.activeConflictIndex();
      const progressText =
        activeIdx >= 0
          ? `第 ${activeIdx + 1}/${conflicts.length} 个冲突`
          : `共 ${conflicts.length} 个冲突文件`;
      list.push({
        key: "conflict",
        render: (overflow) => (
          <Banner reveal tone="danger" style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <Text style={{ ...fill, minWidth: 180, ...font(12.5, c().dangerInk), fontWeight: 500, ...tabular }}>
              {ongoing
                ? `${operationLabel[ongoing]}产生冲突`
                : "工作树存在合并冲突"}
              {" · "}
              {progressText}，请在编辑器中解决后点击刷新
            </Text>
            {conflicts.length > 1 ? (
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
            {ongoing === "merge" && s.capabilities.branchWrite ? (
              <Btn
                id="abortMerge"
                label="中止合并"
                size={12}
                danger
                disabled={!!s.busy() || s.refreshing()}
                density="sm"
                onPress={() => s.requestAbortMerge()}
                {...bindFocus("abortMerge")}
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
              {...bindFocus("refreshConflict")}
            />
            {overflow}
          </Banner>
        ),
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
            focusControl={bindFocus}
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
        render: (overflow) => <CommitReport s={s} overflow={overflow} focusControl={bindFocus} />,
      });
    }
    if (s.overview()?.operation && conflicts.length === 0) {
      const ongoing = s.overview()!.operation!;
      list.push({
        key: "ongoingOp",
        render: (overflow) => (
          <Banner tone="warn" style={{ ...row, flexWrap: "wrap", gap: 8 }}>
            <View style={{ ...fill, minWidth: 180, gap: 2 }}>
              <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500 }}>
                正在进行 {operationLabel[ongoing]}，当前工作树只读
              </Text>
              <Text style={{ ...font(11.5, c().ink2), lineHeight: 16 }}>
                {operationNextStep[ongoing]}
              </Text>
            </View>
            {ongoing === "merge" && s.capabilities.branchWrite ? (
              <Btn
                id="abortMerge"
                label="中止合并"
                size={12}
                danger
                disabled={!!s.busy() || s.refreshing()}
                density="sm"
                onPress={() => s.requestAbortMerge()}
                {...bindFocus("abortMerge")}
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
              {...bindFocus("refreshConflict")}
            />
            {overflow}
          </Banner>
        ),
      });
    }
    if (s.overview()?.head.kind === "detached") {
      const sha = shortSha(s.overview()!.head.commit);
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
        render: (overflow) => <CommitReport s={s} overflow={overflow} focusControl={bindFocus} />,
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
                    {...bindFocus("opReportRefresh")}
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
        ),
      });
    }
    return list;
  });

  const selectedKey = linkedSignal(() => {
    void (entries()[0]?.key ?? "");
    return "";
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

  effect(() => {
    void entries();
    void activeIndex();
    if (!focusedKey) return;
    const key = focusedKey;
    const epoch = ++restoreEpoch;
    queueMicrotask(() => restoreFocus(key, epoch));
  });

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
      {(() => {
        const item = current();
        // 每次重建都会挂载新的控件节点；旧节点卸载后不会回调 ref，主动清空以免恢复焦点时命中已卸载的引用。
        refs.clear();
        mountOrder.clear();
        mountSeq = 0;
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
                {...bindFocus("bannerOverflowNext")}
              />
            </View>
          ) : null;
        return item.render(overflow);
      })()}
    </View>
  );
}
