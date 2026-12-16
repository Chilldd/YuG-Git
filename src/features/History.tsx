import { Canvas, computed, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import type { Commit } from "../contracts/git";
import { dim, fill, font, mono, palette as c, row } from "../design/theme";
import { contentOpacity, Btn, Search } from "../ui/controls";
export function historyState(s: State) {
  const all = signal(false),
    query = signal(""),
    sha = signal(""),
    path = signal("");
  const commits = computed(
    () =>
      s
        .data()
        ?.commits.filter(
          (item) =>
            (all() || item.current) &&
            [item.subject, item.sha, item.author].some((x) =>
              x.toLowerCase().includes(query().trim().toLowerCase()),
            ),
        ) ?? [],
  );
  const current = computed(() => commits().find((item) => item.sha === sha()) ?? commits()[0]);
  return { all, query, sha, path, commits, current };
}
function Graph(p: { items: Commit[] }) {
  return (
    <Canvas
      style={{ width: 64, height: p.items.length * dim.row }}
      draw={(ctx) => {
        const colors = [c().accent, "#679e97", "#86a27d", "#ac91be"];
        const x = (item: Commit) => 10 + item.lane * 16,
          y = (i: number) => (i + 0.5) * dim.row;
        ctx.lineWidth = 1.6;
        p.items.forEach((item, i) =>
          item.parents.forEach((sha) => {
            const j = p.items.findIndex((v) => v.sha === sha);
            if (j < 0) return;
            const target = p.items[j];
            ctx.strokeStyle = colors[Math.max(item.lane, target.lane)];
            ctx.beginPath();
            ctx.moveTo(x(item), y(i));
            ctx.bezierCurveTo(x(item), y(i) + 19, x(target), y(j) - 19, x(target), y(j));
            ctx.stroke();
          }),
        );
        p.items.forEach((item, i) => {
          ctx.beginPath();
          ctx.fillStyle = colors[item.lane];
          ctx.arc(x(item), y(i), 4, 0, Math.PI * 2);
          ctx.fill();
        });
      }}
    />
  );
}
export function History(props: { s: State; h: ReturnType<typeof historyState> }) {
  const s = props.s,
    h = props.h;
  const opacity = contentOpacity();
  return (
    <View style={{ ...fill, opacity, backgroundColor: c().chrome }}>
      <View
        style={{
          ...row,
          height: 46,
          gap: 12,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderColor: c().line,
        }}
      >
        <View style={{ ...fill, maxWidth: 340 }}>
          <Search value={h.query} id="historySearch" hint={t("historySearch")} />
        </View>
        <View style={{ flex: 1 }} />
        {["当前分支", "全部"].map((label, i) => (
          <Btn label={label} size={12} selected={h.all() === (i === 1)} onPress={() => h.all.set(i === 1)} />
        ))}
      </View>
      <Scroll style={fill}>
        <View style={{ flexDirection: "row", paddingHorizontal: 14 }}>
          <Graph items={h.commits()} />
          <View style={fill}>
            {h.commits().map((item) => (
              <View
                role="button"
                focusable
                onPress={() => {
                  h.sha.set(item.sha);
                  h.path.set("");
                }}
                style={{
                  ...row,
                  height: dim.row,
                  gap: 10,
                  paddingHorizontal: 8,
                  borderRadius: 4,
                  backgroundColor: h.current() === item ? c().selected : "transparent",
                }}
                hoverStyle={{ backgroundColor: c().hover }}
              >
                <Text style={{ ...fill, ...font(13), numberOfLines: 1 }}>{item.subject}</Text>
                {item === s.data()?.commits[0] || item.refs.length ? (
                  <Text style={{ ...font(11, c().accent), maxWidth: 140, numberOfLines: 1 }}>
                    {item === s.data()?.commits[0] ? "HEAD → " + s.data()?.branch : item.refs.join("  ")}
                  </Text>
                ) : null}
                <Text style={{ ...font(12, c().ink3), width: 60, numberOfLines: 1 }}>{item.author}</Text>
                <Text style={{ ...font(12, c().ink3), width: 80 }}>{item.time}</Text>
                <Text style={{ ...font(12, c().ink3), fontFamily: mono }}>{item.sha}</Text>
              </View>
            ))}
            {!h.commits().length ? (
              <Text style={{ ...font(13, c().ink3), padding: 20 }}>没有匹配的提交</Text>
            ) : null}
          </View>
        </View>
      </Scroll>
    </View>
  );
}
