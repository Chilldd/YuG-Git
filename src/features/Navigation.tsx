import { computed, signal, Scroll, View, Text, windowSize } from "nsh";
import { TitleBar } from "nsh/base";
import { Btn, Flyout, Icon, Search } from "../ui/controls";
import { palette as c, row, fill, font, motion, border, dim, mono } from "../design/theme";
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
      width={384}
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
            maxWidth: Math.max(92, Math.min(160, windowSize().width - s.left() - 500)),
          }}
        >
          <Icon name="down" />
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
            borderRadius: 7,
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
          <Btn main label="创建" onPress={create} />
        </View>
      ) : null}
      <Scroll style={{ maxHeight: 320 }}>
        {list().map((b) => (
          <View
            style={{
              ...row,
              height: b === branch() ? 34 : 40,
              marginBottom: 3,
              marginRight: 4,
              borderRadius: 7,
              backgroundColor: b === branch() ? c().pillBg : "transparent",
              paddingHorizontal: 10,
              gap: 5,
              ...motion(120),
            }}
            onMouseEnter={() => hover.set(b)}
            onMouseLeave={() => hover.set("")}
            hoverStyle={{ backgroundColor: b === branch() ? c().pillBg : c().hover }}
          >
            <View
              testID={"branch-" + b}
              focusable
              role="button"
              onFocus={() => hover.set(b)}
              onPress={() => (b !== branch() ? s.run({ kind: "switch", branch: b }) : s.popup.set(""))}
              style={{ ...fill, justifyContent: "center", height: "100%" }}
            >
              <Text
                style={{
                  ...font(12.5, b === branch() || hover() === b ? c().ink : c().ink2),
                  fontFamily: mono,
                  letterSpacing: -0.125,
                  fontWeight: b === branch() ? 500 : 400,
                  numberOfLines: 1,
                }}
              >
                {b}
              </Text>
            </View>
            {b === branch() ? (
              <Text style={font(11.5, c().ink3)}>当前分支</Text>
            ) : hover() === b ? (
              <View style={row}>
                <Btn label="更新并合入" size={12} main onPress={() => s.run({ kind: "update", branch: b })} />
                <Btn label="合并" size={12} onPress={() => s.run({ kind: "merge", branch: b })} />
                <Btn
                  icon="trash"
                  tip={"删除分支 " + b}
                  color={c().delInk}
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
        ))}
        {!list().length ? <Text style={font(13, c().ink3)}>没有匹配的分支</Text> : null}
      </Scroll>
      <View
        style={{
          ...row,
          justifyContent: "space-between",
          paddingHorizontal: 4,
          paddingTop: 7,
          paddingBottom: 1,
          borderTopWidth: 1,
          borderColor: c().lineSoft,
        }}
      >
        <Text style={font(11, c().ink3)}>点击切换分支</Text>
        <Text style={font(11, c().ink3)}>悬停可「更新并合入」或合并</Text>
      </View>
    </Flyout>
  );
}
function Repositories(props: { s: State }) {
  const s = props.s;
  const q = signal("");
  const pins = () => s.pref().pins;
  const visible = computed(() => {
    const limit = Math.min(
      4,
      Math.max(
        1,
        Math.floor(
          (windowSize().width - s.left() - 520 - Math.max(0, (s.data()?.branch.length ?? 0) - 8) * 6) / 100,
        ),
      ),
    );
    const ids = pins().slice(0, limit);
    return ids.includes(s.repo()) ? ids : [s.repo(), ...ids.slice(0, limit - 1)];
  });
  const matches = computed(() =>
    s.repos.filter((r) => {
      let i = 0;
      const target = q().trim().toLowerCase();
      for (const ch of r.id.toLowerCase()) if (ch === target[i]) i++;
      return i === target.length;
    }),
  );
  return (
    <View style={{ ...row, ...fill, gap: 3 }}>
      <Icon name="folder" />
      {visible().map((id) => (
        <Btn
          label={id}
          dot={s.repo() === id ? c().accent : undefined}
          weight={s.repo() === id ? 500 : 400}
          size={12.5}
          color={s.repo() === id ? c().ink : c().ink3}
          style={{ paddingHorizontal: 6, flexShrink: 1 }}
          onPress={() => s.switchRepo(id)}
        />
      ))}
      <Flyout
        id="repos"
        open={s.popup}
        end
        width={380}
        trigger={
          <Btn id="repos" label={"全部 " + s.repos.length} size={12}>
            <Icon name="down" />
          </Btn>
        }
      >
        <Search focus id="repoSearch" value={q} hint={t("repoSearch")} />
        <Scroll style={{ maxHeight: 380 }}>
          {[true, false].map((pin) => (
            <View>
              <Text style={{ ...font(11.5, c().ink3), padding: 8 }}>{pin ? "常用置顶" : "其他仓库"}</Text>
              {matches()
                .filter((r) => pins().includes(r.id) === pin)
                .map((r) => (
                  <View
                    style={{
                      ...row,
                      paddingHorizontal: 8,
                      height: 46,
                      borderRadius: 5,
                      backgroundColor: s.repo() === r.id ? c().selected : "transparent",
                    }}
                    hoverStyle={{ backgroundColor: c().hover }}
                  >
                    <View
                      role="button"
                      focusable
                      onPress={() => {
                        q.set("");
                        s.switchRepo(r.id);
                      }}
                      style={{ ...fill, gap: 2 }}
                    >
                      <Text style={font()}>{r.id}</Text>
                      <Text style={{ ...font(11.5, c().ink3), numberOfLines: 1 }}>{r.path}</Text>
                    </View>
                    <Btn
                      tip={pin ? "取消置顶" : "置顶"}
                      onPress={() =>
                        s.save({ pins: pin ? pins().filter((id) => id !== r.id) : [...pins(), r.id] })
                      }
                    >
                      <Icon name="star" solid={pin} color={pin ? c().accent : c().ink3} />
                    </Btn>
                  </View>
                ))}
            </View>
          ))}
          {!matches().length ? <Text style={font()}>未匹配到仓库</Text> : null}
        </Scroll>
      </Flyout>
    </View>
  );
}
export function TopBar(props: { s: State }) {
  const s = props.s;
  const tabWidths = [70, 52];
  const tabGap = 8;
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
          paddingLeft: 16,
          gap: tabGap,
          borderRightWidth: 1,
          borderColor: c().line,
        }}
      >
        {[t("changes"), t("history")].map((label, i) => (
          <Btn
            label={label}
            size={14}
            color={s.history() === (i === 1) ? c().ink : c().ink3}
            style={{ width: tabWidths[i], paddingHorizontal: 9, height: 36 }}
            onPress={() => s.history.set(i === 1)}
          >
            {i === 0 ? (
              <Text
                style={{
                  ...font(11, c().ink2),
                  paddingHorizontal: 5,
                  backgroundColor: c().pillBg,
                  borderRadius: 5,
                }}
              >
                {s.files().length}
              </Text>
            ) : null}
          </Btn>
        ))}
        <View
          style={{
            position: "absolute",
            bottom: 0,
            left: 16,
            height: 2,
            width: tabWidths[s.history() ? 1 : 0],
            transform: s.history() ? `translateX(${tabWidths[0] + tabGap}px)` : "translateX(0px)",
            backgroundColor: c().accent,
            ...motion(240, "all"),
          }}
        />
        <View
          testID="titleResize"
          style={{ position: "absolute", right: -4, width: 8, height: "100%" }}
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
      <View style={{ ...row, ...fill, paddingHorizontal: 12, gap: 12 }}>
        <Branches s={s} />
        <View
          style={{
            ...row,
            ...border(),
            height: dim.control,
            overflow: "hidden",
            backgroundColor: c().surface,
            borderColor: c().line,
          }}
        >
          {(["pull", "push"] as const).map((kind) => (
            <Btn
              id={kind}
              icon={kind}
              dot={kind === "pull" && s.data()?.behind ? c().dotAccent : undefined}
              style={{
                height: dim.control - 2,
                paddingHorizontal: 11,
                borderRadius: 0,
                borderLeftWidth: kind === "push" ? 1 : 0,
                borderColor: c().line,
              }}
              busy={s.busy() === kind}
              disabled={!!s.busy()}
              onPress={() => s.run({ kind })}
            >
              <Text style={font(12.5, kind === "pull" && s.data()?.behind ? c().ink : c().ink2)}>
                {kind === "pull" ? "拉取 " : "推送 "}
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    color: kind === "pull" && s.data()?.behind ? c().ink2 : c().ink3,
                  }}
                >
                  {(kind === "pull" ? s.data()?.behind : s.data()?.ahead) ?? 0}
                </Text>
              </Text>
            </Btn>
          ))}
        </View>
        <View style={{ height: 18, width: 1, backgroundColor: c().line }} />
        <Repositories s={s} />
      </View>
    </TitleBar>
  );
}
