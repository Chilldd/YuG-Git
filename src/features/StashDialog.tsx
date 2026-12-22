import { formatLocalDateTime } from "../contracts/history";
import { computed, signal, View } from "nsh";
import { hasTextPatch } from "../contracts/diff";
import { splitGitPath, stashFileKey } from "../contracts/git";
import type { State } from "../app/state";
import { controlSize, dim, fill, font, palette as c, row } from "../design/theme";
import { Badge, Btn, Icon, ModalDialog, SectionHeading } from "../ui/controls";
import type { DiffPreviewState } from "../ui/diff";
import {
  StashCreateBar,
  StashDetailPanel,
  StashDropConfirmBar,
  StashEntryList,
  StashFeedbackBar,
} from "../ui/stash";

export function StashDialog(props: { s: State }) {
  const s = props.s;
  const st = s.stashState;
  const message = signal("");
  const includeUntracked = signal(true);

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

  const previewState = (): DiffPreviewState => {
    if (st.fileDiffLoading()) return { kind: "loading" };
    if (diffError()) {
      return { kind: "error", title: diffError()!.reason || "差异读取失败" };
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
    <ModalDialog
      role="dialog"
      title="暂存箱"
      description={`共 ${st.count()} 条暂存记录`}
      hideHeading
      open={st.open()}
      onOpenChange={(e) => {
        if (!e.open) st.closeDialog();
      }}
      surfaceStyle={{
        width: 820,
        height: 560,
        padding: 0,
        gap: 0,
      }}
    >
      <View testID="stashDialog" style={fill}>
        <View
          style={{
            ...row,
            height: dim.bar,
            paddingHorizontal: 16,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: c().line,
            backgroundColor: c().chrome,
          }}
        >
          <Icon name="stash" size={14} color={c().ink} />
          <SectionHeading level={2} style={{ ...font(14, c().ink), fontWeight: 600 }}>暂存箱</SectionHeading>
          <Badge label={String(st.count())} mono />
          <View style={fill} />
          <Btn
            id="refreshStashes"
            icon="refresh"
            tip="刷新暂存列表"
            busy={st.loading()}
            disabled={st.loading() || (st.busy() || st.blocked())}
            density="sm"
            style={{ width: controlSize.sm.height, paddingHorizontal: 0 }}
            onPress={() => void st.refreshList(false)}
          />
          <Btn
            id="closeStashDialog"
            icon="close"
            tip="关闭暂存箱"
            density="sm"
            style={{ width: controlSize.sm.height, paddingHorizontal: 0 }}
            onPress={st.closeDialog}
          />
        </View>

        <StashCreateBar
          message={message}
          includeUntracked={includeUntracked}
          busy={st.busy}
          blocked={st.blocked}
          onCreate={create}
        />
        <StashFeedbackBar feedback={st.feedback} onDismiss={() => st.feedback.set(undefined)} />
        <StashDropConfirmBar
          target={st.dropTarget}
          busy={st.busy}
          blocked={st.blocked}
          onConfirm={() => void st.confirmDrop()}
          onCancel={st.cancelDrop}
        />

        <View style={{ ...fill, flexDirection: "row" }}>
          <StashEntryList
            entries={entryViews}
            loading={st.loading}
            errorReason={() => st.error()?.reason}
            selectedEntryCommitId={() => st.selectedEntry()?.commitId}
            busy={st.busy}
            blocked={st.blocked}
            onRetry={() => void st.refreshList(false)}
            onSelect={st.selectEntry}
            onApply={(entry) => void st.apply(entry)}
            onPop={(entry) => void st.pop(entry)}
            onRequestDrop={(entry) => st.requestDrop(entry)}
          />
          <StashDetailPanel
            hasSelection={() => !!st.selectedEntry()}
            detailLoading={st.detailLoading}
            detailErrorReason={() => detailError()?.reason}
            files={fileViews}
            selectedFileKey={() => {
              const file = st.selectedFile();
              return file ? stashFileKey(file) : undefined;
            }}
            selectedFilePath={() => st.selectedFile()?.path}
            onSelectFile={selectFileByKey}
            preview={previewState}
            softWrap={() => s.pref().wrap}
          />
        </View>
      </View>
    </ModalDialog>
  );
}
