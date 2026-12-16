import { reduceMotion, computed, Text, View, signal, cleanup } from "nsh";
import { Dialog, ResizablePanelGroup, ResizablePanel } from "nsh/base";
import { Window } from "nsh/desktop";
import { pathOf, type GitService } from "../contracts/git";
import { dim, fill, font, palette as c, row, mono, border } from "../design/theme";
import { Btn, Flyout, Skeleton, contentOpacity } from "../ui/controls";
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
        paddingHorizontal: 16,
        gap: 8,
        backgroundColor: c().chrome,
        borderTopWidth: 1,
        borderColor: c().line,
      }}
    >
      <Text style={font(11.5, c().ink3)}>
        {s.repo()} · {s.data()?.branch} · 模拟工作区
      </Text>
      <Text accessibilityLiveRegion="polite" style={{ ...fill, ...font(11.5, c().ink2), numberOfLines: 1 }}>
        {s.status()}
      </Text>
      {(["empty", "blocked", "conflict"] as const).map((k, i) => (
        <Btn
          label={["空工作区", "模拟受阻", "模拟冲突"][i]}
          selected={s[k]()}
          size={11.5}
          onPress={() => scenario(k)}
        />
      ))}
      <Flyout
        open={s.popup}
        id="theme"
        width={144}
        end
        above
        trigger={<Btn label={t("theme")} size={11.5} />}
      >
        {(["system", "light", "dark"] as const).map((theme, i) => (
          <Btn
            label={[t("system"), t("light"), t("dark")][i]}
            selected={s.pref().theme === theme}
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
  const opacity = contentOpacity();
  const s = props.s;
  const paths = () => s.files().slice(0, 2).map(pathOf).join("    ");
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 8, opacity, gap: 5, backgroundColor: c().warnBg }}>
      <View style={{ ...row, gap: 8 }}>
        <Text style={{ ...fill, ...font(13, c().warnInk) }}>
          操作受阻 · {s.conflict() ? "请先解决文件冲突" : "本地修改可能被覆盖，请先提交或撤销相关改动"}
        </Text>
        <Btn label={s.raw() ? "收起原始输出" : "查看 Git 原始输出"} onPress={() => s.raw.set(!s.raw())} />
        <Btn label="知道了" onPress={() => s.blocked.set(false)} />
      </View>
      <Text style={{ ...font(12, c().warnInk), fontFamily: mono }}>{paths()}</Text>
      {s.raw() ? (
        <Text style={{ ...font(12), fontFamily: mono, userSelect: "text" }}>
          error: {s.conflict() ? "unmerged files" : "Your local changes would be overwritten by checkout"}
          {"\n"}
          {paths()}
          {"\n"}Aborting
        </Text>
      ) : null}
    </View>
  );
}
function Workspace(props: { s: State }) {
  const s = props.s;
  const h = historyState(s);
  const items = computed(() => (s.history() ? (h.current()?.files ?? []) : s.files()));
  const active = computed(() =>
    s.history() ? (items().find((f) => pathOf(f) === h.path()) ?? items()[0]) : s.file(),
  );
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
          {!s.history() && !s.loading() && s.files().length ? <CommitPanel s={s} /> : null}
        </ResizablePanel>
        <ResizablePanel minSize={340}>
          {s.loading() ? (
            <View style={{ ...fill, flexDirection: "row" }}>
              <Skeleton code />
              {s.pref().split ? <Skeleton code /> : null}
            </View>
          ) : !s.data() ? (
            <Btn label="重新加载" onPress={() => void s.load(s.repo())} />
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
          style={{ ...border(), backgroundColor: c().canvas, padding: 20, gap: 18, width: 360 }}
        >
          <Text style={font(14)}>{s.confirm()?.message}</Text>
          <View style={{ ...row, justifyContent: "flex-end", gap: 8 }}>
            <Btn label={t("cancel")} onPress={() => s.confirm.set(undefined)} />
            <Btn
              main
              label={t("confirm")}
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
