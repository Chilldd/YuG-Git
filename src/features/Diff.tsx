import type { DiffContent } from "../contracts/diff";
import { splitGitPath, type ServiceResult } from "../contracts/git";
import { computed, Scroll, Text, View, signal, effect } from "nsh";
import { DiffView } from "nsh/base";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { pathOf, type Change, type Commit, type FileStatus } from "../contracts/git";
import { palette as c, font, monoFont, mono, dim, row, fill, border, motionTokens } from "../design/theme";
import { Badge, Banner, Btn, ContentTransition, Icon, PanelHeader, Segmented } from "../ui/controls";

function splitCommitMessage(message: string): { subject: string; body: string } {
  const lines = message.trim().split(/\r?\n/);
  const subject = (lines[0] ?? "").trim();
  const body = lines.slice(1).join("\n").trim();
  return { subject, body };
}

export function Diff(p: {
  s: State;
  file?: Change;
  commit?: Commit;
  labels?: string[];
  readOnly?: boolean;
}) {
  const s = p.s,
    ask = signal(false),
    expanded = signal(false),
    stats = signal({ added: 0, deleted: 0 });
  const hasFile = computed(() => !!p.file);
  const fileKey = computed(() => (p.file ? pathOf(p.file) : ""));
  const split = computed(() => p.file?.status === "M" && s.pref().split);
  const diffBodyKey = computed(
    () =>
      `${fileKey()}:${split() ? "s" : "u"}:${p.labels?.join("|") ?? ""}:${p.commit?.fullSha ?? ""}:${expanded() ? "e" : "c"}`,
  );
  effect(() => {
    fileKey();
    void p.commit?.fullSha;
    ask.set(false);
    expanded.set(false);
  });

  function content() {
    const f = () => p.file!;
    const currentPatch = () => (expanded() && f().expandedPatch ? f().expandedPatch! : f().patch);
    return (
      <View style={{ ...fill, backgroundColor: c().canvas }}>
        <PanelHeader>
          {p.commit ? (
            <Btn
              label={p.commit.sha}
              framed
              size={11.5}
              tip="复制完整 Commit SHA"
              style={{
                height: 24,
                paddingHorizontal: 8,
                backgroundColor: c().surface,
                borderRadius: 6,
              }}
              onPress={() => void s.copy(p.commit!.fullSha)}
            />
          ) : null}
          <Text
            style={{
              flexShrink: 1,
              ...font(12.5, c().ink3),
              fontFamily: p.commit ? undefined : mono,
              letterSpacing: p.commit ? 0 : -0.1,
              numberOfLines: 1,
              textOverflow: "ellipsis-middle",
            }}
          >
            {p.commit ? p.commit.subject : f().dir ? f().dir + "/" : ""}
            <Text style={{ color: c().ink, fontWeight: 600 }}>{p.commit ? "" : f().name}</Text>
          </Text>
          <View style={{ ...row, gap: 4 }}>
            <Badge label={"+" + stats().added} tone="add" mono size={11.5} weight={600} />
            <Badge label={"−" + stats().deleted} tone="del" mono size={11.5} weight={600} />
          </View>
          <View style={fill} />
          {f().status === "M" ? (
            <Segmented
              options={[t("split"), t("unified")]}
              active={split() ? 0 : 1}
              onSelect={(i) => s.save({ split: i === 0 })}
            />
          ) : null}
          <Btn
            label={t("wrap")}
            size={12}
            framed
            selected={s.pref().wrap}
            style={{
              height: 26,
              paddingHorizontal: 9,
              backgroundColor: s.pref().wrap ? c().selected : c().surface,
            }}
            onPress={() => s.save({ wrap: !s.pref().wrap })}
          />
          {!p.commit && !p.readOnly ? (
            <Btn
              label={t("discard")}
              tip={s.capabilities.discard ? undefined : "暂不支持撤销改动"}
              disabled={!s.capabilities.discard}
              size={12}
              color={c().delInk}
              style={{ height: 26, paddingHorizontal: 9 }}
              onPress={() => ask.set(true)}
            />
          ) : null}
        </PanelHeader>
        {ask() ? (
          <Banner reveal style={{ ...row, gap: 8 }}>
            <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500, ...fill }}>
              确定撤销该文件的全部未提交改动吗？此操作无法恢复。
            </Text>
            <Btn label={t("cancel")} size={12} framed style={{ height: 26 }} onPress={() => ask.set(false)} />
            <Btn
              label="确认撤销"
              size={12}
              main
              style={{ height: 26 }}
              onPress={() => {
                ask.set(false);
                s.run({ kind: "discard", path: pathOf(f()) });
              }}
            />
          </Banner>
        ) : null}
        {!p.commit && s.conflict() && s.files()[0] === f() ? (
          <Banner tone="danger" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().warnInk), fontWeight: 500 }}>
              此文件存在合并冲突，请在编辑器中解决。
            </Text>
            <Btn label={t("copy")} size={12} framed style={{ height: 26 }} onPress={() => void s.copy(pathOf(f()))} />
          </Banner>
        ) : null}
        <ContentTransition value={diffBodyKey()} direction={0} duration={motionTokens.fast} style={fill}>
          <View style={fill}>
            {p.commit ? (
              <View
                style={{
                  ...row,
                  paddingHorizontal: 16,
                  height: 32,
                  gap: 12,
                  backgroundColor: c().chrome,
                  borderBottomWidth: 1,
                  borderColor: c().lineSoft,
                }}
              >
                <Text style={{ ...font(12, c().ink2), fontWeight: 500 }}>
                  {p.commit.author} · {p.commit.date}
                </Text>
                <Text style={{ ...fill, ...monoFont(11.5, c().ink3), numberOfLines: 1 }}>{pathOf(f())}</Text>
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
            ) : f().status !== "M" ? (
              <View
                style={{
                  ...row,
                  paddingHorizontal: 16,
                  height: 32,
                  gap: 7,
                  backgroundColor: f().status === "A" ? c().addBg : c().delBg,
                  borderBottomWidth: 1,
                  borderColor: c().lineSoft,
                }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: f().status === "A" ? c().addInk : c().delInk,
                  }}
                />
                <Text style={{ ...font(12, f().status === "A" ? c().addInk : c().delInk), fontWeight: 500 }}>
                  {f().status === "A" ? "新增文件 · 展示完整内容" : "已删除文件 · 展示删除前内容"}
                </Text>
              </View>
            ) : null}
            <DiffView
              onStatsChange={(e) => stats.set(e.stats)}
              style={fill}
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
                    {currentPatch().match(/^@@.*$/gm)?.[sep.gap] ?? sep.header}
                  </Text>
                  {f().expandedPatch && !expanded() && sep.gap > 0 ? (
                    <Btn
                      label="展开省略的上下文"
                      size={11.5}
                      framed
                      style={{ height: 21, paddingHorizontal: 8, borderRadius: 5, backgroundColor: c().surface }}
                      onPress={() => expanded.set(true)}
                    />
                  ) : null}
                </View>
              )}
              language={f().name}
              layout={split() ? "split" : "unified"}
              softWrap={s.pref().wrap}
              indicators="bars"
              fontFamily={mono}
              fontSize={dim.code}
              lineHeight={dim.line}
              styles={{
                side: { color: c().ink, backgroundColor: c().canvas },
                gutter: { backgroundColor: c().chrome, borderRightWidth: 1, borderColor: c().lineSoft },
                lineNumber: { color: c().ink3, fontSize: 11.5 },
                lineNumberAdded: { color: c().addInk },
                lineNumberDeleted: { color: c().delInk },
                content: { paddingHorizontal: 10 },
                lineAdded: { backgroundColor: c().addBg },
                lineDeleted: { backgroundColor: c().delBg },
                wordAdded: { backgroundColor: c().addHi, borderRadius: 3 },
                wordDeleted: { backgroundColor: c().delHi, borderRadius: 3 },
                indicatorAdded: { backgroundColor: c().addBar },
                indicatorDeleted: { backgroundColor: c().delBar },
                separator: { color: c().ink3, backgroundColor: c().surface },
                filler: { backgroundColor: c().chrome },
              }}
            />
          </View>
        </ContentTransition>
      </View>
    );
  }

  return (
    <View style={fill}>
      {hasFile() ? (
        content()
      ) : (
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 }}>
          <View
            style={{
              width: 44,
              height: 44,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: c().surface,
              ...border(22),
              borderColor: c().line,
            }}
          >
            <Icon name="check" size={16} color={c().accent} />
          </View>
          <Text style={{ ...font(15.5, c().ink), fontWeight: 500 }}>
            {s.history() ? "暂无可预览的改动" : t("empty")}
          </Text>
          {!s.history() && s.data()?.commits[0]?.subject ? (
            <View
              style={{
                paddingHorizontal: 12,
                paddingVertical: 5,
                borderRadius: 7,
                borderCurve: "continuous",
                backgroundColor: c().surface,
                borderWidth: 1,
                borderColor: c().lineSoft,
              }}
            >
              <Text style={font(12, c().ink3)}>最近提交 · {s.data()?.commits[0]?.subject}</Text>
            </View>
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
  result?: ServiceResult<DiffContent>;
  retry: () => void;
  labels: string[];
  emptyHint?: EmptyPatchHint;
}) {
  const content = computed(() => p.result?.ok ? p.result.value : undefined);
  const patch = computed(() => {
    const value = content();
    if (value?.kind !== "text" || !/^@@ /m.test(value.text)) return undefined;
    return { ...splitGitPath(p.path), path: p.path, checked: false, status: "M" as const, patch: value.text };
  });
  const hasPatch = computed(() => !!patch());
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
        <Banner><Text style={font(12, c().warnInk)}>差异过长，仅显示前 128 KiB，统计仅包含预览部分</Text></Banner>
      ) : null}
      {hasPatch() ? (
        <Diff s={p.s} file={patch()} labels={p.labels} readOnly={p.s.history()} />
      ) : (
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 20, gap: 6 }}>
          <Text style={monoFont(12, c().ink3)}>{p.path}</Text>
          <Text style={{ ...font(13.5, c().ink), fontWeight: 500 }}>{emptyTitle()}</Text>
          {emptyDetail() ? <Text style={font(12, c().ink3)}>{emptyDetail()}</Text> : null}
          {p.result && !p.result.ok ? <Btn label="重新读取差异" framed onPress={p.retry} /> : null}
        </View>
      )}
    </View>
  );
}

const comparisons = ["headToWorktree", "headToIndex", "indexToWorktree"] as const;

export function OverviewDetail(p: { s: State; file?: FileStatus }) {
  const s = p.s;
  const reader = s.createPatchReader();
  const hasFile = computed(() => !!p.file);
  const layered = computed(() => {
    const state = p.file?.state;
    return state?.kind === "changed" && state.index !== "unchanged" && state.worktree !== "unchanged";
  });
  const labels = computed(() => [
    "修改前 · " + (reader.comparison() === "indexToWorktree" ? "暂存区" :
      s.overview()?.head.kind === "unborn" ? "空目录" : "HEAD"),
    "修改后 · " + (reader.comparison() === "headToIndex" ? "暂存区" : "工作区"),
  ]);
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {hasFile() ? (
        <View style={fill}>
          {layered() ? (
            <PanelHeader>
              <Segmented options={["整体改动", "已暂存", "未暂存"]}
                active={comparisons.indexOf(reader.comparison())}
                onSelect={(i) => reader.select(comparisons[i])} />
            </PanelHeader>
          ) : null}
          {p.file && !p.file.eligibility.allowed ? (
            <Banner style={{ ...row, gap: 8 }}>
              <Badge label="暂不可按文件提交" tone="del" />
              <Text style={{ ...fill, ...font(12, c().warnInk) }}>{p.file.eligibility.reasonMessage}</Text>
            </Banner>
          ) : null}
          <Patch
            s={s}
            path={p.file?.path ?? ""}
            labels={labels()}
            result={reader.result()}
            retry={reader.retry}
            emptyHint={p.file ? overviewEmptyHint(p.file) : undefined}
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
            paddingTop: 10,
            paddingBottom: 12,
            gap: 8,
            backgroundColor: c().chrome,
            borderTopWidth: 1,
            borderColor: c().line,
          }}
        >
          <View style={{ ...row, gap: 8 }}>
            <Btn
              label={h.current()!.sha}
              framed
              size={11}
              tip="点击复制完整提交 ID"
              style={{
                height: 20,
                paddingHorizontal: 6,
                borderRadius: 5,
                backgroundColor: c().surface,
              }}
              onPress={() => void p.s.copy(h.current()!.fullSha)}
            />
            <Text style={{ ...fill, ...font(11.5, c().ink3), numberOfLines: 1 }}>
              {h.current()!.author} · {h.current()!.date}
            </Text>
          </View>
          <Scroll style={{ maxHeight: 140 }}>
            <View
              role="button"
              focusable
              tooltip="点击复制提交说明"
              onPress={() => void p.s.copy(h.info()!.commit.message)}
              style={{
                gap: 5,
                paddingVertical: 3,
                borderRadius: 5,
                borderCurve: "continuous",
                cursor: "pointer",
              }}
              hoverStyle={{ backgroundColor: c().hover }}
              focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
            >
              <Text style={font(12.5, c().ink)}>
                {message().subject || "(无提交说明)"}
              </Text>
              {message().body ? <Text style={font(12, c().ink2)}>{message().body}</Text> : null}
            </View>
          </Scroll>
        </View>
      ) : null}
    </View>
  );
}

export function HistoryDetail(p: { s: State }) {
  const h = p.s.logState;
  const failure = computed(() => {
    const result = h.detail();
    return result && !result.ok ? result.error.reason : "";
  });
  const hasCurrent = computed(() => !!h.current());
  const hasInfo = computed(() => !!h.info());
  const hasFile = computed(() => !!h.file());
  const base = computed(() => h.info()?.parentId ? "父提交 " + h.info()!.parentId!.slice(0, 7) : "空目录");
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {!hasCurrent() ? null : failure() ? (
        <Banner style={{ ...row, gap: 8 }}>
          <Text style={{ ...fill, ...font(12, c().warnInk) }}>{failure()}</Text>
          <Btn label="重试读取详情" onPress={h.retryDetail} />
        </Banner>
      ) : !hasInfo() ? <Text style={{ ...font(12, c().ink3), padding: 16 }}>正在读取提交详情…</Text> : (
        <View style={fill}>
          {hasFile() ? (
            <Patch
              s={p.s}
              path={h.file() ? pathOf(h.file()!) : ""}
              result={h.patch()}
              retry={h.retryPatch}
              labels={["修改前 · " + base(), "修改后 · 当前提交"]}
              emptyHint={h.file() ? historyEmptyHint(h.file()!) : undefined}
            />
          ) : (
            <Text style={{ ...font(12.5, c().ink3), padding: 20 }}>此提交没有文件改动</Text>
          )}
        </View>
      )}
    </View>
  );
}
