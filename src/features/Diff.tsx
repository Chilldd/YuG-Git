import { computed, Text, View, signal, effect } from "nsh";
import { DiffView } from "nsh/base";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { pathOf, type Change, type Commit } from "../contracts/git";
import { palette as c, font, mono, dim, row, fill } from "../design/theme";
import { Btn, contentOpacity, Reveal } from "../ui/controls";
export function Diff(p: { s: State; file?: Change; commit?: Commit }) {
  const s = p.s,
    ask = signal(false);
  const splitMode = computed(() => s.pref().split);
  const opacity = contentOpacity(() => p.file, splitMode);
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
        <View
          style={{
            ...row,
            height: 46,
            paddingHorizontal: 16,
            borderBottomWidth: 1,
            borderColor: c().line,
            gap: 8,
          }}
        >
          {p.commit ? (
            <Btn
              label={p.commit.sha}
              framed
              size={12}
              tip="复制完整 Commit SHA"
              onPress={() => void s.copy(p.commit!.fullSha)}
            />
          ) : null}
          <Text
            style={{
              flexShrink: 1,
              ...font(13, c().ink2),
              fontFamily: p.commit ? undefined : mono,
              numberOfLines: 1,
              textOverflow: "ellipsis-middle",
            }}
          >
            {p.commit ? p.commit.subject : f.dir + "/"}
            <Text style={{ color: c().ink, fontWeight: 600 }}>{p.commit ? "" : f.name}</Text>
          </Text>
          <Text style={font(12, c().addInk)}>+{stats().added}</Text>
          <Text style={font(12, c().delInk)}>−{stats().deleted}</Text>
          <View style={fill} />
          {f.status === "M" ? (
            <View style={{ ...row, backgroundColor: c().surface, borderRadius: 6, padding: 2 }}>
              {[t("split"), t("unified")].map((label, i) => (
                <Btn
                  label={label}
                  size={12}
                  style={{ height: 24, backgroundColor: split() === (i === 0) ? c().pillBg : "transparent" }}
                  selected={split() === (i === 0)}
                  onPress={() => s.save({ split: i === 0 })}
                />
              ))}
            </View>
          ) : null}
          <Btn
            label={t("wrap")}
            size={12}
            framed
            selected={s.pref().wrap}
            onPress={() => s.save({ wrap: !s.pref().wrap })}
          />
          {!p.commit ? (
            <Btn label={t("discard")} size={12} color={c().delInk} onPress={() => ask.set(true)} />
          ) : null}
        </View>
        {p.commit ? (
          <View style={{ ...row, paddingHorizontal: 16, height: 32, gap: 12 }}>
            <Text style={font(12, c().ink2)}>
              {p.commit.author} · {p.commit.date}
            </Text>
            <Text style={{ ...fill, ...font(12, c().ink3), fontFamily: mono, numberOfLines: 1 }}>
              {pathOf(f)}
            </Text>
          </View>
        ) : null}
        {ask() ? (
          <Reveal style={{ ...row, padding: 10, backgroundColor: c().warnBg, gap: 8 }}>
            <Text style={{ ...font(13, c().warnInk), ...fill }}>
              确定撤销该文件的全部未提交改动吗？此操作无法恢复。
            </Text>
            <Btn label={t("cancel")} onPress={() => ask.set(false)} />
            <Btn
              label="确认撤销"
              main
              onPress={() => {
                ask.set(false);
                s.run({ kind: "discard", path: pathOf(f) });
              }}
            />
          </Reveal>
        ) : null}
        {!p.commit && s.conflict() && s.files()[0] === f ? (
          <View style={{ ...row, padding: 10, backgroundColor: c().warnBg }}>
            <Text style={{ ...fill, ...font(13, c().warnInk) }}>此文件存在合并冲突，请在编辑器中解决。</Text>
            <Btn label={t("copy")} onPress={() => void s.copy(pathOf(f))} />
          </View>
        ) : null}
        {split() ? (
          <View style={{ ...row, height: 29, borderBottomWidth: 1, borderColor: c().line }}>
            {(p.commit ? ["修改前 · 父提交", "修改后 · 当前提交"] : ["修改前 · HEAD", "修改后 · 工作区"]).map(
              (t) => (
                <Text style={{ ...fill, ...font(11.5, c().ink3), paddingLeft: 18 }}>{t}</Text>
              ),
            )}
          </View>
        ) : f.status !== "M" ? (
          <Text style={{ ...font(12, f.status === "A" ? c().addInk : c().delInk), padding: 12 }}>
            {f.status === "A" ? "新增文件 · 展示完整内容" : "已删除文件 · 展示删除前内容"}
          </Text>
        ) : null}
        <DiffView
          onStatsChange={(e) => stats.set(e.stats)}
          style={fill}
          patch={expanded() ? f.expandedPatch : f.patch}
          renderSeparator={(sep) => (
            <View
              style={{
                ...row,
                height: dim.line,
                paddingHorizontal: 20,
                backgroundColor: c().chrome,
                borderTopWidth: 1,
                borderColor: c().line,
              }}
            >
              <Text style={{ ...fill, ...font(12, c().ink3), fontFamily: mono, numberOfLines: 1 }}>
                {(expanded() ? f.expandedPatch! : f.patch).match(/^@@.*$/gm)?.[sep.gap] ?? sep.header}
              </Text>
              {f.expandedPatch && !expanded() && sep.gap > 0 ? (
                <Btn label="展开省略的上下文" size={12} onPress={() => expanded.set(true)} />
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
            lineNumber: { color: c().ink3, fontSize: 11.5 },
            lineAdded: { backgroundColor: c().addBg },
            lineDeleted: { backgroundColor: c().delBg },
            wordAdded: { backgroundColor: c().addHi },
            wordDeleted: { backgroundColor: c().delHi },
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
        <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12 }}>
          <Text style={font(16)}>{s.history() ? "暂无可预览的改动" : t("empty")}</Text>
          {!s.history() ? (
            <Text style={font(13, c().ink3)}>最近提交 · {s.data()?.commits[0]?.subject}</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
