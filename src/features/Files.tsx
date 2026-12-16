import { computed, signal, Scroll, Text, View } from "nsh";
import { Checkbox } from "nsh/base";
import { Menu } from "nsh/desktop";
import { pathOf, type Change } from "../contracts/git";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, font, mono, row, fill, motion } from "../design/theme";
import { Icon, Btn, Search, contentOpacity, Reveal } from "../ui/controls";
function Check(p: { on: boolean; partial?: boolean; toggle: () => void; label: string }) {
  return (
    <Checkbox
      testID={p.label}
      accessibilityLabel={p.label}
      checked={p.on}
      indeterminate={p.partial}
      onChange={p.toggle}
      style={{
        width: 14,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        borderWidth: 1,
        borderColor: p.on || p.partial ? c().lineStrong : c().cbBorder,
        backgroundColor: p.on || p.partial ? c().cbBg : "transparent",
        ...motion(),
      }}
      indicator={
        p.partial ? (
          <View style={{ width: 7, height: 1.5, borderRadius: 1, backgroundColor: c().cbInk }} />
        ) : (
          <Icon name="check" color={c().cbInk} />
        )
      }
    />
  );
}
export function Files(p: {
  s: State;
  items: Change[];
  active?: Change;
  select: (f: Change) => void;
  readOnly?: boolean;
}) {
  const s = p.s,
    search = signal(false),
    q = signal(""),
    collapsed = signal<string[]>([]);
  const tree = computed(() => (p.readOnly ? s.pref().historyTree : s.pref().tree));
  const opacity = contentOpacity(() => p.items, tree);
  const filtered = computed(() => p.items.filter((f) => pathOf(f).toLowerCase().includes(q().toLowerCase())));
  const groups = computed(() => [...new Set(filtered().map((f) => f.dir))]);
  function entry(f: Change) {
    const path = pathOf(f),
      on = () => s.chosen().includes(path),
      active = () => p.active === f;
    const conflict = () => !p.readOnly && s.conflict() && f === p.items[0];
    return (
      <View
        style={{
          ...row,
          opacity: s.busy() === "commit" && on() && !p.readOnly ? 0.48 : 1,
          height: tree() ? 32 : 58,
          paddingLeft: tree() ? 32 : 16,
          paddingRight: 16,
          gap: 10,
          backgroundColor: active() ? c().selected : "transparent",
          ...motion(120),
        }}
        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
        onContextMenu={(e) =>
          void Menu.popup([{ label: t("copy"), onSelect: () => void s.copy(path) }], e.pagePosition)
        }
      >
        {active() ? (
          <View
            style={{
              position: "absolute",
              left: 0,
              width: 2,
              top: 9,
              bottom: 9,
              backgroundColor: c().accent,
            }}
          />
        ) : null}
        {!p.readOnly ? (
          <Check
            label={"勾选 " + f.name}
            on={on()}
            toggle={() =>
              s.chosen.update((list) => (on() ? list.filter((v) => v !== path) : [...list, path]))
            }
          />
        ) : null}
        <View
          testID={"file-" + f.name}
          role="button"
          focusable
          onPress={() => p.select(f)}
          tooltip={path}
          style={{ ...row, ...fill, height: "100%", gap: 6 }}
          focusVisibleStyle={{ outlineColor: c().accent, outlineWidth: 1 }}
        >
          <View style={{ ...fill, gap: 2 }}>
            <Text
              style={{
                ...font(13.5, active() ? c().ink : c().ink2),
                fontWeight: active() ? 500 : 400,
                numberOfLines: 1,
              }}
            >
              {f.name}
            </Text>
            {!tree() ? <Text style={{ ...font(11.5, c().ink3), numberOfLines: 1 }}>{f.dir}</Text> : null}
          </View>
          <Text
            style={{
              ...font(
                11.5,
                conflict() || f.status === "D" ? c().delInk : f.status === "A" ? c().addInk : c().modInk,
              ),
              fontWeight: 600,
            }}
          >
            {conflict() ? "!" : f.status}
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View style={fill}>
      <View
        style={{
          ...row,
          height: 46,
          paddingHorizontal: 16,
          gap: 10,
          borderBottomWidth: 1,
          borderColor: c().line,
        }}
      >
        {!p.readOnly ? (
          <Check
            label="全选"
            on={!!p.items.length && s.chosen().length === p.items.length}
            partial={s.chosen().length > 0 && s.chosen().length < p.items.length}
            toggle={() => s.chosen.set(s.chosen().length === p.items.length ? [] : p.items.map(pathOf))}
          />
        ) : null}
        <Text style={{ ...fill, ...font(12.5, c().ink2), fontWeight: 400 }}>
          {t("files", { count: String(p.items.length) })}
        </Text>
        <Btn
          tip="切换目录树 / 扁平列表"
          icon="tree"
          selected={tree()}
          onPress={() => s.save(p.readOnly ? { historyTree: !tree() } : { tree: !tree() })}
        />
        <Btn
          tip="按文件名过滤"
          icon="search"
          selected={search()}
          onPress={() => {
            search.set(!search());
            q.set("");
          }}
        />
      </View>
      {search() ? (
        <Reveal style={{ padding: 10 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} />
        </Reveal>
      ) : null}
      <Scroll style={{ ...fill, opacity, paddingTop: 6 }}>
        {!filtered().length ? (
          <Text style={{ ...font(13, c().ink3), padding: 25, textAlign: "center" }}>
            {p.items.length ? "未匹配到相关文件" : p.readOnly ? "暂无文件" : "工作区干净"}
          </Text>
        ) : null}
        {tree()
          ? groups().map((dir) => (
              <View>
                <View
                  role="button"
                  focusable
                  onPress={() => {
                    collapsed.update((list) =>
                      list.includes(dir) ? list.filter((d) => d !== dir) : [...list, dir],
                    );
                  }}
                  style={{ ...row, height: 32, paddingHorizontal: 12, gap: 6 }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Icon name="down" rotate={collapsed().includes(dir)} />
                  <Icon name="folder" />
                  <Text style={{ ...font(11.5, c().ink2), fontFamily: mono, numberOfLines: 1, flex: 1 }}>
                    {dir}
                  </Text>
                </View>
                {!collapsed().includes(dir)
                  ? filtered()
                      .filter((f) => f.dir === dir)
                      .map(entry)
                  : null}
              </View>
            ))
          : filtered().map(entry)}
      </Scroll>
    </View>
  );
}
