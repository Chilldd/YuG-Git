import { computed, effect, reduceMotion, signal, Scroll, View, Text, windowSize, type ScrollRef } from "nsh";
import { TitleBar } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { ActiveBar, Badge, Btn, Flyout, Icon, Search } from "../ui/controls";
import {
  palette as c,
  row,
  fill,
  font,
  monoFont,
  motion,
  springMotion,
  border,
  dim,
  tabular,
} from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

function Branches(props: { s: State }) {
  const s = props.s;
  const q = signal(""),
    name = signal(""),
    adding = signal(false),
    hover = signal("");
  const branch = () => s.data()?.branch ?? "…";
  const list = computed(
    () => s.data()?.branches.filter((b) => b.toLowerCase().includes(q().toLowerCase())) ?? [],
  );
  function create() {
    if (name().trim()) {
      s.run({ kind: "create", branch: name().trim() });
      name.set("");
      adding.set(false);
    }
  }
  return (
    <Flyout
      open={s.popup}
      id="branches"
      width={392}
      trigger={
        <Btn
          id="branch"
          icon="branch"
          label={branch()}
          weight={500}
          color={c().ink}
          framed
          style={{
            backgroundColor: c().surface,
            borderColor: c().line,
            paddingHorizontal: 10,
            maxWidth: Math.max(92, Math.min(168, windowSize().width - s.left() - 500)),
          }}
        >
          <Icon name="down" size={12} color={c().ink3} />
        </Btn>
      }
    >
      <View style={{ ...row, gap: 8 }}>
        <View style={fill}>
          <Search focus value={q} hint={t("branchSearch")} />
        </View>
        <Btn
          icon="plus"
          label="新建"
          tip="新建分支"
          framed
          size={12.5}
          color={c().ink}
          style={{
            height: 34,
            borderRadius: 8,
            paddingHorizontal: 11,
            borderColor: c().line,
            backgroundColor: c().surface,
          }}
          onPress={() => adding.set(!adding())}
        />
      </View>
      {adding() ? (
        <View style={{ ...row, gap: 8 }}>
          <View style={fill}>
            <Search focus id="newBranch" value={name} hint="输入新分支名称" submit={create} />
          </View>
          <Btn main label="创建" style={{ height: 34, paddingHorizontal: 12 }} onPress={create} />
        </View>
      ) : null}
      <Scroll style={{ maxHeight: 320 }}>
        {list().map((b) => {
          const isCurrent = () => b === branch();
          const isHover = () => hover() === b;
          return (
            <View
              style={{
                ...row,
                height: 36,
                marginBottom: 2,
                marginRight: 4,
                borderRadius: 8,
                borderCurve: "continuous",
                backgroundColor: isCurrent() ? c().selectedSoft : "transparent",
                paddingHorizontal: 10,
                gap: 8,
                ...motion(120),
              }}
              onMouseEnter={() => hover.set(b)}
              onMouseLeave={() => hover.set("")}
              hoverStyle={{ backgroundColor: isCurrent() ? c().selectedSoft : c().hover }}
            >
              <View
                testID={"branch-" + b}
                focusable
                role="button"
                onFocus={() => hover.set(b)}
                onPress={() => (!isCurrent() ? s.run({ kind: "switch", branch: b }) : s.popup.set(""))}
                style={{ ...row, ...fill, gap: 7, height: "100%", cursor: "pointer" }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: isCurrent() ? c().accent : c().lineStrong,
                  }}
                />
                <Text
                  style={{
                    ...monoFont(12.5, isCurrent() || isHover() ? c().ink : c().ink2),
                    fontWeight: isCurrent() ? 500 : 400,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {b}
                </Text>
              </View>
              {isCurrent() ? (
                <Badge label="当前分支" tone="accent" />
              ) : isHover() ? (
                <View style={{ ...row, gap: 4 }}>
                  <Btn
                    label="更新并合入"
                    size={11.5}
                    main
                    style={{ height: 24, paddingHorizontal: 8, borderRadius: 6 }}
                    onPress={() => s.run({ kind: "update", branch: b })}
                  />
                  <Btn
                    label="合并"
                    size={11.5}
                    framed
                    style={{ height: 24, paddingHorizontal: 8, borderRadius: 6, backgroundColor: c().surface }}
                    onPress={() => s.run({ kind: "merge", branch: b })}
                  />
                  <Btn
                    icon="trash"
                    tip={"删除分支 " + b}
                    color={c().delInk}
                    style={{ height: 24, width: 24, paddingHorizontal: 0, borderRadius: 6 }}
                    onPress={() => {
                      s.popup.set("");
                      s.confirm.set({
                        message: "确定删除分支 " + b + " 吗？",
                        action: { kind: "delete", branch: b },
                      });
                    }}
                  />
                </View>
              ) : null}
            </View>
          );
        })}
        {!list().length ? (
          <Text style={{ ...font(12.5, c().ink3), paddingVertical: 20, textAlign: "center" }}>
            没有匹配的分支
          </Text>
        ) : null}
      </Scroll>
    </Flyout>
  );
}

function Repositories(props: { s: State }) {
  const s = props.s;
  const q = signal("");
  const rects = signal<Record<string, { x: number; width: number }>>({});
  const viewportWidth = signal(0);
  const scrollX = signal(0);
  let scroller: ScrollRef | undefined;
  const pins = () => s.pref().pins;
  const visible = computed(() => {
    if (!s.repo()) return [];
    return pins().includes(s.repo()) ? pins() : [s.repo(), ...pins()];
  });
  const totalWidth = computed(() =>
    visible().reduce((max, id) => {
      const r = rects()[id];
      return r ? Math.max(max, r.x + r.width) : max;
    }, 0),
  );
  const canScrollRight = computed(
    () => totalWidth() > 0 && viewportWidth() > 0 && scrollX() + viewportWidth() + 2 < totalWidth(),
  );
  const activeRect = computed(() => rects()[s.repo()]);
  effect(() => {
    const rect = activeRect();
    const viewW = viewportWidth();
    if (!rect || !viewW || !scroller) return;
    const targetX = Math.max(0, Math.round(rect.x + rect.width / 2 - viewW / 2));
    scroller.scrollTo({ x: targetX, animated: !reduceMotion() });
  });
  const matches = computed(() =>
    s.repos().filter((r) => {
      let i = 0;
      const target = q().trim().toLowerCase();
      for (const ch of r.id.toLowerCase()) if (ch === target[i]) i++;
      return i === target.length;
    }),
  );
  return (
    <View style={{ ...row, ...fill, gap: 4 }}>
      <Icon name="folder" size={13} color={c().ink3} />
      <View
        style={{
          width: totalWidth() ? totalWidth() + 4 : undefined,
          maxWidth: 480,
          height: dim.bar,
          flexShrink: 1,
          minWidth: 0,
        }}
      >
        <Scroll
          testID="pinnedRepos"
          ref={(el) => {
            scroller = el;
          }}
          onLayout={(e) => viewportWidth.set(e.bounds.size.width)}
          onScroll={(e) => scrollX.set(e.offset.x)}
          horizontal
          smoothWheel
          scrollbar={{
            mode: "always",
            horizontal: {
              style: {
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 2,
                height: 2,
                backgroundColor: "transparent",
              },
              thumbStyle: {
                height: 2,
                borderRadius: 1,
                backgroundColor: c().lineStrong,
              },
            },
          }}
          style={{
            width: "100%",
            height: dim.bar,
          }}
        >
          <View style={{ ...row, gap: 2, height: dim.bar }}>
            {visible().map((id) => {
              const active = () => s.repo() === id;
              return (
                <View
                  style={{ flexShrink: 0, height: "100%", justifyContent: "center" }}
                  onLayout={(e) => {
                    const { x } = e.bounds.origin;
                    const { width } = e.bounds.size;
                    const prev = rects()[id];
                    if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.width - width) > 0.5) {
                      rects.set({ ...rects(), [id]: { x, width } });
                    }
                  }}
                >
                  <Btn
                    label={id}
                    labelLineHeight={18}
                    weight={500}
                    size={12.5}
                    color={active() ? c().ink : c().ink3}
                    style={{
                      height: 28,
                      paddingHorizontal: 9,
                      borderRadius: 6,
                      borderWidth: 0,
                      backgroundColor: "transparent",
                      boxShadow: undefined,
                    }}
                    onPress={() => s.switchRepo(id)}
                  />
                </View>
              );
            })}
            <View
              style={{
                position: "absolute",
                bottom: 5,
                left: 0,
                height: 2,
                borderRadius: 2,
                backgroundColor: c().accent,
                width: Math.max(0, (activeRect()?.width ?? 0) - 18),
                transform: `translateX(${(activeRect()?.x ?? 0) + 9}px)`,
                opacity: activeRect() ? 1 : 0,
                pointerEvents: "none",
                ...springMotion("all"),
              }}
            />
          </View>
        </Scroll>
        {canScrollRight() ? (
          <View
            style={{
              position: "absolute",
              right: 0,
              top: 0,
              bottom: 3,
              width: 24,
              backgroundImage: `linear-gradient(to right, transparent, ${c().chrome})`,
              pointerEvents: "none",
            }}
          />
        ) : null}
      </View>
      <Flyout
        id="repos"
        open={s.popup}
        end
        width={388}
        trigger={
          <Btn
            id="repos"
            label={"全部 " + s.repos().length}
            size={12}
            style={{ height: 26, paddingHorizontal: 8 }}
          >
            <Icon name="down" size={11.5} color={c().ink3} />
          </Btn>
        }
      >
        <Search focus id="repoSearch" value={q} hint={t("repoSearch")} />
        <Scroll style={{ maxHeight: 380 }}>
          {[true, false].map((pin) => {
            const group = () => matches().filter((r) => pins().includes(r.id) === pin);
            return (
              <View>
                {group().length ? (
                  <Text
                    style={{
                      ...font(11, c().ink3),
                      fontWeight: 500,
                      paddingHorizontal: 10,
                      paddingTop: 8,
                      paddingBottom: 4,
                    }}
                  >
                    {pin ? "常用置顶" : "其他仓库"}
                  </Text>
                ) : null}
                {group().map((r) => {
                  const active = () => s.repo() === r.id;
                  return (
                    <View
                      style={{
                        ...row,
                        paddingHorizontal: 10,
                        height: 48,
                        borderRadius: 8,
                        borderCurve: "continuous",
                        marginBottom: 2,
                        backgroundColor: active() ? c().selectedSoft : "transparent",
                        ...motion(120),
                      }}
                      hoverStyle={{ backgroundColor: active() ? c().selectedSoft : c().hover }}
                    >
                      {active() ? <ActiveBar inset={11} /> : null}
                      <View
                        role="button"
                        focusable
                        onPress={() => {
                          q.set("");
                          s.switchRepo(r.id);
                        }}
                        style={{ ...fill, gap: 2, cursor: "pointer", justifyContent: "center" }}
                      >
                        <Text
                          style={{
                            ...font(13, active() ? c().ink : c().ink2),
                            fontWeight: active() ? 500 : 400,
                          }}
                        >
                          {r.id}
                        </Text>
                        <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{r.path}</Text>
                      </View>
                      <Btn
                        id={(pin ? "unpin-" : "pin-") + r.id}
                        tip={pin ? "取消置顶" : "置顶"}
                        style={{ width: 26, height: 26, paddingHorizontal: 0 }}
                        onPress={() =>
                          s.save({ pins: pin ? pins().filter((id) => id !== r.id) : [...pins(), r.id] })
                        }
                      >
                        <Icon name="star" size={13} solid={pin} color={pin ? c().accent : c().ink3} />
                      </Btn>
                    </View>
                  );
                })}
              </View>
            );
          })}
          {!matches().length ? (
            <Text style={{ ...font(12.5, c().ink3), paddingVertical: 20, textAlign: "center" }}>
              未匹配到仓库
            </Text>
          ) : null}
        </Scroll>
      </Flyout>
    </View>
  );
}

export function TopBar(props: { s: State }) {
  const s = props.s;
  const tabWidths = [74, 54];
  const tabGap = 6;
  return (
    <TitleBar
      style={{
        ...row,
        height: dim.bar,
        backgroundColor: c().chrome,
        borderBottomWidth: 1,
        borderColor: c().line,
      }}
    >
      <View
        testID="tabs"
        style={{
          ...row,
          width: s.measured() ?? s.left(),
          height: "100%",
          paddingLeft: 14,
          gap: tabGap,
          borderRightWidth: 1,
          borderColor: c().line,
        }}
      >
        {[t("changes"), t("history")].map((label, i) => {
          const active = () => s.history() === (i === 1);
          return (
            <Btn
              label={label}
              size={13.5}
              weight={active() ? 600 : 400}
              color={active() ? c().ink : c().ink3}
              style={{
                width: tabWidths[i],
                paddingHorizontal: 8,
                height: 32,
                borderRadius: 7,
                backgroundColor: "transparent",
              }}
              onPress={() => s.history.set(i === 1)}
            >
              {i === 0 ? (
                <Badge
                  label={String(s.files().length)}
                  tone={active() ? "accent" : "neutral"}
                  size={10.5}
                  weight={600}
                  style={{ paddingHorizontal: 5.5, paddingVertical: 1 }}
                />
              ) : null}
            </Btn>
          );
        })}
        <View
          style={{
            position: "absolute",
            bottom: 0,
            left: 14,
            height: 2,
            borderRadius: 2,
            width: tabWidths[s.history() ? 1 : 0],
            transform: s.history() ? `translateX(${tabWidths[0] + tabGap}px)` : "translateX(0px)",
            backgroundColor: c().accent,
            ...springMotion("all"),
          }}
        />
        <View
          testID="titleResize"
          style={{ position: "absolute", right: -4, width: 8, height: "100%", cursor: "col-resize" }}
          onStartShouldSetResponder={() => true}
          onResponderMove={(e) => s.dragged.set(e.pageX)}
          onResponderRelease={() => {
            if (s.dragged() !== undefined) s.save({ left: s.left() });
            s.dragged.set(undefined);
          }}
          onResponderTerminate={() => s.dragged.set(undefined)}
          onPress={(e) => {
            if (e.clickCount === 2) s.save({ left: dim.left });
          }}
        />
      </View>
      <View
        style={{
          ...row,
          ...fill,
          paddingLeft: 14,
          paddingRight: Math.max(14, 144 - titleBar().right),
          gap: 10,
        }}
      >
        <Branches s={s} />
        <View
          style={{
            ...row,
            ...border(dim.radius),
            height: dim.control,
            overflow: "hidden",
            backgroundColor: c().surface,
            borderColor: c().line,
            boxShadow: c().controlShadow,
          }}
        >
          {(["pull", "push"] as const).map((kind) => {
            const count = () => (kind === "pull" ? s.data()?.behind : s.data()?.ahead) ?? 0;
            const highlight = () => kind === "pull" && count() > 0;
            const iconColor = () => (highlight() ? c().ink : c().ink2);
            return (
              <Btn
                id={kind}
                style={{
                  height: dim.control - 2,
                  paddingHorizontal: 10,
                  borderRadius: 0,
                  borderWidth: 0,
                  boxShadow: undefined,
                  borderLeftWidth: kind === "push" ? 1 : 0,
                  borderColor: c().line,
                }}
                disabled={!!s.busy()}
                onPress={() => s.run({ kind })}
              >
                <View style={{ ...row, gap: 5 }}>
                  <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
                    <Icon name={kind} color={iconColor()} busy={s.busy() === kind} />
                    {kind === "pull" ? (
                      <View
                        style={{
                          position: "absolute",
                          top: -0.5,
                          right: -2,
                          width: 5,
                          height: 5,
                          borderRadius: 2.5,
                          backgroundColor: c().dotAccent,
                          opacity: highlight() ? 1 : 0,
                          transform: highlight() ? "scale(1)" : "scale(0.25)",
                          ...motion(260, "opacity, transform"),
                        }}
                      />
                    ) : null}
                  </View>
                  <Text
                    style={{
                      ...font(12.5, highlight() ? c().ink : c().ink2),
                      lineHeight: 15,
                      fontWeight: highlight() ? 500 : 400,
                      ...tabular,
                    }}
                  >
                    {kind === "pull" ? "拉取" : "推送"}
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: highlight() ? c().dotAccent : c().ink2,
                        visibility: count() > 0 ? "visible" : "hidden",
                      }}
                    >
                      {" " + count()}
                    </Text>
                  </Text>
                </View>
              </Btn>
            );
          })}
        </View>
        <View style={{ height: 16, width: 1, backgroundColor: c().line }} />
        <Repositories s={s} />
      </View>
    </TitleBar>
  );
}
