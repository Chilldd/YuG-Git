import { feedback } from "../ui/motion";
import { Canvas, computed, Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import type { Commit } from "../contracts/git";
import { dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import { Badge, Btn, PanelHeader, Segmented, Search, SlidingActiveBar } from "../ui/controls";

function Graph(p: { items: Commit[]; activeSha?: string }) {
  return (
    <Canvas
      style={{ width: Math.max(66, ...p.items.map((item) => 24 + item.lane * 16)), height: p.items.length * dim.row }}
      draw={(ctx) => {
        const colors = [c().accent, "#5b9a92", "#7ca173", "#a88cbe"];
        const dashPatterns: number[][] = [[], [6, 4], [1.5, 3.5], [7, 3, 1.5, 3]];
        const traceNode = (shape: number, cx: number, cy: number, r: number) => {
          if (shape === 1) {
            const half = r * 0.85;
            ctx.rect(cx - half, cy - half, half * 2, half * 2);
          } else if (shape === 2) {
            const d = r * 1.15;
            ctx.moveTo(cx, cy - d);
            ctx.lineTo(cx + d, cy);
            ctx.lineTo(cx, cy + d);
            ctx.lineTo(cx - d, cy);
            ctx.closePath();
          } else if (shape === 3) {
            const top = r * 1.2;
            const bot = r * 0.85;
            const halfW = r * 1.12;
            ctx.moveTo(cx, cy - top);
            ctx.lineTo(cx + halfW, cy + bot);
            ctx.lineTo(cx - halfW, cy + bot);
            ctx.closePath();
          } else {
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
          }
        };
        const x = (item: Commit) => 12 + item.lane * 16,
          y = (i: number) => (i + 0.5) * dim.row;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = 1.75;
        const positions = new Map(p.items.map((item, i) => [item.fullSha, i]));
        p.items.forEach((item, i) =>
          item.parents.forEach((sha) => {
            const j = positions.get(sha);
            if (j === undefined) return;
            const target = p.items[j];
            const laneIndex = Math.max(item.lane, target.lane) % colors.length;
            ctx.strokeStyle = colors[laneIndex];
            ctx.setLineDash(dashPatterns[laneIndex]);
            ctx.beginPath();
            ctx.moveTo(x(item), y(i));
            const dy = Math.min(24, (y(j) - y(i)) * 0.5);
            ctx.bezierCurveTo(x(item), y(i) + dy, x(target), y(j) - dy, x(target), y(j));
            ctx.stroke();
          }),
        );
        ctx.setLineDash([]);
        p.items.forEach((item, i) => {
          const cx = x(item),
            cy = y(i);
          const laneIndex = item.lane % colors.length;
          const color = colors[laneIndex];
          const isActive = item.fullSha === p.activeSha;
          if (isActive) {
            ctx.beginPath();
            ctx.fillStyle = c().accentSoft;
            ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.beginPath();
          ctx.fillStyle = c().chrome;
          traceNode(laneIndex, cx, cy, isActive ? 6 : 5.5);
          ctx.fill();

          ctx.beginPath();
          ctx.fillStyle = color;
          traceNode(laneIndex, cx, cy, isActive ? 4.4 : 3.6);
          ctx.fill();
        });
      }}
    />
  );
}

export function History(props: { s: State; h: State["logState"] }) {
  const s = props.s,
    h = props.h;
  const activeIndex = computed(() => {
    const current = h.current();
    return current ? h.commits().indexOf(current) : -1;
  });
  return (
    <View style={{ ...fill, backgroundColor: c().chrome }}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 12 }}>
        <View style={{ ...fill, maxWidth: 340 }}>
          <Search value={h.query} id="historySearch" hint={s.capabilities.demoControls ? t("historySearch") : "搜索已加载的提交"} />
        </View>
        <View style={{ flex: 1 }} />
        {s.capabilities.demoControls ? <Segmented
          options={["当前分支", "全部"]}
          active={h.all() ? 1 : 0}
          onSelect={(i) => h.all.set(i === 1)}
        /> : <Text style={{ ...monoFont(11.5, c().ink3), fontWeight: 500 }}>当前 HEAD</Text>}
      </PanelHeader>
      <Scroll style={{ ...fill, paddingVertical: 4 }} smoothWheel onScroll={(e) => {
        if (h.next() != null && !h.pageError() && e.offset.y + e.size.height >= e.contentSize.height - 80) h.more();
      }}>
        <View style={{ flexDirection: "row", paddingHorizontal: 12 }}>
          <Graph items={h.commits()} activeSha={h.current()?.fullSha} />
          <View style={fill}>
            {h.commits().map((item) => {
              const active = () => h.current() === item;
              const isHead = () => s.capabilities.demoControls ? item === s.data()?.commits[0] : item.fullSha === h.start();
              const refLabel = () =>
                isHead()
                  ? s.capabilities.demoControls
                    ? "HEAD → " + (s.data()?.branch ?? "")
                    : ["HEAD", ...item.refs].join(" · ")
                  : item.refs.join(" · ");
              const rowLabel = () =>
                [
                  item.subject,
                  refLabel() ? `分支 ${refLabel()}` : null,
                  `轨道 ${item.lane + 1}`,
                  item.author,
                  item.time,
                  item.sha,
                ]
                  .filter(Boolean)
                  .join("，");
              return (
                <View
                  role="button"
                  focusable
                  accessibilityLabel={rowLabel()}
                  onPress={() => {
                    h.sha.set(item.fullSha);
                    if (s.capabilities.demoControls) h.path.set("");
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
                    ...feedback("row", "background-color"),
                  }}
                  hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                >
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
                      label={isHead() ? (s.capabilities.demoControls ? "HEAD → " + s.data()?.branch : ["HEAD", ...item.refs].join(" · ")) : item.refs.join("  ")}
                      tone={isHead() ? "accent" : "neutral"}
                      mono
                      bordered
                      size={10.5}
                      style={{
                        maxWidth: 156,
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        ...(isHead() ? {} : { backgroundColor: "transparent", borderColor: c().line }),
                      }}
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
            {!h.commits().length && !h.pending() && !h.pageError() ? (
              <View style={{ alignItems: "center", justifyContent: "center", padding: 28, gap: 10 }}>
                <View style={{ width: 22, height: 1, backgroundColor: c().lineStrong }} />
                <Text style={{ ...font(13, c().ink3), textAlign: "center" }}>
                  {h.query() ? "没有匹配的提交" : "暂无提交"}
                </Text>
              </View>
            ) : null}
            <SlidingActiveBar index={activeIndex()} row={{ height: dim.row }} inset={8} left={0} />
          </View>
        </View>
        {h.pending() ? <Text style={{ ...font(12, c().ink3), padding: 12 }}>正在读取历史…</Text> : null}
        {h.pageError() ? <Text style={{ ...font(12, c().warnInk), padding: 8 }}>{h.pageError()}</Text> : null}
        {!h.pending() && (h.pageError() || h.next() != null) ? (
          <Btn label={h.pageError() ? "重试加载历史" : "加载更多提交"} onPress={h.more} />
        ) : null}
      </Scroll>
    </View>
  );
}
