import { computed, Text, View, signal, effect } from "nsh";
import { DiffView } from "nsh/base";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { pathOf, type Change, type Commit, type FileStatus, type StatusCode } from "../contracts/git";
import { palette as c, font, monoFont, mono, dim, row, fill, border } from "../design/theme";
import { Badge, Banner, Btn, Icon, PanelHeader, Segmented, contentOpacity } from "../ui/controls";

const statusName: Record<StatusCode, string> = {
  unchanged: "无变化",
  modified: "修改",
  added: "新增",
  deleted: "删除",
  renamed: "重命名",
  copied: "复制",
  typeChanged: "类型变化",
  unmerged: "未合并冲突",
  untracked: "未跟踪",
};

const kindName = {
  regular: "普通文件",
  submodule: "子模块",
  directory: "未跟踪目录",
} as const;

export function Diff(p: { s: State; file?: Change; commit?: Commit }) {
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
            {p.commit ? p.commit.subject : f.dir + "/"}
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
          {!p.commit ? (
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
            {(p.commit ? ["修改前 · 父提交", "修改后 · 当前提交"] : ["修改前 · HEAD", "修改后 · 工作区"]).map(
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

export function OverviewDetail(p: { s: State; file?: FileStatus }) {
  const s = p.s;
  const head = () => s.overview()?.head;
  const headText = () => {
    const h = head();
    if (!h) return "";
    if (h.kind === "unborn") return `当前分支 ${h.branch ?? "main"} · 尚无提交`;
    if (h.kind === "detached") return `分离 HEAD · ${(h.commit ?? "").slice(0, 7)}`;
    return `当前分支 ${h.branch ?? ""} · ${(h.commit ?? "").slice(0, 7)}`;
  };
  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {p.file ? (
        <View style={fill}>
          <PanelHeader>
            <Text style={{ ...fill, ...monoFont(12.5, c().ink), fontWeight: 600, numberOfLines: 1 }}>
              {p.file.path}
            </Text>
            <Btn
              label={t("copy")}
              size={12}
              framed
              style={{ height: 26, paddingHorizontal: 9, backgroundColor: c().surface }}
              onPress={() => void s.copy(p.file!.path)}
            />
            <Btn
              label={t("discard")}
              tip="暂不支持撤销改动"
              disabled
              size={12}
              color={c().delInk}
              style={{ height: 26, paddingHorizontal: 9 }}
            />
          </PanelHeader>
          <View style={{ padding: 24, gap: 12, maxWidth: 640 }}>
            <View style={{ ...row, gap: 8 }}>
              <Badge label={kindName[p.file.kind]} tone="neutral" bordered />
              <Badge
                label={
                  p.file.state.kind === "untracked"
                    ? "未跟踪"
                    : `暂存区：${statusName[p.file.state.index ?? "unchanged"]}`
                }
                tone="neutral"
                bordered
              />
              {p.file.state.kind !== "untracked" ? (
                <Badge
                  label={`工作区：${statusName[p.file.state.worktree ?? "unchanged"]}`}
                  tone="neutral"
                  bordered
                />
              ) : null}
              <Badge
                label={p.file.eligibility.allowed ? "允许按文件提交" : "暂不可按文件提交"}
                tone={p.file.eligibility.allowed ? "add" : "del"}
              />
            </View>
            {p.file.originalPath ? (
              <Text style={monoFont(12, c().ink2)}>原路径：{p.file.originalPath}</Text>
            ) : null}
            {p.file.eligibility.reasonMessage ? (
              <Banner tone="warn" style={{ borderRadius: dim.radius, borderWidth: 1 }}>
                <Text style={font(12.5, c().warnInk)}>{p.file.eligibility.reasonMessage}</Text>
              </Banner>
            ) : null}
            <Text style={font(12.5, c().ink3)}>
              暂不支持预览文件差异。
            </Text>
          </View>
        </View>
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
          <Text style={{ ...font(15.5, c().ink), fontWeight: 500 }}>{t("empty")}</Text>
          {headText() ? (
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
              <Text style={font(12, c().ink3)}>{headText()}</Text>
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}
