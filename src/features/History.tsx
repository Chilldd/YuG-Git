import { Canvas, computed, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import type { Commit } from "../contracts/git";
import { dim, fill, font, monoFont, motion, palette as c, row, tabular } from "../design/theme";
import { ActiveBar, Badge, PanelHeader, Segmented, contentOpacity, Search } from "../ui/controls";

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

function Graph(p: { items: Commit[]; activeSha?: string }) {
  return (
    <Canvas
      style={{ width: 66, height: p.items.length * dim.row }}
      draw={(ctx) => {
        const colors = [c().accent, "#5b9a92", "#7ca173", "#a88cbe"];
        const x = (item: Commit) => 12 + item.lane * 16,
          y = (i: number) => (i + 0.5) * dim.row;
        ctx.lineCap = "round";
        ctx.lineWidth = 1.75;
        p.items.forEach((item, i) =>
          item.parents.forEach((sha) => {
            const j = p.items.findIndex((v) => v.sha === sha);
            if (j < 0) return;
            const target = p.items[j];
            ctx.strokeStyle = colors[Math.max(item.lane, target.lane) % colors.length];
            ctx.beginPath();
            ctx.moveTo(x(item), y(i));
            const dy = Math.min(24, (y(j) - y(i)) * 0.5);
            ctx.bezierCurveTo(x(item), y(i) + dy, x(target), y(j) - dy, x(target), y(j));
            ctx.stroke();
          }),
        );
        p.items.forEach((item, i) => {
          const cx = x(item),
            cy = y(i);
          const color = colors[item.lane % colors.length];
          const isActive = item.sha === p.activeSha;
          if (isActive) {
            ctx.beginPath();
            ctx.fillStyle = c().accentSoft;
            ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.beginPath();
          ctx.fillStyle = c().chrome;
          ctx.arc(cx, cy, isActive ? 6 : 5.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.beginPath();
          ctx.fillStyle = color;
          ctx.arc(cx, cy, isActive ? 4.4 : 3.6, 0, Math.PI * 2);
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
      <PanelHeader style={{ paddingHorizontal: 14, gap: 12 }}>
        <View style={{ ...fill, maxWidth: 340 }}>
          <Search value={h.query} id="historySearch" hint={t("historySearch")} />
        </View>
        <View style={{ flex: 1 }} />
        <Segmented
          options={["当前分支", "全部"]}
          active={h.all() ? 1 : 0}
          onSelect={(i) => h.all.set(i === 1)}
        />
      </PanelHeader>
      <Scroll style={{ ...fill, paddingVertical: 4 }}>
        <View style={{ flexDirection: "row", paddingHorizontal: 12 }}>
          <Graph items={h.commits()} activeSha={h.current()?.sha} />
          <View style={fill}>
            {h.commits().map((item) => {
              const active = () => h.current() === item;
              const isHead = () => item === s.data()?.commits[0];
              return (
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
                    paddingHorizontal: 10,
                    borderRadius: dim.radius,
                    borderCurve: "continuous",
                    backgroundColor: active() ? c().selected : "transparent",
                    cursor: "pointer",
                    ...motion(120),
                  }}
                  hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                >
                  {active() ? <ActiveBar inset={8} /> : null}
                  <Text
                    style={{
                      ...fill,
                      ...font(13, active() ? c().ink : c().ink2),
                      fontWeight: active() ? 500 : 400,
                      numberOfLines: 1,
                    }}
                  >
                    {item.subject}
                  </Text>
                  {isHead() || item.refs.length ? (
                    <Badge
                      label={isHead() ? "HEAD → " + s.data()?.branch : item.refs.join("  ")}
                      tone={isHead() ? "accent" : "neutral"}
                      mono
                      bordered
                      size={10.5}
                      style={{ maxWidth: 156, paddingHorizontal: 7, paddingVertical: 2 }}
                    />
                  ) : null}
                  <Text style={{ ...font(12, c().ink3), width: 58, numberOfLines: 1 }}>{item.author}</Text>
                  <Text style={{ ...font(11.5, c().ink3), ...tabular, width: 76, textAlign: "right" }}>
                    {item.time}
                  </Text>
                  <Text style={{ ...monoFont(11.5, c().ink3), width: 56, textAlign: "right" }}>{item.sha}</Text>
                </View>
              );
            })}
            {!h.commits().length ? (
              <Text style={{ ...font(12.5, c().ink3), padding: 24, textAlign: "center" }}>没有匹配的提交</Text>
            ) : null}
          </View>
        </View>
      </Scroll>
    </View>
  );
}
