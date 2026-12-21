import { Collapse, Motion, delayedLoading, feedback } from "../ui/motion";
import { hasTextPatch, type DiffContent } from "../contracts/diff";
import { splitGitPath, type ServiceResult } from "../contracts/git";
import { computed, Scroll, Text, View, signal, effect } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { pathOf, type Change, type Commit, type FileStatus } from "../contracts/git";
import { palette as c, border, font, monoFont, dim, row, fill } from "../design/theme";
import { Badge, Banner, Btn, CodeDiffView, DiffStat, Icon, PanelHeader, Segmented } from "../ui/controls";

function splitCommitMessage(message: string): { subject: string; body: string } {
  const lines = message.trim().split(/\r?\n/);
  const subject = (lines[0] ?? "").trim();
  const body = lines.slice(1).join("\n").trim();
  return { subject, body };
}

function willDeleteOnDiscard(file?: FileStatus): boolean {
  if (!file) return false;
  return file.state.kind === "untracked" || file.state.index === "added";
}

function DiscardConfirmBanner(p: { s: State; path: string; willDelete?: boolean }) {
  return (
    <Banner style={{ ...row, gap: 8 }}>
      <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500, ...fill }}>
        {p.willDelete
          ? "将永久删除该新增文件，此操作无法恢复。"
          : "将丢弃该文件的全部未提交改动（含已暂存部分），此操作无法恢复。"}
      </Text>
      <Btn
        label={t("cancel")}
        size={12}
        framed
        disabled={!!p.s.busy()}
        style={{ height: 26 }}
        onPress={() => p.s.cancelDiscard()}
      />
      <Btn
        id="confirmDiscard"
        label="确认撤销"
        size={12}
        main
        disabled={!!p.s.busy()}
        style={{ height: 26 }}
        onPress={() => void p.s.discardFile(p.path)}
      />
    </Banner>
  );
}

function PathButton(p: { s: State; path: string; testID?: string }) {
  const parts = () => splitGitPath(p.path);
  return (
    <View
      testID={p.testID ?? "diffPath"}
      role="button"
      focusable={!!p.path}
      accessibilityLabel={"复制路径 " + p.path}
      tooltip={p.path || undefined}
      onPress={() => {
        if (p.path) void p.s.copy(p.path);
      }}
      style={{
        ...row,
        paddingHorizontal: 5,
        paddingVertical: 3,
        marginLeft: -5,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        cursor: p.path ? "pointer" : "default",
        flexShrink: 1,
        minWidth: 0,
        ...feedback("row", "background-color"),
      }}
      hoverStyle={p.path ? { backgroundColor: c().hover } : undefined}
      focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
    >
      <Text
        style={{
          ...monoFont(12, c().ink3),
          lineHeight: 17,
          numberOfLines: 1,
          textOverflow: "ellipsis-middle",
          flexShrink: 1,
        }}
      >
        {parts().dir ? parts().dir + "/" : ""}
        <Text style={{ fontSize: 13, lineHeight: 17, color: c().ink, fontWeight: 600 }}>{parts().name}</Text>
      </Text>
    </View>
  );
}

function statusFallback(file: FileStatus | undefined): Change["status"] {
  if (!file) return "M";
  if (file.state.kind === "untracked") return "A";
  if (file.state.kind === "unmerged") return "M";
  const { index, worktree } = file.state;
  if (index === "added" || worktree === "added") return "A";
  if (index === "deleted" || worktree === "deleted") return "D";
  if (index === "renamed" || worktree === "renamed") return "R";
  if (index === "copied" || worktree === "copied") return "C";
  if (index === "typeChanged" || worktree === "typeChanged") return "T";
  return "M";
}

function statusBannerLabel(status: Change["status"]): string {
  switch (status) {
    case "A":
      return "新增文件 · 展示完整内容";
    case "D":
      return "已删除文件 · 展示删除前内容";
    case "R":
      return "已重命名文件 · 展示改动内容";
    case "C":
      return "已复制文件 · 展示改动内容";
    case "T":
      return "类型变更文件 · 展示改动内容";
    default:
      return "";
  }
}

function statusBannerBg(status: Change["status"]): string {
  if (status === "A") return c().addBg;
  if (status === "D") return c().delBg;
  return c().warnBg;
}

function statusBannerInk(status: Change["status"]): string {
  if (status === "A") return c().addInk;
  if (status === "D") return c().delInk;
  return c().warnInk;
}

export function Diff(p: {
  s: State;
  file?: Change;
  fileStatus?: FileStatus;
  commit?: Commit;
  labels?: string[];
  readOnly?: boolean;
  switching?: boolean;
  fullContext?: boolean;
  canExpandContext?: boolean;
  onToggleFullContext?: () => void;
  comparisonTabs?: {
    options: readonly string[];
    active: number;
    onSelect: (index: number) => void;
  };
}) {
  const s = p.s,
    localExpanded = signal(false),
    stats = signal({ added: 0, deleted: 0 });
  const hasFile = computed(() => !!p.file);
  const showLoading = delayedLoading(() => !!p.switching);
  const fileKey = computed(() => (p.file ? pathOf(p.file) : ""));
  const asking = computed(() => !p.commit && !p.readOnly && !!fileKey() && s.discardTarget() === fileKey());
  const isUnmerged = computed(
    () =>
      !p.commit &&
      (s.capabilities.demoControls
        ? s.conflict() && s.files()[0] === p.file
        : p.fileStatus?.state.kind === "unmerged"),
  );
  const discardBlocked = computed(() => s.discardBlockReason(p.fileStatus));
  const supportsSplit = computed(() => !!p.file && p.file.status !== "A" && p.file.status !== "D");
  const split = computed(() => supportsSplit() && s.pref().split);
  const isExpanded = computed(() => (p.onToggleFullContext ? !!p.fullContext : localExpanded()));
  const canExpand = computed(() =>
    p.onToggleFullContext ? !!p.canExpandContext : !!p.file?.expandedPatch && supportsSplit(),
  );
  function toggleExpand() {
    if (p.onToggleFullContext) p.onToggleFullContext();
    else localExpanded.set(!localExpanded());
  }
  const diffBodyKey = computed(
    () =>
      `${fileKey()}:${split() ? "s" : "u"}:${p.labels?.join("|") ?? ""}:${p.commit?.fullSha ?? ""}:${isExpanded() ? "e" : "c"}`,
  );
  effect(() => {
    fileKey();
    void p.commit?.fullSha;
    localExpanded.set(false);
  });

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
                height: dim.line + 4,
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
                  style={{ height: 21, paddingHorizontal: 8, borderRadius: 5 }}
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
      <View style={{ ...fill, backgroundColor: c().canvas }}>
        <PanelHeader>
          {p.commit ? (
            <View style={{ ...row, flexShrink: 1, minWidth: 0, gap: 8 }}>
              <Text
                style={{
                  flexShrink: 1,
                  ...font(13.5, c().ink),
                  fontWeight: 600,
                  numberOfLines: 1,
                }}
              >
                {p.commit.subject}
              </Text>
              <Btn
                id="copyCommitSha"
                tip="复制完整 Commit SHA"
                style={{
                  height: 22,
                  paddingHorizontal: 6,
                  borderRadius: dim.radiusSm,
                  flexShrink: 0,
                }}
                onPress={() => void s.copy(p.commit!.fullSha)}
              >
                <Text style={{ ...monoFont(11.5, c().ink3), fontWeight: 400, numberOfLines: 1 }}>
                  {p.commit.sha}
                </Text>
              </Btn>
            </View>
          ) : (
            <PathButton s={s} path={fileKey()} />
          )}
          <DiffStat added={stats().added} deleted={stats().deleted} />
          {showLoading() ? <Text style={font(12, c().ink2)}>正在读取差异…</Text> : null}
          <View style={fill} />
          {p.comparisonTabs ? (
            <Segmented
              options={p.comparisonTabs.options}
              active={p.comparisonTabs.active}
              onSelect={p.comparisonTabs.onSelect}
            />
          ) : null}
          {supportsSplit() ? (
            <Segmented
              options={[t("split"), t("unified")]}
              active={split() ? 0 : 1}
              onSelect={(i) => s.save({ split: i === 0 })}
            />
          ) : null}
          {canExpand() ? (
            <Btn
              id="toggleFullContext"
              icon="expand"
              label={isExpanded() ? "默认上下文" : "完整上下文"}
              size={12}
              selected={isExpanded()}
              style={{ height: 26, paddingHorizontal: 9 }}
              onPress={toggleExpand}
            />
          ) : null}
          <Btn
            label={t("wrap")}
            size={12}
            selected={s.pref().wrap}
            style={{
              height: 26,
              paddingHorizontal: 9,
            }}
            onPress={() => s.save({ wrap: !s.pref().wrap })}
          />
          {!p.commit && !p.readOnly ? (
            <Btn
              id="discardFile"
              label={t("discard")}
              tip={discardBlocked() ?? undefined}
              disabled={p.switching || !s.capabilities.discard || !!s.busy() || !!discardBlocked()}
              size={12}
              color={c().delInk}
              style={{ height: 26, paddingHorizontal: 9 }}
              onPress={() => s.requestDiscard(fileKey())}
            />
          ) : null}
        </PanelHeader>
        <Collapse open={asking()}>
          <DiscardConfirmBanner
            s={s}
            path={fileKey()}
            willDelete={willDeleteOnDiscard(p.fileStatus)}
          />
        </Collapse>
        {isUnmerged() ? (
          <Banner tone="danger" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
              此文件存在合并冲突，请在编辑器中解决。
            </Text>
            <Btn
              id="copyConflictPath"
              label={t("copy")}
              size={12}
              framed
              style={{ height: 26, backgroundColor: c().surface }}
              onPress={() => void s.copy(fileKey())}
            />
          </Banner>
        ) : null}
        <Motion scene="diff" value={diffBodyKey()} style={fill}>
          <View style={fill}>
            {p.commit ? (
              <View
                style={{
                  ...row,
                  paddingHorizontal: 16,
                  height: 32,
                  gap: 10,
                  backgroundColor: c().chrome,
                  borderBottomWidth: 1,
                  borderColor: c().lineSoft,
                }}
              >
                <Text style={{ ...font(12, c().ink2), fontWeight: 500, flexShrink: 0 }}>
                  {p.commit.author}
                </Text>
                <Text style={{ ...font(11.5, c().ink3), flexShrink: 0 }}>·</Text>
                <Text style={{ ...monoFont(11.5, c().ink3), flexShrink: 0 }}>
                  {p.commit.date}
                </Text>
                <View style={{ width: 1, height: 11, backgroundColor: c().line, flexShrink: 0 }} />
                <View style={{ ...row, ...fill, minWidth: 0 }}>
                  <PathButton s={s} path={fileKey()} testID="diffCommitPath" />
                </View>
              </View>
            ) : null}
            {split() ? (
              <View
                style={{
                  ...row,
                  height: 28,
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
                  height: 32,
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
      </View>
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
          <Text style={{ ...font(16.5, c().ink), fontWeight: 500, letterSpacing: -0.2 }}>
            {s.history() ? "暂无可预览的改动" : t("empty")}
          </Text>
          {!s.history() && s.data()?.commits[0]?.subject ? (
            <Text style={{ ...font(12, c().ink3), maxWidth: 420, textAlign: "center", numberOfLines: 2 }}>
              最近提交 · {s.data()?.commits[0]?.subject}
            </Text>
          ) : !s.history() && s.overview()?.head ? (
            <Text style={{ ...font(12, c().ink3), textAlign: "center" }}>
              {s.overview()!.head.kind === "unborn"
                ? `当前分支 ${s.overview()!.head.branch ?? "main"} 尚无提交`
                : s.overview()!.head.kind === "detached"
                  ? `当前处于分离 HEAD · ${(s.overview()!.head.commit ?? "").slice(0, 7)}`
                  : `当前分支 · ${s.overview()!.head.branch ?? "…"}`}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}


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

export function Patch(p: {
  s: State;
  path: string;
  switching: boolean;
  fileStatus?: FileStatus;
  readOnly?: boolean;
  result?: ServiceResult<DiffContent>;
  retry: () => void;
  labels: string[];
  emptyHint?: EmptyPatchHint;
  status?: Change["status"];
  fullContext?: boolean;
  onToggleFullContext?: () => void;
  comparisonTabs?: {
    options: readonly string[];
    active: number;
    onSelect: (index: number) => void;
  };
}) {
  const isReadOnly = computed(() => p.readOnly ?? p.s.history());
  const showRaw = signal(false);
  effect(() => {
    void p.result;
    showRaw.set(false);
  });
  const content = computed(() => p.result?.ok ? p.result.value : undefined);
  const diffError = computed(() => (p.result && !p.result.ok ? p.result.error : undefined));
  const status = () => p.status ?? statusFallback(p.fileStatus);
  const canExpandContext = computed(
    () =>
      p.s.capabilities.diffContextExpand &&
      !!p.onToggleFullContext &&
      content()?.kind === "text" &&
      status() !== "A" &&
      status() !== "D",
  );
  const patch = computed(() => {
    const value = content();
    if (!value || !hasTextPatch(value)) return undefined;
    return { ...splitGitPath(p.path), path: p.path, checked: false, status: status(), patch: value.text };
  });
  const hasPatch = computed(() => !!patch());
  const discardBlocked = computed(() => p.s.discardBlockReason(p.fileStatus));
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
            <Btn
              id="collapseFullContext"
              label="收起上下文"
              size={12}
              framed
              density="sm"
              style={{ backgroundColor: c().surface }}
              onPress={p.onToggleFullContext}
            />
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
        <View style={fill}>
          {!isReadOnly() && p.path ? (
            <PanelHeader>
              <PathButton s={p.s} path={p.path} />
              <View style={fill} />
              {p.comparisonTabs ? (
                <Segmented
                  options={p.comparisonTabs.options}
                  active={p.comparisonTabs.active}
                  onSelect={p.comparisonTabs.onSelect}
                />
              ) : null}
              <Btn
                id="discardFile"
                label={t("discard")}
                tip={discardBlocked() ?? undefined}
                disabled={!p.s.capabilities.discard || !!p.s.busy() || !!discardBlocked()}
                size={12}
                color={c().delInk}
                style={{ height: 26, paddingHorizontal: 9 }}
                onPress={() => p.s.requestDiscard(p.path)}
              />
            </PanelHeader>
          ) : null}
          <Collapse open={asking()}>
            <DiscardConfirmBanner
              s={p.s}
              path={p.path}
              willDelete={willDeleteOnDiscard(p.fileStatus)}
            />
          </Collapse>
          {!isReadOnly() && !p.s.capabilities.demoControls && p.fileStatus?.state.kind === "unmerged" ? (
            <Banner tone="danger" style={{ ...row, gap: 10 }}>
              <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
                此文件存在合并冲突，请在编辑器中解决。
              </Text>
              <Btn
                id="copyConflictPath"
                label={t("copy")}
                size={12}
                framed
                style={{ height: 26, backgroundColor: c().surface }}
                onPress={() => void p.s.copy(p.path)}
              />
            </Banner>
          ) : null}
          <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 28, gap: 8 }}>
            <Text style={{ ...monoFont(11.5, c().ink3), numberOfLines: 1, maxWidth: "85%", textOverflow: "ellipsis-middle" }}>
              {p.path}
            </Text>
            <View style={{ width: 22, height: 1, backgroundColor: c().lineStrong, marginVertical: 1 }} />
            <Text style={{ ...font(15, diffError() ? c().dangerInk : c().ink), fontWeight: 500, letterSpacing: -0.15 }}>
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
                    <Btn
                      id="toggleDiffDiagnostics"
                      label={showRaw() ? "收起原始输出" : "查看原始输出"}
                      framed
                      onPress={() => showRaw.set(!showRaw())}
                    />
                  ) : null}
                </View>
                <Collapse open={showRaw() && !!diffError()!.diagnostics} style={{ width: "100%" }}>
                  <View
                    style={{
                      ...border(8),
                      borderColor: c().line,
                      backgroundColor: c().surface,
                      padding: 10,
                    }}
                  >
                    <Scroll style={{ maxHeight: 140 }} smoothWheel>
                      <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>
                        {diffError()!.diagnostics}
                      </Text>
                    </Scroll>
                  </View>
                </Collapse>
              </View>
            ) : null}
          </View>
        </View>
      )}
    </View>
  );
}

const comparisons = ["headToWorktree", "headToIndex", "indexToWorktree"] as const;

export function OverviewDetail(p: { s: State; file?: FileStatus }) {
  const s = p.s;
  const reader = s.createPatchReader();
  const displayedFile = computed(() => reader.result()?.file ?? p.file);
  const displayedMode = computed(() => reader.result()?.comparison ?? reader.comparison());
  const displayedStatus = computed<Change["status"]>(() => reader.result()?.status ?? reader.status());
  const hasFile = computed(() => !!p.file);
  const layered = computed(() => {
    const state = displayedFile()?.state;
    return state?.kind === "changed" && state.index !== "unchanged" && state.worktree !== "unchanged";
  });
  const labels = computed(() => [
    "修改前 · " + (displayedMode() === "indexToWorktree" ? "暂存区" :
      s.overview()?.head.kind === "unborn" ? "空目录" : "HEAD"),
    "修改后 · " + (displayedMode() === "headToIndex" ? "暂存区" : "工作区"),
  ]);
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {hasFile() ? (
        <View style={fill}>
          {displayedFile() && !displayedFile()!.eligibility.allowed ? (
            <Banner style={{ ...row, gap: 8 }}>
              <Badge label="暂不可按文件提交" tone="del" />
              <Text style={{ ...fill, ...font(12, c().warnInk) }}>{displayedFile()!.eligibility.reasonMessage}</Text>
            </Banner>
          ) : null}
          <Patch
            s={s}
            path={displayedFile()?.path ?? ""}
            switching={
              displayedFile()?.path !== p.file?.path ||
              displayedMode() !== reader.comparison() ||
              (reader.result()?.fullContext ?? false) !== reader.fullContext()
            }
            fileStatus={displayedFile()}
            status={displayedStatus()}
            readOnly={false}
            labels={labels()}
            fullContext={reader.fullContext()}
            onToggleFullContext={reader.toggleFullContext}
            comparisonTabs={
              layered()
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
      ) : <Diff s={s} />}
    </View>
  );
}

export function HistoryCommitCard(p: { s: State }) {
  const h = p.s.logState;
  const message = computed(() => splitCommitMessage(h.info()?.commit.message ?? ""));
  return (
    <View>
      {h.current() && h.info() ? (
        <View
          style={{
            paddingHorizontal: 14,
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
              onPress={() => void p.s.copy(h.info()!.commit.message)}
              style={{
                gap: 5,
                paddingVertical: 2,
                borderRadius: 5,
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
              style={{
                height: 20,
                paddingHorizontal: 5,
                borderRadius: dim.radiusSm,
                flexShrink: 0,
              }}
              onPress={() => void p.s.copy(h.current()!.fullSha)}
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

export function HistoryDetail(p: { s: State }) {
  const h = p.s.logState;
  const showRaw = signal(false);
  const failure = computed(() => {
    const result = h.detail();
    return result && !result.ok ? result.error : undefined;
  });
  effect(() => {
    void failure();
    showRaw.set(false);
  });
  const hasCurrent = computed(() => !!h.current());
  const hasInfo = computed(() => !!h.info());
  const hasFile = computed(() => !!h.file());
  const displayedFile = computed(() => h.patch()?.file ?? h.file());
  const base = computed(() => h.info()?.parentId ? "父提交 " + h.info()!.parentId!.slice(0, 7) : "空目录");
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {!hasCurrent() ? null : failure() ? (
        <Banner tone="danger" style={{ gap: 6 }}>
          <View style={{ ...row, gap: 10 }}>
            <View style={{ ...fill, gap: 2 }}>
              <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500 }}>{failure()!.reason}</Text>
              {failure()!.nextStep ? (
                <Text style={{ ...font(12, c().ink2), lineHeight: 17 }}>{failure()!.nextStep}</Text>
              ) : null}
            </View>
            {failure()!.diagnostics ? (
              <Btn
                id="toggleHistoryDetailDiagnostics"
                label={showRaw() ? "收起原始输出" : "查看原始输出"}
                size={12}
                framed
                style={{ height: 26, backgroundColor: c().surface }}
                onPress={() => showRaw.set(!showRaw())}
              />
            ) : null}
            <Btn
              id="retryHistoryDetail"
              label="重试读取详情"
              size={12}
              framed
              style={{ height: 26, backgroundColor: c().surface }}
              onPress={h.retryDetail}
            />
          </View>
          <Collapse open={showRaw() && !!failure()!.diagnostics}>
            <View
              style={{
                ...border(7),
                borderColor: c().line,
                backgroundColor: c().canvas,
                padding: 10,
                marginTop: 2,
              }}
            >
              <Scroll style={{ maxHeight: 120 }} smoothWheel>
                <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>
                  {failure()!.diagnostics}
                </Text>
              </Scroll>
            </View>
          </Collapse>
        </Banner>
      ) : !hasInfo() ? <Text style={{ ...font(12, c().ink3), padding: 16 }}>正在读取提交详情…</Text> : (
        <View style={fill}>
          {(h.info()?.commit.parentIds.length ?? 0) > 1 ? (
            <View
              testID="mergeParentBar"
              style={{
                ...row,
                height: 34,
                paddingHorizontal: dim.pad,
                gap: 8,
                backgroundColor: c().chrome,
                borderBottomWidth: 1,
                borderColor: c().line,
              }}
            >
              <Text style={{ ...font(11.5, c().ink3), fontWeight: 500, numberOfLines: 1 }}>
                合并提交对比基准
              </Text>
              <View style={{ ...row, gap: 4 }}>
                {h.info()!.commit.parentIds.map((parentId, idx) => {
                  const active = () => h.info()?.parentId === parentId;
                  return (
                    <Btn
                      id={"mergeParent-" + idx}
                      label={`父提交 #${idx + 1} (${parentId.slice(0, 7)})`}
                      size={11.5}
                      density="xs"
                      framed={!active()}
                      selected={active()}
                      style={{ backgroundColor: active() ? c().selected : c().canvas }}
                      onPress={() => h.selectParent(parentId)}
                    />
                  );
                })}
              </View>
            </View>
          ) : null}
          {hasFile() ? (
            <Patch
              s={p.s}
              path={displayedFile() ? pathOf(displayedFile()!) : ""}
              switching={
                displayedFile() !== h.file() ||
                (h.patch()?.fullContext ?? false) !== h.fullContext() ||
                (h.patch()?.parentId ?? null) !== (h.info()?.parentId ?? null)
              }
              status={displayedFile()?.status}
              readOnly
              fullContext={h.fullContext()}
              onToggleFullContext={h.toggleFullContext}
              result={h.patch()?.response}
              retry={h.retryPatch}
              labels={["修改前 · " + base(), "修改后 · 当前提交"]}
              emptyHint={displayedFile() ? historyEmptyHint(displayedFile()!) : undefined}
            />
          ) : (
            <Text style={{ ...font(12.5, c().ink3), padding: 20 }}>此提交没有文件改动</Text>
          )}
        </View>
      )}
    </View>
  );
}
