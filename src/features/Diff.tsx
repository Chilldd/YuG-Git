import type { DiffContent } from "../contracts/diff";
import { splitGitPath, type ServiceResult } from "../contracts/git";
import { computed, Scroll, Text, View, signal, effect } from "nsh";
import { DiffView } from "nsh/base";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { pathOf, type Change, type Commit, type FileStatus } from "../contracts/git";
import { palette as c, font, monoFont, mono, dim, row, fill, border } from "../design/theme";
import { Badge, Banner, Btn, Icon, PanelHeader, Segmented, contentOpacity } from "../ui/controls";

export function Diff(p: { s: State; file?: Change; commit?: Commit; labels?: string[]; readOnly?: boolean }) {
  const s = p.s,
    ask = signal(false);
  const splitMode = computed(() => s.pref().split);
  const viewKey = computed(() => (p.commit?.sha ?? "") + ":" + (p.file ? pathOf(p.file) : ""));
  const opacity = contentOpacity(viewKey, splitMode);
  effect(() => {
    void p.file;
    ask.set(false);
  });

  function content(f: Change) {
    const expanded = signal(false);
    const stats = signal({ added: 0, deleted: 0 });
    const split = () => f.status === "M" && s.pref().split;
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
            {p.commit ? p.commit.subject : f.dir ? f.dir + "/" : ""}
            <Text style={{ color: c().ink, fontWeight: 600 }}>{p.commit ? "" : f.name}</Text>
          </Text>
          <View style={{ ...row, gap: 4 }}>
            <Badge label={"+" + stats().added} tone="add" mono size={11.5} weight={600} />
            <Badge label={"−" + stats().deleted} tone="del" mono size={11.5} weight={600} />
          </View>
          <View style={fill} />
          {f.status === "M" ? (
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
            <Text style={{ ...fill, ...monoFont(11.5, c().ink3), numberOfLines: 1 }}>{pathOf(f)}</Text>
          </View>
        ) : null}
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
                s.run({ kind: "discard", path: pathOf(f) });
              }}
            />
          </Banner>
        ) : null}
        {!p.commit && s.conflict() && s.files()[0] === f ? (
          <Banner tone="danger" style={{ ...row, gap: 10 }}>
            <Text style={{ ...fill, ...font(12.5, c().warnInk), fontWeight: 500 }}>
              此文件存在合并冲突，请在编辑器中解决。
            </Text>
            <Btn label={t("copy")} size={12} framed style={{ height: 26 }} onPress={() => void s.copy(pathOf(f))} />
          </Banner>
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
        ) : f.status !== "M" ? (
          <View
            style={{
              ...row,
              paddingHorizontal: 16,
              height: 32,
              gap: 7,
              backgroundColor: f.status === "A" ? c().addBg : c().delBg,
              borderBottomWidth: 1,
              borderColor: c().lineSoft,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: f.status === "A" ? c().addInk : c().delInk,
              }}
            />
            <Text style={{ ...font(12, f.status === "A" ? c().addInk : c().delInk), fontWeight: 500 }}>
              {f.status === "A" ? "新增文件 · 展示完整内容" : "已删除文件 · 展示删除前内容"}
            </Text>
          </View>
        ) : null}
        <DiffView
          onStatsChange={(e) => stats.set(e.stats)}
          style={fill}
          patch={expanded() ? f.expandedPatch : f.patch}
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
                {(expanded() ? f.expandedPatch! : f.patch).match(/^@@.*$/gm)?.[sep.gap] ?? sep.header}
              </Text>
              {f.expandedPatch && !expanded() && sep.gap > 0 ? (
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
          language={f.name}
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
    );
  }

  return (
    <View style={{ ...fill, opacity }}>
      {p.file ? (
        content(p.file)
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


export function Patch(p: {
  s: State;
  path: string;
  result?: ServiceResult<DiffContent>;
  retry: () => void;
  labels: string[];
}) {
  const content = computed(() => p.result?.ok ? p.result.value : undefined);
  const patch = computed(() => {
    const value = content();
    if (value?.kind !== "text" || !/^@@ /m.test(value.text)) return undefined;
    return { ...splitGitPath(p.path), path: p.path, checked: false, status: "M" as const, patch: value.text };
  });
  return (
    <View style={fill}>
      {content()?.truncated ? (
        <Banner><Text style={font(12, c().warnInk)}>差异过长，仅显示前 128 KiB，统计仅包含预览部分</Text></Banner>
      ) : null}
      {patch() ? (
        <Diff s={p.s} file={patch()} labels={p.labels} readOnly={p.s.history()} />
      ) : (
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 20, gap: 10 }}>
          <Text style={monoFont(12, c().ink)}>{p.path}</Text>
          <Text style={font(13, c().ink2)}>
            {!p.result ? "正在读取差异…" : !p.result.ok ? p.result.error.reason :
              content()?.kind === "text" ? "没有文本行变化" : content()?.text}
          </Text>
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
      {p.file ? (
        <View style={fill}>
          {layered() ? (
            <PanelHeader>
              <Segmented options={["整体改动", "已暂存", "未暂存"]}
                active={comparisons.indexOf(reader.comparison())}
                onSelect={(i) => reader.select(comparisons[i])} />
            </PanelHeader>
          ) : null}
          {!p.file.eligibility.allowed ? (
            <Banner style={{ ...row, gap: 8 }}>
              <Badge label="暂不可按文件提交" tone="del" />
              <Text style={{ ...fill, ...font(12, c().warnInk) }}>{p.file.eligibility.reasonMessage}</Text>
            </Banner>
          ) : null}
          <Patch s={s} path={p.file.path} labels={labels()} result={reader.result()} retry={reader.retry} />
        </View>
      ) : <Diff s={s} />}
    </View>
  );
}

export function HistoryDetail(p: { s: State }) {
  const h = p.s.logState;
  const failure = computed(() => {
    const result = h.detail();
    return result && !result.ok ? result.error.reason : "";
  });
  const base = computed(() => h.info()?.parentId ? "父提交 " + h.info()!.parentId!.slice(0, 7) : "空目录");
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {!h.current() ? null : failure() ? (
        <Banner style={{ ...row, gap: 8 }}>
          <Text style={{ ...fill, ...font(12, c().warnInk) }}>{failure()}</Text>
          <Btn label="重试读取详情" onPress={h.retryDetail} />
        </Banner>
      ) : !h.info() ? <Text style={font(12, c().ink3)}>正在读取提交详情…</Text> : (
        <View style={fill}>
          <PanelHeader>
            <Btn label={h.current()!.sha} framed tip="复制完整提交 ID" onPress={() => void p.s.copy(h.current()!.fullSha)} />
            <Text style={{ ...fill, ...font(12, c().ink2), numberOfLines: 1 }}>
              {h.current()!.author} · {h.current()!.date} · 对比{base()}
            </Text>
            <Btn label="复制说明" onPress={() => void p.s.copy(h.info()!.commit.message)} />
          </PanelHeader>
          <Scroll style={{ maxHeight: 74, paddingHorizontal: 16, paddingVertical: 6 }}>
            <Text style={font(13, c().ink)}>{h.info()!.commit.message}</Text>
          </Scroll>
          {h.file() ? (
            <Patch s={p.s} path={pathOf(h.file()!)} result={h.patch()} retry={h.retryPatch}
              labels={["修改前 · " + base(), "修改后 · 当前提交"]} />
          ) : <Text style={font(12, c().ink3)}>此提交没有文件改动</Text>}
        </View>
      )}
    </View>
  );
}
