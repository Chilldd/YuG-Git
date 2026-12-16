import { reduceMotion, computed, Text, View, signal, cleanup } from "nsh";
import { Dialog, ResizablePanelGroup, ResizablePanel } from "nsh/base";
import { Window } from "nsh/desktop";
import { pathOf, type GitService } from "../contracts/git";
import { dim, fill, font, monoFont, motion, palette as c, pulse, row, border } from "../design/theme";
import { Banner, Btn, Flyout, Skeleton } from "../ui/controls";
import { Files } from "../features/Files";
import { Diff } from "../features/Diff";
import { TopBar } from "../features/Navigation";
import { CommitPanel } from "../features/CommitPanel";
import { History, historyState } from "../features/History";
import { t } from "nsh/i18n";
import { createState, type State } from "./state";

function Footer(props: { s: State }) {
  const s = props.s;
  function scenario(key: "empty" | "blocked" | "conflict") {
    if (s.busy()) return;

    const value = !s[key]();
    s.reset();
    s.history.set(false);
    s[key].set(value);
  }
  return (
    <View
      style={{
        ...row,
        height: dim.foot,
        paddingHorizontal: 14,
        gap: 8,
        backgroundColor: c().chrome,
        borderTopWidth: 1,
        borderColor: c().line,
      }}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: s.busy() ? c().accent : c().dotAccent,
          ...motion(260, "background-color, opacity"),
          ...(s.busy() ? pulse(900) : {}),
        }}
      />
      <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>
        {s.repo() ? `${s.repo()} · ${s.data()?.branch ?? "…"}` : "尚未打开仓库"}
      </Text>
      <View style={{ width: 1, height: 12, backgroundColor: c().line }} />
      <Text accessibilityLiveRegion="polite" style={{ ...fill, ...font(11.5, c().ink2), numberOfLines: 1 }}>
        {s.status()}
      </Text>
      <View style={{ ...row, gap: 4 }}>
        {(["empty", "blocked", "conflict"] as const).map((k, i) => (
          <Btn
            label={["空工作区", "模拟受阻", "模拟冲突"][i]}
            selected={s[k]()}
            size={11}
            style={{ height: 22, paddingHorizontal: 8, borderRadius: 5 }}
            onPress={() => scenario(k)}
          />
        ))}
      </View>
      <View style={{ width: 1, height: 12, backgroundColor: c().line }} />
      <Flyout
        open={s.popup}
        id="theme"
        width={148}
        end
        above
        trigger={<Btn label={t("theme")} size={11} style={{ height: 22, paddingHorizontal: 8, borderRadius: 5 }} />}
      >
        {(["system", "light", "dark"] as const).map((theme, i) => (
          <Btn
            label={[t("system"), t("light"), t("dark")][i]}
            selected={s.pref().theme === theme}
            style={{ justifyContent: "flex-start", height: 30, paddingHorizontal: 10 }}
            onPress={() => {
              s.save({ theme });
              s.popup.set("");
            }}
          />
        ))}
      </Flyout>
    </View>
  );
}

function Blocker(props: { s: State }) {
  const s = props.s;
  const paths = () => s.files().slice(0, 2).map(pathOf).join("    ");
  return (
    <Banner reveal tone={s.conflict() ? "danger" : "warn"} style={{ gap: 6 }}>
      <View style={{ ...row, gap: 8 }}>
        <Text style={{ ...fill, ...font(12.5, c().warnInk), fontWeight: 500 }}>
          操作受阻 · {s.conflict() ? "请先解决文件冲突" : "本地修改可能被覆盖，请先提交或撤销相关改动"}
        </Text>
        <Btn
          label={s.raw() ? "收起原始输出" : "查看 Git 原始输出"}
          size={12}
          framed
          style={{ height: 26, backgroundColor: c().surface }}
          onPress={() => s.raw.set(!s.raw())}
        />
        <Btn label="知道了" size={12} framed style={{ height: 26 }} onPress={() => s.blocked.set(false)} />
      </View>
      <Text style={monoFont(11.5, c().warnInk)}>{paths()}</Text>
      {s.raw() ? (
        <View
          style={{
            ...border(7),
            borderColor: c().line,
            backgroundColor: c().canvas,
            padding: 10,
            marginTop: 2,
          }}
        >
          <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>
            error: {s.conflict() ? "unmerged files" : "Your local changes would be overwritten by checkout"}
            {"\n"}
            {paths()}
            {"\n"}Aborting
          </Text>
        </View>
      ) : null}
    </Banner>
  );
}

function Workspace(props: { s: State }) {
  const s = props.s;
  const h = historyState(s);
  const items = computed(() => (s.history() ? (h.current()?.files ?? []) : s.files()));
  const active = computed(() =>
    s.history() ? (items().find((f) => pathOf(f) === h.path()) ?? items()[0]) : s.file(),
  );
  const ready = computed(() => !!s.data());
  const hasFiles = computed(() => s.files().length > 0);
  const loadingHistory = signal(false);
  let first = true,
    timer: ReturnType<typeof setTimeout>;
  cleanup(() => clearTimeout(timer));
  function log() {
    if (first) {
      first = false;
      loadingHistory.set(true);
      timer = setTimeout(() => loadingHistory.set(false), 240);
    }
    return <View style={fill}>{loadingHistory() ? <Skeleton log /> : <History s={s} h={h} />}</View>;
  }
  const handle = () => ({ backgroundColor: c().line });
  let lastAxis = "",
    lastTime = 0;
  return (
    <View
      testID="workspace"
      style={fill}
      onTouchStartCapture={(e) => {
        const axis =
          Math.abs(e.locationX - s.left()) < 5
            ? "left"
            : s.history() && e.locationX > s.left() && Math.abs(e.locationY - s.log()) < 5
              ? "log"
              : "";
        if (axis && axis === lastAxis && Date.now() - lastTime < 400) {
          s.save(axis === "left" ? { left: dim.left } : { log: dim.log });
          lastAxis = "";
        } else {
          lastAxis = axis;
          lastTime = Date.now();
        }
      }}
    >
      <ResizablePanelGroup
        axis="horizontal"
        style={fill}
        handleStyle={handle()}
        handleThumbStyle={{ opacity: 0 }}
      >
        <ResizablePanel
          testID="sidebar"
          onLayout={(e) => s.measured.set(e.bounds.size.width)}
          size={s.left()}
          minSize={230}
          maxSize={s.maxLeft()}
          onResize={(e) => s.save({ left: e.size })}
          style={{ backgroundColor: c().chrome }}
        >
          {s.loading() ? (
            <Skeleton />
          ) : s.history() ? (
            <Files s={s} items={items()} active={active()} readOnly select={(f) => h.path.set(pathOf(f))} />
          ) : (
            <Files s={s} items={items()} active={active()} select={(f) => s.selected.set(pathOf(f))} />
          )}
          {!s.history() && !s.loading() && hasFiles() ? <CommitPanel s={s} /> : null}
        </ResizablePanel>
        <ResizablePanel minSize={340}>
          {s.loading() ? (
            <View style={{ ...fill, flexDirection: "row" }}>
              <Skeleton code />
              {s.pref().split ? <Skeleton code /> : null}
            </View>
          ) : !ready() ? (
            <View style={{ ...fill, alignItems: "center", justifyContent: "center" }}>
              <Btn label="重新加载" framed onPress={() => void s.load(s.repo())} />
            </View>
          ) : s.history() ? (
            <ResizablePanelGroup
              axis="vertical"
              style={fill}
              handleStyle={handle()}
              handleThumbStyle={{ opacity: 0 }}
            >
              <ResizablePanel
                testID="log"
                size={s.log()}
                minSize={140}
                maxSize={s.maxLog()}
                onResize={(e) => s.save({ log: e.size })}
              >
                {log()}
              </ResizablePanel>
              <ResizablePanel minSize={160}>
                <Diff s={s} file={active()} commit={h.current()} />
              </ResizablePanel>
            </ResizablePanelGroup>
          ) : (
            <Diff s={s} file={active()} />
          )}
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}

export function Shell(props: { service: GitService }) {
  const service = props.service;
  const s = createState(service);
  return (
    <Window
      id="main"
      title="yug-git"
      titleBar={{ style: "hidden", height: 46 }}
      defaultSize={{ width: 1280, height: 800 }}
      minSize={{ width: 900, height: 540 }}
      restoreBounds
    >
      <View style={{ ...fill, backgroundColor: c().canvas }}>
        <TopBar s={s} />
        {s.blocked() ? <Blocker s={s} /> : null}
        <Workspace s={s} />
        <Footer s={s} />
        <Dialog
          role="alertdialog"
          open={!!s.confirm()}
          onOpenChange={(e) => {
            if (!e.open) s.confirm.set(undefined);
          }}
          animation={reduceMotion() ? "none" : "fade"}
          style={{
            ...border(14),
            borderColor: c().lineStrong,
            backgroundColor: c().overlayBg,
            boxShadow: c().dialogShadow,
            padding: 22,
            gap: 20,
            width: 372,
          }}
        >
          <Text style={{ ...font(14, c().ink), lineHeight: 22, fontWeight: 500 }}>{s.confirm()?.message}</Text>
          <View style={{ ...row, justifyContent: "flex-end", gap: 8 }}>
            <Btn label={t("cancel")} framed style={{ height: 30, paddingHorizontal: 14 }} onPress={() => s.confirm.set(undefined)} />
            <Btn
              main
              label={t("confirm")}
              style={{ height: 30, paddingHorizontal: 16 }}
              onPress={() => {
                const v = s.confirm();
                if (v) s.run(v.action);
              }}
            />
          </View>
        </Dialog>
      </View>
    </Window>
  );
}
