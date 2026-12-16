import { computed, signal, Scroll, Text, View } from "nsh";
import { Menu } from "nsh/desktop";
import { pathOf, splitGitPath, type Change, type FileState, type FileStatus, type StatusCode } from "../contracts/git";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { palette as c, font, monoFont, row, fill, motion, dim } from "../design/theme";
import { ActiveBar, Badge, Check, Icon, Btn, PanelHeader, Search, contentOpacity, Reveal } from "../ui/controls";

const statusGlyph: Record<StatusCode, string> = {
  unchanged: "·",
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typeChanged: "T",
  unmerged: "U",
  untracked: "?",
};

function twoColumnLabel(state: FileState): string {
  if (state.kind === "untracked") return "??";
  const idx = state.index ? statusGlyph[state.index] : "·";
  const wt = state.worktree ? statusGlyph[state.worktree] : "·";
  return idx + wt;
}

function twoColumnTone(file: FileStatus): "accent" | "add" | "del" | "neutral" {
  if (file.state.kind === "unmerged" || !file.eligibility.allowed) return "del";
  if (file.state.kind === "untracked" || file.state.index === "added") return "add";
  if (file.state.index === "deleted" || file.state.worktree === "deleted") return "del";
  return "accent";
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
  const listKey = computed(() => p.items.map(pathOf).join("\n"));
  const opacity = contentOpacity(listKey, tree);
  const filtered = computed(() => p.items.filter((f) => pathOf(f).toLowerCase().includes(q().toLowerCase())));
  const groups = computed(() => [...new Set(filtered().map((f) => f.dir))]);

  function entry(f: Change) {
    const path = pathOf(f),
      on = () => s.chosen().includes(path),
      active = () => p.active === f;
    const conflict = () => !p.readOnly && s.conflict() && f === p.items[0];
    const badgeTone = () => (conflict() || f.status === "D" ? "del" : f.status === "A" ? "add" : "accent");

    return (
      <View
        style={{
          ...row,
          opacity: s.busy() === "commit" && on() && !p.readOnly ? 0.45 : 1,
          height: tree() ? 32 : 52,
          marginHorizontal: 8,
          marginBottom: 2,
          paddingLeft: tree() ? 22 : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 9,
          backgroundColor: active() ? c().selected : "transparent",
          ...motion(120),
        }}
        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
        onContextMenu={(e) =>
          void Menu.popup([{ label: t("copy"), onSelect: () => void s.copy(path) }], e.pagePosition)
        }
      >
        {active() ? <ActiveBar inset={tree() ? 7 : 11} /> : null}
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
          style={{ ...row, ...fill, height: "100%", gap: 8, cursor: "pointer" }}
          focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
        >
          <View style={{ ...fill, gap: 2, justifyContent: "center" }}>
            <Text
              style={{
                ...font(13, active() ? c().ink : c().ink2),
                fontWeight: active() ? 500 : 400,
                numberOfLines: 1,
              }}
            >
              {f.name}
            </Text>
            {!tree() ? <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{f.dir}</Text> : null}
          </View>
          <Badge
            label={conflict() ? "!" : f.status}
            tone={badgeTone()}
            mono
            size={10.5}
            weight={600}
            style={{ width: 18, height: 18, paddingHorizontal: 0, paddingVertical: 0 }}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 9 }}>
        {!p.readOnly ? (
          <Check
            label="全选"
            on={!!p.items.length && s.chosen().length === p.items.length}
            partial={s.chosen().length > 0 && s.chosen().length < p.items.length}
            toggle={() => s.chosen.set(s.chosen().length === p.items.length ? [] : p.items.map(pathOf))}
          />
        ) : null}
        <Text style={{ ...fill, ...font(12, c().ink2), fontWeight: 500 }}>
          {t("files", { count: String(p.items.length) })}
        </Text>
        <View style={{ ...row, gap: 2 }}>
          <Btn
            tip="切换目录树 / 扁平列表"
            icon="tree"
            selected={tree()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => s.save(p.readOnly ? { historyTree: !tree() } : { tree: !tree() })}
          />
          <Btn
            tip="按文件名过滤"
            icon="search"
            selected={search()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => {
              search.set(!search());
              q.set("");
            }}
          />
        </View>
      </PanelHeader>
      {search() ? (
        <Reveal style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} />
        </Reveal>
      ) : null}
      <Scroll style={{ ...fill, opacity, paddingTop: 6, paddingBottom: 8 }}>
        {!filtered().length ? (
          <Text style={{ ...font(12.5, c().ink3), padding: 28, textAlign: "center" }}>
            {p.items.length ? "未匹配到相关文件" : p.readOnly ? "暂无文件" : "工作区干净"}
          </Text>
        ) : null}
        {tree()
          ? groups().map((dir) => (
              <View style={{ marginBottom: 4 }}>
                <View
                  role="button"
                  focusable
                  onPress={() => {
                    collapsed.update((list) =>
                      list.includes(dir) ? list.filter((d) => d !== dir) : [...list, dir],
                    );
                  }}
                  style={{
                    ...row,
                    height: 30,
                    marginHorizontal: 8,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    gap: 6,
                    cursor: "pointer",
                    ...motion(120),
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Icon name="down" size={12} color={c().ink3} rotate={collapsed().includes(dir)} />
                  <Icon name="folder" size={13} color={c().ink3} />
                  <Text style={{ ...monoFont(11.5, c().ink2), numberOfLines: 1, flex: 1 }}>{dir}</Text>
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

export function OverviewFiles(p: {
  s: State;
  items: FileStatus[];
  active?: FileStatus;
  select: (f: FileStatus) => void;
}) {
  const s = p.s;
  const search = signal(false);
  const q = signal("");
  const collapsed = signal<string[]>([]);
  const tree = computed(() => s.pref().tree);
  const listKey = computed(() => p.items.map((f) => f.path).join("\n"));
  const opacity = contentOpacity(listKey, tree);
  const filtered = computed(() => {
    const query = q().trim().toLowerCase();
    if (!query) return p.items;
    return p.items.filter(
      (f) =>
        f.path.toLowerCase().includes(query) ||
        (f.originalPath?.toLowerCase().includes(query) ?? false),
    );
  });
  const groups = computed(() => [...new Set(filtered().map((f) => splitGitPath(f.path).dir || "根目录"))]);
  const committable = computed(() => p.items.filter((f) => f.eligibility.allowed));

  function entry(f: FileStatus) {
    const display = splitGitPath(f.path);
    const on = () => s.chosen().includes(f.path);
    const active = () => p.active?.path === f.path;
    const canCheck = () => s.capabilities.commit && f.eligibility.allowed;
    const checkTip = () =>
      !f.eligibility.allowed
        ? (f.eligibility.reasonMessage ?? "当前文件暂不允许按文件提交")
        : !s.capabilities.commit
          ? "暂不支持提交"
          : undefined;
    const subtitle = f.originalPath ? `${f.originalPath} → ${f.path}` : display.dir || "根目录";

    return (
      <View
        style={{
          ...row,
          height: tree() ? 32 : 52,
          marginHorizontal: 8,
          marginBottom: 2,
          paddingLeft: tree() ? 22 : 10,
          paddingRight: 10,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          gap: 9,
          backgroundColor: active() ? c().selected : "transparent",
          ...motion(120),
        }}
        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
        onContextMenu={(e) =>
          void Menu.popup([{ label: t("copy"), onSelect: () => void s.copy(f.path) }], e.pagePosition)
        }
      >
        {active() ? <ActiveBar inset={tree() ? 7 : 11} /> : null}
        <Check
          label={"勾选 " + f.path}
          on={on()}
          disabled={!canCheck()}
          tip={checkTip()}
          toggle={() =>
            s.chosen.update((list) => (on() ? list.filter((v) => v !== f.path) : [...list, f.path]))
          }
        />
        <View
          testID={"overviewFile-" + f.path}
          role="button"
          focusable
          onPress={() => p.select(f)}
          tooltip={f.eligibility.reasonMessage ? `${f.path} · ${f.eligibility.reasonMessage}` : f.path}
          style={{ ...row, ...fill, height: "100%", gap: 8, cursor: "pointer" }}
          focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
        >
          <View style={{ ...fill, gap: 2, justifyContent: "center" }}>
            <Text
              style={{
                ...font(13, active() ? c().ink : c().ink2),
                fontWeight: active() ? 500 : 400,
                numberOfLines: 1,
              }}
            >
              {display.name}
            </Text>
            {!tree() ? <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{subtitle}</Text> : null}
          </View>
          <Badge
            label={twoColumnLabel(f.state)}
            tone={twoColumnTone(f)}
            mono
            size={10.5}
            weight={600}
            style={{ minWidth: 26, height: 18, paddingHorizontal: 4, paddingVertical: 0 }}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 9 }}>
        <Check
          label="全选"
          disabled={!s.capabilities.commit || !committable().length}
          tip={!s.capabilities.commit ? "暂不支持提交" : undefined}
          on={!!committable().length && s.chosen().length === committable().length}
          partial={s.chosen().length > 0 && s.chosen().length < committable().length}
          toggle={() =>
            s.chosen.set(
              s.chosen().length === committable().length ? [] : committable().map((f) => f.path),
            )
          }
        />
        <Text style={{ ...fill, ...font(12, c().ink2), fontWeight: 500 }}>
          {t("files", { count: String(p.items.length) })}
        </Text>
        <View style={{ ...row, gap: 2 }}>
          <Btn
            tip="切换目录树 / 扁平列表"
            icon="tree"
            selected={tree()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => s.save({ tree: !tree() })}
          />
          <Btn
            tip="按文件名过滤"
            icon="search"
            selected={search()}
            style={{ width: 26, height: 26, paddingHorizontal: 0 }}
            onPress={() => {
              search.set(!search());
              q.set("");
            }}
          />
        </View>
      </PanelHeader>
      {search() ? (
        <Reveal style={{ paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4 }}>
          <Search focus id="filter" value={q} hint={t("fileSearch")} />
        </Reveal>
      ) : null}
      <Scroll style={{ ...fill, opacity, paddingTop: 6, paddingBottom: 8 }}>
        {!filtered().length ? (
          <Text style={{ ...font(12.5, c().ink3), padding: 28, textAlign: "center" }}>
            {p.items.length ? "未匹配到相关文件" : s.overview()?.isClean ? "工作区干净" : "暂无改动数据"}
          </Text>
        ) : null}
        {tree()
          ? groups().map((dir) => (
              <View style={{ marginBottom: 4 }}>
                <View
                  role="button"
                  focusable
                  onPress={() => {
                    collapsed.update((list) =>
                      list.includes(dir) ? list.filter((d) => d !== dir) : [...list, dir],
                    );
                  }}
                  style={{
                    ...row,
                    height: 30,
                    marginHorizontal: 8,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    gap: 6,
                    cursor: "pointer",
                    ...motion(120),
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <Icon name="down" size={12} color={c().ink3} rotate={collapsed().includes(dir)} />
                  <Icon name="folder" size={13} color={c().ink3} />
                  <Text style={{ ...monoFont(11.5, c().ink2), numberOfLines: 1, flex: 1 }}>{dir}</Text>
                </View>
                {!collapsed().includes(dir)
                  ? filtered()
                      .filter((f) => (splitGitPath(f.path).dir || "根目录") === dir)
                      .map(entry)
                  : null}
              </View>
            ))
          : filtered().map(entry)}
      </Scroll>
    </View>
  );
}
