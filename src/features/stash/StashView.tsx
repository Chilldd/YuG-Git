import { formatLocalDateTime } from "../../contracts/history";
import { computed, effect, signal, untracked, View, windowSize } from "nsh";
import { FadeLabel, delayedLoading } from "../../ui/motion";
import { hasTextPatch } from "../../contracts/diff";
import { splitGitPath, stashFileKey } from "../../contracts/git";
import type { State } from "../../app/state";
import { dim, fill, palette as c, row, scaledControlHeight, textToken } from "../../design/theme";
import { createDiagnosticsToggle, DiagnosticsBox } from "../../ui/diagnostics";
import {
  Badge,
  Btn,
  PageHeader,
  ResizablePanel,
  ResizablePanelGroup,
  SectionHeading,
} from "../../ui/controls";
import type { DiffPreviewState } from "../../ui/diff";
import {
  StashCreateBar,
  StashDetailPanel,
  StashEntryList,
  StashFeedbackBar,
} from "./Panels";

export function StashView(props: { s: State }) {
  const s = props.s;
  const st = s.stashState;
  const message = signal("");
  const includeUntracked = signal(true);
  const diffLayout = signal<"split" | "unified">("unified");
  const diffStats = signal({ added: 0, deleted: 0 });
  const listWidth = signal(296);
  const focusMessage = signal(false);
  const showRawDiffError = createDiagnosticsToggle(() => st.fileDiff());
  let lastFocusSeq = untracked(() => s.stashFocusRequestSeq());
  effect(() => {
    const seq = s.stashFocusRequestSeq();
    if (seq !== lastFocusSeq) {
      lastFocusSeq = seq;
      focusMessage.set(false);
      queueMicrotask(() => focusMessage.set(true));
    }
  });

  const detailError = computed(() => {
    const res = st.detail();
    return res && !res.ok ? res.error : undefined;
  });

  const diffError = computed(() => {
    const res = st.fileDiff();
    return res && !res.ok ? res.error : undefined;
  });

  const patchContent = computed(() => {
    const res = st.fileDiff();
    return res?.ok && hasTextPatch(res.value) ? res.value : undefined;
  });

  const nonTextContent = computed(() => {
    const res = st.fileDiff();
    return res?.ok && !hasTextPatch(res.value) ? res.value : undefined;
  });
  const showFileDiffSkeleton = delayedLoading(() => st.fileDiffLoading());

  const canSplit = () => {
    const file = st.selectedFile();
    const available = windowSize().width - (s.sidebarCollapsed() ? dim.navSidebarCollapsed : dim.navSidebar) - listWidth();
    return !!file && file.status !== "A" && file.status !== "D" && available >= 480;
  };
  const fileListMaxHeight = () => Math.min(200, Math.max(120, Math.round(windowSize().height * 0.25)));

  function create() {
    if (st.blocked()) return;
    void st.create(message(), includeUntracked()).then((ok) => {
      if (ok) message.set("");
    });
  }

  const entryViews = computed(() =>
    st.entries().map((entry) => ({
      ...entry,
      createdLabel: formatLocalDateTime(entry.createdAt),
    })),
  );

  const fileViews = computed(() =>
    st.detailFiles().map((file) => ({
      key: stashFileKey(file),
      name: splitGitPath(file.path).name,
      path: file.path,
      originalPath: file.originalPath,
      status: file.status,
      source: file.source,
    })),
  );

  const confirmTargetView = computed(() => {
    const target = st.confirmTarget();
    if (!target) return undefined;
    const entry = entryViews().find((item) => item.commitId === target.entry.commitId);
    return entry ? { kind: target.kind, entry } : undefined;
  });

  const stashVisualFeedback = computed(() => {
    const change = s.visualChange();
    if (!change || change.kind !== "stash") return undefined;
    const stashIds = change.targets
      .filter((target): target is { readonly type: "stash"; readonly id: string } => target.type === "stash")
      .map((target) => target.id);
    if (!stashIds.length) return undefined;
    return { id: change.id, kind: change.kind, stashIds };
  });

  const previewState = (): DiffPreviewState => {
    if (st.fileDiffLoading()) return showFileDiffSkeleton() ? { kind: "loading" } : { kind: "idle" };
    if (diffError()) {
      const err = diffError()!;
      return {
        kind: "error",
        title: err.reason || "差异读取失败",
        detail: err.nextStep,
        action: (
          <View style={{ alignItems: "center", gap: 8, width: "100%", maxWidth: 460, paddingTop: 4 }}>
            <View style={{ ...row, gap: 8 }}>
              <Btn
                id="retryStashDiff"
                label="重新读取差异"
                framed
                density="sm"
                style={{ backgroundColor: c().surface }}
                onPress={st.retryFileDiff}
              />
              {err.diagnostics ? (
                <Btn
                  id="toggleStashDiffDiagnostics"
                  label={showRawDiffError() ? "收起原始输出" : "查看原始输出"}
                  framed
                  density="sm"
                  style={{ backgroundColor: c().surface }}
                  onPress={() => showRawDiffError.set(!showRawDiffError())}
                />
              ) : null}
            </View>
            <DiagnosticsBox open={showRawDiffError()} text={err.diagnostics} style={{ width: "100%" }} />
          </View>
        ),
      };
    }
    if (nonTextContent()) {
      return { kind: "nonText", text: nonTextContent()!.text || "无文本差异可预览" };
    }
    if (patchContent()) {
      return {
        kind: "patch",
        text: patchContent()!.text ?? "",
        truncated: !!patchContent()!.truncated,
        truncatedMessage: "差异过长，仅显示前 128 KiB 预览部分",
      };
    }
    return { kind: "empty", title: "选择文件以查看差异" };
  };

  function selectFileByKey(key: string) {
    const file = st.detailFiles().find((item) => stashFileKey(item) === key);
    if (file) st.selectFile(file);
  }

  return (
    <View testID="stashPage" style={{ ...fill, backgroundColor: c().contentBg }}>
      <PageHeader testID="stashHeader">
        <View style={{ ...row, gap: 8, ...s.headerMotion }}>
          <SectionHeading level={1} style={textToken("pageTitle", c().ink)}>
            暂存箱
          </SectionHeading>
          <FadeLabel value={String(st.count())}>
            <Badge label={String(st.count())} mono />
          </FadeLabel>
        </View>
        <View style={fill} />
        <Btn
          id="refreshStashes"
          icon="refresh"
          label="刷新"
          tip="刷新暂存列表"
          framed
          busy={st.loading()}
          disabled={st.loading() || st.busy() || st.blocked()}
          density="md"
          style={{
            height: scaledControlHeight("md"),
            paddingHorizontal: 10,
            backgroundColor: c().secondaryBtnBg,
            borderColor: c().secondaryBtnBorder,
          }}
          onPress={() => void st.refreshList(false)}
        />
      </PageHeader>

      <StashCreateBar
        message={message}
        includeUntracked={includeUntracked}
        focusMessage={focusMessage}
        creating={st.creating}
        busy={st.busy}
        blocked={st.blocked}
        onCreate={create}
      />
      <StashFeedbackBar feedback={st.feedback} onDismiss={() => st.feedback.set(undefined)} />

      <ResizablePanelGroup
        axis="horizontal"
        style={fill}
        handleStyle={{ backgroundColor: "transparent", width: 6 }}
        handleThumbClass="opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-150"
        handleThumbStyle={{ width: 2, height: "100%", borderRadius: 1, backgroundColor: c().accentBorder }}
        handleAccessibilityLabel="调整暂存列表宽度"
      >
        <ResizablePanel
          size={listWidth()}
          minSize={240}
          maxSize={460}
          onResize={(e) => listWidth.set(Math.round(e.size))}
        >
          <StashEntryList
            entries={entryViews}
            loading={st.loading}
            errorReason={() => st.error()?.reason}
            selectedEntryCommitId={() => st.selectedEntry()?.commitId}
            pendingAction={st.pendingAction}
            confirmTarget={confirmTargetView}
            visualFeedback={stashVisualFeedback}
            busy={st.busy}
            blocked={st.blocked}
            onRetry={() => void st.refreshList(false)}
            onSelect={st.selectEntry}
            onApply={(entry) => void st.apply(entry)}
            onRequestPop={(entry) => st.requestPop(entry)}
            onRequestDrop={(entry) => st.requestDrop(entry)}
            onConfirmAction={() => void st.confirmAction()}
            onCancelConfirm={st.cancelConfirm}
          />
        </ResizablePanel>
        <ResizablePanel minSize={320}>
          <StashDetailPanel
            scope={s.settledRepo()}
            selectedCommitId={() => st.selectedEntry()?.commitId ?? ""}
            hasSelection={() => !!st.selectedEntry()}
            detailLoading={st.detailLoading}
            detailError={detailError}
            onRetryDetail={st.retryDetail}
            files={fileViews}
            selectedFileKey={() => {
              const file = st.selectedFile();
              return file ? stashFileKey(file) : undefined;
            }}
            selectedFilePath={() => st.selectedFile()?.path}
            onSelectFile={selectFileByKey}
            preview={previewState}
            softWrap={() => s.pref().wrap}
            codeFontSize={() => s.codeFontSize()}
            layout={diffLayout}
            onLayoutChange={(next) => diffLayout.set(next)}
            canSplit={canSplit}
            diffStats={diffStats}
            onStatsChange={(stats) => diffStats.set(stats)}
            fileListMaxHeight={fileListMaxHeight()}
          />
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
