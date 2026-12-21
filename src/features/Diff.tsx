import { Collapse, Motion, delayedLoading, feedback } from "../ui/motion";
import { hasTextPatch, type DiffContent } from "../contracts/diff";
import { formatHeadSummary, pathOf, splitGitPath, type Change, type Commit, type FileStatus, type ServiceResult } from "../contracts/git";
import { computed, linkedSignal, Text, View, signal, type JSX } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, border, controlSize, font, monoFont, dim, row, fill } from "../design/theme";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { Banner, Btn, CodeDiffView, DiffStat, FocusableRow, Icon, PanelHeader, SectionHeading, Segmented } from "../ui/controls";

const willDeleteOnDiscard = (file?: FileStatus) =>
  !!file && (file.state.kind === "untracked" || file.state.index === "added");

function DiscardConfirmBanner(p: { s: State; path: string; willDelete?: boolean }) {
  return (
    <Banner style={{ ...row, gap: 8 }}>
      <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500, ...fill }}>
        {p.willDelete ? "将永久删除该新增文件，此操作无法恢复。" : "将丢弃该文件的全部未提交改动（含已暂存部分），此操作无法恢复。"}
      </Text>
      <Btn label={t("cancel")} size={12} framed disabled={!!p.s.busy()} density="sm" onPress={() => p.s.cancelDiscard()} />
      <Btn id="confirmDiscard" label="确认撤销" size={12} main disabled={!!p.s.busy()} density="sm" onPress={() => void p.s.discardFile(p.path)} />
    </Banner>
  );
}

function PathButton(p: { s: State; path: string; testID?: string }) {
  const parts = () => splitGitPath(p.path);
  return (
    <FocusableRow
      id={p.testID ?? "diffPath"}
      role="button"
      focusable={!!p.path}
      accessibilityLabel={"复制路径 " + p.path}
      tooltip={p.path || undefined}
      onPress={() => { if (p.path) void p.s.copy(p.path); }}
      style={{
        ...row, minHeight: dim.minTarget, paddingHorizontal: 5, paddingVertical: 3, marginLeft: -5,
        borderRadius: dim.radiusSm, borderCurve: "continuous",
        cursor: p.path ? "pointer" : "default", flexShrink: 1, minWidth: 0,
        ...feedback("row", "background-color"),
      }}
      hoverStyle={p.path ? { backgroundColor: c().hover } : undefined}
    >
      <Text style={{ ...monoFont(12, c().ink3), lineHeight: 17, numberOfLines: 1, textOverflow: "ellipsis-middle", flexShrink: 1 }}>
        {parts().dir ? parts().dir + "/" : ""}
        <Text style={{ fontSize: 13, lineHeight: 17, color: c().ink, fontWeight: 600 }}>{parts().name}</Text>
      </Text>
    </FocusableRow>
  );
}

type EmptyPatchHint = { title: string; detail?: string };
type ComparisonTabs = { options: readonly string[]; active: number; onSelect: (index: number) => void };

function statusBannerLabel(status: Change["status"]): string {
  const labels: Record<string, string> = {
    A: "新增文件 · 展示完整内容",
    D: "已删除文件 · 展示删除前内容",
    R: "已重命名文件 · 展示改动内容",
    C: "已复制文件 · 展示改动内容",
    T: "类型变更文件 · 展示改动内容",
  };
  return labels[status] ?? "";
}
const statusBannerBg = (status: Change["status"]) => (status === "A" ? c().addBg : status === "D" ? c().delBg : c().warnBg);
const statusBannerInk = (status: Change["status"]) => (status === "A" ? c().addInk : status === "D" ? c().delInk : c().warnInk);

function DiffChrome(p: {
  s: State; path: string; fileStatus?: FileStatus; commit?: Commit; readOnly?: boolean;
  asking: boolean; switching?: boolean; showHeader?: boolean;
  headerExtra?: () => JSX.Element | null; children: JSX.Element | (JSX.Element | null)[];
}) {
  const s = p.s;
  const discardBlocked = computed(() => s.discardBlockReason(p.fileStatus));
  const showConflict = () => !p.commit && !p.readOnly && p.fileStatus?.state.kind === "unmerged";
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {p.showHeader === false ? null : (
        <PanelHeader>
          {p.commit ? (
            <View style={{ ...row, flexShrink: 1, minWidth: 0, gap: 8 }}>
              <SectionHeading
                level={2}
                accessibilityLabel={p.commit.subject}
                tooltip={p.commit.subject}
                style={{ flexShrink: 1, ...font(13.5, c().ink), fontWeight: 600, numberOfLines: 2 }}
              >
                {p.commit.subject}
              </SectionHeading>
              <Btn
                id="copyCommitSha"
                accessibilityLabel={"复制提交 " + p.commit.sha}
                tip="复制完整提交 SHA"
                style={{ height: controlSize.xs.height, paddingHorizontal: 6, borderRadius: dim.radiusSm, flexShrink: 0 }}
                onPress={() => void s.copy(p.commit!.fullSha)}
              >
                <Text style={{ ...monoFont(11.5, c().ink3), fontWeight: 400, numberOfLines: 1 }}>{p.commit.sha}</Text>
              </Btn>
            </View>
          ) : (
            <PathButton s={s} path={p.path} />
          )}
          {p.headerExtra?.() ?? null}
          {!p.commit && !p.readOnly ? (
            <Btn
              id="discardFile"
              label={t("discard")}
              tip={discardBlocked() ?? undefined}
              disabled={!!p.switching || !s.capabilities.discard || !!s.busy() || !!discardBlocked()}
              size={12}
              color={c().delInk}
              density="sm" style={{ paddingHorizontal: 9 }}
              onPress={() => s.requestDiscard(p.path)}
            />
          ) : null}
        </PanelHeader>
      )}
      <Collapse open={p.asking}>
        <DiscardConfirmBanner s={s} path={p.path} willDelete={willDeleteOnDiscard(p.fileStatus)} />
      </Collapse>
      {showConflict() ? (
        <Banner tone="danger" style={{ ...row, gap: 10 }}>
          <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
            此文件存在合并冲突，请在编辑器中解决。
          </Text>
          <Btn
            id="copyConflictPath"
            label={t("copy")}
            size={12}
            framed
            density="sm" style={{ backgroundColor: c().surface }}
            onPress={() => void s.copy(p.path)}
          />
        </Banner>
      ) : null}
      {p.children}
    </View>
  );
}

export function Diff(p: {
  s: State; file?: Change; fileStatus?: FileStatus; commit?: Commit; labels?: string[];
  readOnly?: boolean; switching?: boolean; fullContext?: boolean; canExpandContext?: boolean;
  onToggleFullContext?: () => void; comparisonTabs?: ComparisonTabs;
}) {
  const s = p.s,
    stats = signal({ added: 0, deleted: 0 });
  const hasFile = computed(() => !!p.file);
  const showLoading = delayedLoading(() => !!p.switching);
  const fileKey = computed(() => (p.file ? pathOf(p.file) : ""));
  const localExpanded = linkedSignal(() => { fileKey(); void p.commit?.fullSha; return false; });
  const asking = computed(() => !p.commit && !p.readOnly && !!fileKey() && s.discardTarget() === fileKey());
  const supportsSplit = computed(() => !!p.file && p.file.status !== "A" && p.file.status !== "D");
  const split = computed(() => supportsSplit() && s.pref().split);
  const isExpanded = computed(() => (p.onToggleFullContext ? !!p.fullContext : localExpanded()));
  const canExpand = computed(() => p.onToggleFullContext ? !!p.canExpandContext : !!p.file?.expandedPatch && supportsSplit());
  function toggleExpand() {
    if (p.onToggleFullContext) p.onToggleFullContext();
    else localExpanded.set(!localExpanded());
  }
  const diffBodyKey = computed(
    () =>
      `${fileKey()}:${split() ? "s" : "u"}:${p.labels?.join("|") ?? ""}:${p.commit?.fullSha ?? ""}:${isExpanded() ? "e" : "c"}`,
  );

  function content() {
    const f = () => p.file!;
    const currentPatch = () =>
      !p.onToggleFullContext && localExpanded() && f().expandedPatch ? f().expandedPatch! : f().patch;
    // 切换文件时重建原生差异视图，避免沿用上一份补丁的高亮状态。
    function renderPatch(path: string) {
      if (!path) return null;
      // 同一份补丁的所有分隔行共享标题，避免逐行扫描整个文件。
      const headers = computed(() => currentPatch().match(/^@@.*$/gm));
      return (
        <CodeDiffView
          onStatsChange={(next) => stats.set(next)}
          patch={currentPatch()}
          renderSeparator={(sep) => (
            <View
              style={{
                ...row,
                height: Math.max(dim.line + 4, 28),
                paddingHorizontal: 16,
                backgroundColor: c().chrome,
                borderTopWidth: 1,
                borderBottomWidth: 1,
                borderColor: c().lineSoft,
                gap: 10,
              }}
            >
              <Text style={{ ...fill, ...monoFont(11.5, c().ink3), numberOfLines: 1 }}>
                {headers()?.[sep.gap] ?? sep.header}
              </Text>
              {canExpand() && !isExpanded() && (p.onToggleFullContext || sep.gap > 0) ? (
                <Btn
                  label="展开省略的上下文"
                  size={11.5}
                  density="xs"
                  onPress={toggleExpand}
                />
              ) : null}
            </View>
          )}
          language={path}
          layout={split() ? "split" : "unified"}
          softWrap={s.pref().wrap}
        />
      );
    }

    return (
      <DiffChrome
        s={s}
        path={fileKey()}
        fileStatus={p.fileStatus}
        commit={p.commit}
        readOnly={p.readOnly}
        asking={asking()}
        switching={p.switching}
        headerExtra={() => (
          <>
            <DiffStat added={stats().added} deleted={stats().deleted} />
            {showLoading() ? (
              <Text role="status" accessibilityLiveRegion="polite" style={font(12, c().ink2)}>
                正在读取差异…
              </Text>
            ) : null}
            <View style={fill} />
            {p.comparisonTabs ? <Segmented accessibilityLabel="差异比较范围" options={p.comparisonTabs.options} active={p.comparisonTabs.active} onSelect={p.comparisonTabs.onSelect} /> : null}
            {supportsSplit() ? <Segmented accessibilityLabel="差异视图布局" options={[t("split"), t("unified")]} active={split() ? 0 : 1} onSelect={(i) => s.save({ split: i === 0 })} /> : null}
            {canExpand() ? <Btn id="toggleFullContext" icon="expand" label={isExpanded() ? "默认上下文" : "完整上下文"} size={12} selected={isExpanded()} pressed={isExpanded()} density="sm" style={{ paddingHorizontal: 9 }} onPress={toggleExpand} /> : null}
            <Btn label={t("wrap")} size={12} selected={s.pref().wrap} pressed={s.pref().wrap} density="sm" style={{ paddingHorizontal: 9 }} onPress={() => s.save({ wrap: !s.pref().wrap })} />
          </>
        )}
      >
<Motion scene="diff" value={diffBodyKey()} style={fill}>
          <View style={fill}>
            {p.commit ? (
              <View
                style={{
                  ...row,
                  paddingHorizontal: 16,
                  paddingVertical: 4,
                  minHeight: 32,
                  gap: 10,
                  flexWrap: "wrap",
                  backgroundColor: c().chrome,
                  borderBottomWidth: 1,
                  borderColor: c().lineSoft,
                }}
              >
                <Text
                  tooltip={p.commit.author}
                  accessibilityLabel={"作者 " + p.commit.author}
                  style={{ ...font(12, c().ink2), fontWeight: 500, flexShrink: 0 }}
                >
                  {p.commit.author}
                </Text>
                <Text style={{ ...font(11.5, c().ink3), flexShrink: 0 }}>·</Text>
                <Text
                  tooltip={p.commit.date}
                  accessibilityLabel={"提交时间 " + p.commit.date}
                  style={{ ...monoFont(11.5, c().ink3), flexShrink: 0 }}
                >
                  {p.commit.date}
                </Text>
                <View style={{ width: 1, height: 11, backgroundColor: c().line, flexShrink: 0 }} />
                <View style={{ ...row, ...fill, minWidth: 120 }}>
                  <PathButton s={s} path={fileKey()} testID="diffCommitPath" />
                </View>
              </View>
            ) : null}
            {split() ? (
              <View
                style={{
                  ...row,
                  height: controlSize.md.height,
                  backgroundColor: c().chrome,
                  borderBottomWidth: 1,
                  borderColor: c().line,
                }}
              >
                {(p.labels ?? (p.commit ? ["修改前 · 父提交", "修改后 · 当前提交"] : ["修改前 · HEAD", "修改后 · 工作区"])).map(
                  (label, idx) => (
                    <View
                      style={{
                        ...row,
                        ...fill,
                        height: "100%",
                        paddingLeft: 16,
                        gap: 6,
                        borderLeftWidth: idx === 1 ? 1 : 0,
                        borderColor: c().line,
                      }}
                    >
                      <View
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: 3,
                          backgroundColor: idx === 0 ? c().delBar : c().addBar,
                        }}
                      />
                      <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>{label}</Text>
                    </View>
                  ),
                )}
              </View>
            ) : p.file && p.file.status !== "M" ? (
              <View
                style={{
                  ...row,
                  paddingHorizontal: 16,
                  height: controlSize.lg.height,
                  gap: 7,
                  backgroundColor: statusBannerBg(p.file.status),
                  borderBottomWidth: 1,
                  borderColor: c().lineSoft,
                }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: statusBannerInk(p.file.status),
                  }}
                />
                <Text style={{ ...font(12, statusBannerInk(p.file.status)), fontWeight: 500 }}>
                  {statusBannerLabel(p.file.status)}
                </Text>
              </View>
            ) : null}
            {renderPatch(fileKey())}
          </View>
        </Motion>
      </DiffChrome>
    );
  }

  return (
    <View style={fill}>
      {hasFile() ? (
        content()
      ) : (
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12, padding: 36 }}>
          <Icon name="check" size={16} color={c().accent} />
          <View style={{ width: 24, height: 1, backgroundColor: c().lineStrong, marginVertical: 2 }} />
          <SectionHeading level={2} style={{ ...font(16.5, c().ink), fontWeight: 500, letterSpacing: -0.2 }}>
            {s.history() ? "暂无可预览的改动" : t("empty")}
          </SectionHeading>
          {!s.history() && s.overview()?.head ? (
            <Text style={{ ...font(12, c().ink3), textAlign: "center" }}>
              {(() => {
                const head = s.overview()!.head;
                const summary = formatHeadSummary(head, true, false, false);
                if (head.kind === "unborn") return `当前分支 ${summary}`;
                if (head.kind === "detached") return `当前处于 ${summary}`;
                return `当前分支 · ${summary}`;
              })()}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}


export function Patch(p: {
  s: State; path: string; switching: boolean; fileStatus?: FileStatus; readOnly?: boolean;
  result?: ServiceResult<DiffContent>; retry: () => void; labels: string[]; emptyHint?: EmptyPatchHint;
  status?: Change["status"]; fullContext?: boolean; onToggleFullContext?: () => void;
  comparisonTabs?: ComparisonTabs;
}) {
  const isReadOnly = computed(() => p.readOnly ?? p.s.history());
  const showRaw = createDiagnosticsToggle(() => p.result);
  const content = computed(() => p.result?.ok ? p.result.value : undefined);
  const diffError = computed(() => (p.result && !p.result.ok ? p.result.error : undefined));
  const status = () => p.status ?? "M";
  const canExpandContext = computed(() =>
    p.s.capabilities.diffContextExpand && !!p.onToggleFullContext && content()?.kind === "text" && status() !== "A" && status() !== "D",
  );
  const patch = computed(() => {
    const value = content();
    if (!value || !hasTextPatch(value)) return undefined;
    return { ...splitGitPath(p.path), path: p.path, checked: false, status: status(), patch: value.text };
  });
  const hasPatch = computed(() => !!patch());
  const asking = computed(() => !isReadOnly() && !!p.path && p.s.discardTarget() === p.path);
  const emptyTitle = () => {
    if (!p.result) return "正在读取差异…";
    if (!p.result.ok) return p.result.error.reason;
    if (content()?.kind === "text") return p.emptyHint?.title ?? "没有文本行变化";
    return content()?.text ?? "";
  };
  const emptyDetail = () =>
    p.result?.ok && content()?.kind === "text" ? p.emptyHint?.detail : undefined;
  return (
    <View style={fill}>
      {content()?.truncated ? (
        p.fullContext && p.onToggleFullContext ? (
          <Banner style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12, c().warnInk) }}>
              完整上下文超过 128 KiB 预览上限，可能未包含文件后部改动
            </Text>
            <Btn id="collapseFullContext" label="收起上下文" size={12} framed density="sm" style={{ backgroundColor: c().surface }} onPress={p.onToggleFullContext} />
          </Banner>
        ) : (
          <Banner><Text style={font(12, c().warnInk)}>差异过长，仅显示前 128 KiB，统计仅包含预览部分</Text></Banner>
        )
      ) : null}
      {hasPatch() ? (
        <Diff
          s={p.s}
          file={patch()}
          switching={p.switching}
          fileStatus={p.fileStatus}
          labels={p.labels}
          readOnly={isReadOnly()}
          fullContext={p.fullContext}
          canExpandContext={canExpandContext()}
          onToggleFullContext={p.onToggleFullContext}
          comparisonTabs={p.comparisonTabs}
        />
      ) : (
        <DiffChrome
          s={p.s}
          path={p.path}
          fileStatus={p.fileStatus}
          readOnly={isReadOnly()}
          asking={asking()}
          showHeader={!isReadOnly() && !!p.path}
          headerExtra={() => (
            <>
              <View style={fill} />
              {p.comparisonTabs ? (
                <Segmented
                  accessibilityLabel="差异比较范围"
                  options={p.comparisonTabs.options}
                  active={p.comparisonTabs.active}
                  onSelect={p.comparisonTabs.onSelect}
                />
              ) : null}
            </>
          )}
        >
          <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 28, gap: 8 }}>
            <Text
              tooltip={p.path}
              accessibilityLabel={p.path}
              style={{ ...monoFont(11.5, c().ink3), numberOfLines: 2, maxWidth: "85%", textOverflow: "ellipsis-middle", textAlign: "center" }}
            >
              {p.path}
            </Text>
            <View style={{ width: 22, height: 1, backgroundColor: c().lineStrong, marginVertical: 1 }} />
            <Text
              role={diffError() ? "alert" : "status"}
              accessibilityLiveRegion={diffError() ? "assertive" : "polite"}
              style={{ ...font(15, diffError() ? c().dangerInk : c().ink), fontWeight: 500, letterSpacing: -0.15 }}
            >
              {emptyTitle()}
            </Text>
            {diffError()?.nextStep ? (
              <Text style={{ ...font(12.5, c().ink2), lineHeight: 18, maxWidth: 460, textAlign: "center" }}>
                {diffError()!.nextStep}
              </Text>
            ) : emptyDetail() ? (
              <Text style={{ ...font(12, c().ink3), textAlign: "center" }}>{emptyDetail()}</Text>
            ) : null}
            {diffError() ? (
              <View style={{ alignItems: "center", gap: 8, width: "100%", maxWidth: 520, paddingTop: 4 }}>
                <View style={{ ...row, gap: 8 }}>
                  <Btn id="retryDiff" label="重新读取差异" framed onPress={p.retry} />
                  {diffError()!.diagnostics ? (
                    <Btn id="toggleDiffDiagnostics" label={showRaw() ? "收起原始输出" : "查看原始输出"} framed onPress={() => showRaw.set(!showRaw())} />
                  ) : null}
                </View>
                <DiagnosticsBox open={showRaw()} text={diffError()!.diagnostics} style={{ width: "100%" }} />
              </View>
            ) : null}
          </View>
        </DiffChrome>
      )}
    </View>
  );
}
