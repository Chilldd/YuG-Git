import { computed, Text, View } from "nsh";
import { pathOf, shortSha, type Change, type FileStatus } from "../contracts/git";
import { palette as c, controlSize, dim, fill, row, scaledControlHeight, textToken } from "../design/theme";
import { delayedLoading } from "../ui/motion";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { Badge, Banner, Btn, DiffPaneSkeleton, EmptyState, FileListSkeleton, ResizablePanel, ResizablePanelGroup, SkeletonDecorative, SkeletonGroup } from "../ui/controls";
import { Diff, Patch } from "../features/Diff";
import { Files } from "../features/Files";
import { CommitContextBar } from "../features/History";
import type { State } from "./state";
import { canReviewPatch } from "./review";

const globalBlockReasons = new Set(["unresolvedConflict", "ongoingOperation", "detachedHead"]);

type EmptyPatchHint = { title: string; detail?: string };

function overviewEmptyHint(file: FileStatus): EmptyPatchHint {
  const { state } = file;
  if (state.kind === "untracked" || state.index === "added") {
    return { title: "新增的空文件", detail: "当前暂无内容" };
  }
  if (state.index === "deleted" || state.worktree === "deleted") {
    return { title: "已删除的空文件" };
  }
  if (state.index === "renamed" || state.worktree === "renamed" || file.originalPath) {
    return {
      title: "文件已重命名，内容无变化",
      detail: file.originalPath ? `${file.originalPath} → ${file.path}` : undefined,
    };
  }
  return { title: "没有文本行变化" };
}

function historyEmptyHint(file: Change): EmptyPatchHint {
  if (file.status === "A") return { title: "新增的空文件", detail: "该提交中此文件暂无内容" };
  if (file.status === "D") return { title: "已删除的空文件" };
  if (file.originalPath) {
    return { title: "文件已重命名，内容无变化", detail: `${file.originalPath} → ${pathOf(file)}` };
  }
  return { title: "没有文本行变化" };
}

const comparisons = ["headToWorktree", "headToIndex", "indexToWorktree"] as const;

export function OverviewDetail(p: { s: State; file?: FileStatus; reader: ReturnType<State["createPatchReader"]> }) {
  const s = p.s;
  const reader = p.reader;
  const displayedFile = computed(() => reader.result()?.file ?? p.file);
  const displayedMode = computed(() => reader.result()?.comparison ?? reader.comparison());
  const displayedStatus = computed<Change["status"]>(() => reader.result()?.status ?? reader.status());
  const hasFile = computed(() => !!p.file);
  const displayedReview = computed(() => {
    const snapshot = reader.result();
    if (!snapshot || snapshot.repoId !== s.repo() || snapshot.repoId !== s.settledRepo() ||
        !snapshot.response.ok ||
        !canReviewPatch(snapshot.file, snapshot.comparison, snapshot.response.value)) return undefined;
    return snapshot;
  });
  const reviewCandidate = computed(() => {
    const snapshot = displayedReview();
    if (!snapshot || snapshot.file.path !== p.file?.path || snapshot.comparison !== reader.comparison() ||
        snapshot.fullContext !== reader.fullContext() || !!snapshot.large !== reader.largeDiff()) return undefined;
    return snapshot;
  });
  const reviewAction = computed(() => {
    const snapshot = displayedReview();
    if (!snapshot || !snapshot.response.ok) return undefined;
    const reviewed = s.review.status(snapshot.file.path) === "reviewed";
    const label = reviewed ? "取消已审阅" : "标记已审阅";
    return {
      label, reviewed,
      disabled: reviewCandidate() !== snapshot || s.review.pending() || !!s.busy() || s.loading() || s.refreshing(),
      onPress: () => {
        if (reviewCandidate() !== snapshot || !snapshot.response.ok) return;
        void s.review.toggle({
          id: snapshot.repoId, file: snapshot.file, comparison: snapshot.comparison,
          fullContext: snapshot.fullContext, large: !!snapshot.large, diff: snapshot.response.value,
        }, () => reviewCandidate() === snapshot);
      },
    };
  });
  const hunkAction = computed(() => {
    const snapshot = reviewCandidate();
    if (!snapshot || !snapshot.response.ok || snapshot.fullContext || !s.canDiscardHunk(snapshot.file)) return undefined;
    return (index: number) => {
      if (reviewCandidate() !== snapshot || !snapshot.response.ok) return;
      s.requestDiscardHunk(snapshot.file.path, snapshot.response.value.text, index, !!snapshot.large);
    };
  });
  const labels = computed(() => [
    "修改前 · " + (displayedMode() === "indexToWorktree" ? "暂存区" :
      s.overview()?.head.kind === "unborn" ? "空目录" : "HEAD"),
    "修改后 · " + (displayedMode() === "headToIndex" ? "暂存区" : "工作区"),
  ]);
  const showFileBlockedBanner = computed(
    () =>
      !!displayedFile() &&
      !displayedFile()!.eligibility.allowed &&
      !globalBlockReasons.has(displayedFile()!.eligibility.blockReason ?? ""),
  );
  return (
    <View style={{ ...fill, backgroundColor: c().contentBg }}>
      <If when={hasFile()} else={<Diff s={s} />}>
        <View style={fill}>
          <If when={showFileBlockedBanner()}>
            <Banner style={{ ...row, gap: 8 }}>
              <Badge label="暂不可按文件提交" tone="del" />
              <Text style={{ ...fill, ...textToken("caption", c().warnInk) }}>{displayedFile()!.eligibility.reasonMessage}</Text>
            </Banner>
          </If>
          <Patch
            s={s}
            path={displayedFile()?.path ?? ""}
            switching={
              !!reader.result() && (reader.result()?.repoId !== s.repo() || reader.result()?.repoId !== s.settledRepo()) ||
              displayedFile()?.path !== p.file?.path ||
              displayedMode() !== reader.comparison() ||
              (reader.result()?.fullContext ?? false) !== reader.fullContext() ||
              !!reader.result()?.large !== reader.largeDiff()
            }
            fileStatus={displayedFile()}
            status={displayedStatus()}
            readOnly={false}
            reviewAction={reviewAction()}
            onDiscardHunk={hunkAction()}
            labels={labels()}
            fullContext={reader.fullContext()}
            onToggleFullContext={reader.toggleFullContext}
            largeDiff={reader.largeDiff()}
            largeDiffLoading={!!reader.result()?.large !== reader.largeDiff()}
            onToggleLargeDiff={reader.canLoadLarge ? reader.toggleLargeDiff : undefined}
            comparisonTabs={
              reader.layered()
                ? {
                    options: ["整体改动", "已暂存", "未暂存"],
                    active: comparisons.indexOf(reader.comparison()),
                    onSelect: (i) => {
                      if (displayedFile()?.path === p.file?.path) reader.select(comparisons[i]);
                    },
                  }
                : undefined
            }
            result={reader.result()?.response}
            retry={reader.retry}
            emptyHint={displayedFile() ? overviewEmptyHint(displayedFile()!) : undefined}
          />
        </View>
      </If>
    </View>
  );
}

export function HistoryDetail(p: { s: State; listScope?: string }) {
  const s = p.s;
  const h = s.logState;
  const failure = computed(() => {
    const result = h.detail();
    return result && !result.ok ? result.error : undefined;
  });
  const showRaw = createDiagnosticsToggle(() => failure());
  const hasCurrent = computed(() => !!h.current());
  const hasInfo = computed(() => !!h.info());
  const waiting = computed(() => (hasCurrent() || h.pending()) && !failure() && !hasInfo());
  const showDetailSkeleton = delayedLoading(waiting);
  const hasFile = computed(() => !!h.file());
  const pendingParents = computed(() => h.current()?.parents ?? []);
  const pendingMergeCommit = computed(() => pendingParents().length > 1);
  const isMergeCommit = computed(() => (h.info()?.commit.parentIds.length ?? 0) > 1);
  const displayedFile = computed(() => h.patch()?.file ?? h.file());
  const base = computed(() => h.info()?.parentId ? "父提交 " + shortSha(h.info()!.parentId) : "空目录");
  const commitRevision = () => h.info()?.commit.id;
  return (
    <View style={{ ...fill, backgroundColor: c().contentBg }}>
      <If when={hasCurrent()}>
        <CommitContextBar s={s} />
      </If>
      {waiting() ? (
        <SkeletonGroup
          testID={showDetailSkeleton() ? "historyDetailSkeleton" : "historyDetailPlaceholder"}
          label={showDetailSkeleton() ? "正在读取提交差异" : undefined}
          style={fill}
        >
          <If when={pendingMergeCommit()}>
            <SkeletonDecorative
              style={{
                ...row,
                flexWrap: "wrap",
                minHeight: 34,
                paddingHorizontal: dim.pad,
                paddingVertical: 5,
                gap: 6,
                backgroundColor: c().subToolbarBg,
                borderBottomWidth: 1,
                borderColor: c().line,
                flexShrink: 0,
              }}
            >
              <Text style={{ ...textToken("captionStrong", c().ink3), numberOfLines: 1, flexShrink: 0 }}>
                合并提交对比基准
              </Text>
              <View style={{ ...row, flexWrap: "wrap", gap: 4, minWidth: 0, flexShrink: 1 }}>
                <Each of={pendingParents()} key="index">
                  {(parentId, idx) => (
                    <View
                      style={{
                        ...row,
                        height: scaledControlHeight("xs"),
                        paddingHorizontal: controlSize.xs.paddingHorizontal,
                        borderRadius: controlSize.xs.radius,
                        borderCurve: "continuous",
                        borderWidth: 1,
                        borderColor: c().line,
                        backgroundColor: c().contentBg,
                        flexShrink: 0,
                      }}
                    >
                      <Text style={{ ...textToken("mono", c().ink3), numberOfLines: 1 }}>
                        {`父提交 #${idx() + 1} (${shortSha(parentId())})`}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </SkeletonDecorative>
          </If>
          <View style={{ ...fill, flexDirection: "row" }}>
            <View
              style={{
                width: s.left(),
                borderRightWidth: 1,
                borderColor: c().line,
                backgroundColor: c().contentBg,
                flexShrink: 0,
              }}
            >
              <FileListSkeleton
                testID={showDetailSkeleton() ? "fileListSkeleton" : "fileListPlaceholder"}
                tree={s.pref().historyTree}
                selectable={false}
                animate={showDetailSkeleton()}
                paddingTop={6}
                style={fill}
              />
            </View>
            <DiffPaneSkeleton
              split={s.pref().split}
              codeFontSize={s.codeFontSize()}
              animate={showDetailSkeleton()}
            />
          </View>
        </SkeletonGroup>
      ) : !hasCurrent() ? (
        <EmptyState illustration="diff" label="选择上方提交查看变更文件与差异" style={fill} />
      ) : failure() ? (
        <Banner tone="danger" style={{ gap: 6 }}>
          <View style={{ ...row, gap: 10 }}>
            <View style={{ ...fill, gap: 2 }}>
              <Text style={textToken("captionStrong", c().dangerInk)}>{failure()!.reason}</Text>
              {failure()!.nextStep ? (
                <Text style={textToken("caption", c().ink2)}>{failure()!.nextStep}</Text>
              ) : null}
            </View>
            {failure()!.diagnostics ? (
              <Btn
                id="toggleHistoryDetailDiagnostics"
                label={showRaw() ? "收起原始输出" : "查看原始输出"}
                size={12}
                framed
                density="sm" style={{ backgroundColor: c().surface }}
                onPress={() => showRaw.set(!showRaw())}
              />
            ) : null}
            <Btn
              id="retryHistoryDetail"
              label="重试读取详情"
              size={12}
              framed
              density="sm" style={{ backgroundColor: c().surface }}
              onPress={h.retryDetail}
            />
          </View>
          <DiagnosticsBox open={showRaw()} text={failure()!.diagnostics} />
        </Banner>
      ) : (
        <View style={fill}>
          <If when={isMergeCommit()}>
            <View
              testID="mergeParentBar"
              style={{
                ...row,
                flexWrap: "wrap",
                minHeight: 34,
                paddingHorizontal: dim.pad,
                paddingVertical: 5,
                gap: 6,
                backgroundColor: c().subToolbarBg,
                borderBottomWidth: 1,
                borderColor: c().line,
              }}
            >
              <Text style={{ ...textToken("captionStrong", c().ink3), numberOfLines: 1, flexShrink: 0 }}>
                合并提交对比基准
              </Text>
              <View style={{ ...row, flexWrap: "wrap", gap: 4, minWidth: 0, flexShrink: 1 }}>
                <Each of={h.info()?.commit.parentIds ?? []} key="index">
                  {(parentId, idx) => {
                    const active = () => h.info()?.parentId === parentId();
                    return (
                      <Btn
                        id={"mergeParent-" + idx()}
                        label={`父提交 #${idx() + 1} (${shortSha(parentId())})`}
                        size={12}
                        density="xs"
                        framed={!active()}
                        selected={active()}
                        style={{ flexShrink: 0, backgroundColor: active() ? c().selected : c().contentBg }}
                        onPress={() => h.selectParent(parentId())}
                      />
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>
          <ResizablePanelGroup
            axis="horizontal"
            style={fill}
            handleStyle={{ backgroundColor: "transparent", width: 6 }}
            handleThumbClass="opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-150"
            handleThumbStyle={{ width: 2, height: "100%", borderRadius: 1, backgroundColor: c().accentBorder }}
            handleAccessibilityLabel="调整提交文件栏宽度"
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
              <Files
                s={s}
                items={h.files()}
                active={h.file()}
                readOnly
                loading={h.detailLoading()}
                select={(f) => h.path.set(pathOf(f))}
                scope={p.listScope ?? `${s.settledRepo()}:h`}
                revision={commitRevision()}
              />
            </ResizablePanel>
            <ResizablePanel minSize={320}>
              <If when={hasFile()} else={<EmptyState label="此提交没有文件改动" style={fill} />}>
                <Patch
                  s={s}
                  path={displayedFile() ? pathOf(displayedFile()!) : ""}
                  switching={
                    displayedFile() !== h.file() ||
                    (h.patch()?.fullContext ?? false) !== h.fullContext() ||
                    !!h.patch()?.large !== h.largeDiff() ||
                    (h.patch()?.parentId ?? null) !== (h.info()?.parentId ?? null)
                  }
                  status={displayedFile()?.status}
                  readOnly
                  fullContext={h.fullContext()}
                  onToggleFullContext={h.toggleFullContext}
                  largeDiff={h.largeDiff()}
                  largeDiffLoading={!!h.patch()?.large !== h.largeDiff()}
                  onToggleLargeDiff={h.canLoadLarge ? h.toggleLargeDiff : undefined}
                  result={h.patch()?.response}
                  retry={h.retryPatch}
                  labels={["修改前 · " + base(), "修改后 · 当前提交"]}
                  emptyHint={displayedFile() ? historyEmptyHint(displayedFile()!) : undefined}
                />
              </If>
            </ResizablePanel>
          </ResizablePanelGroup>
        </View>
      )}
    </View>
  );
}
