import { Motion, feedback, springMotion } from "../ui/motion";
import { computed, effect, reduceMotion, signal, Scroll, View, Text, windowSize, type ScrollRef } from "nsh";
import { TitleBar } from "nsh/base";
import { titleBar } from "nsh/desktop";
import type { HeadInfo, LocalBranch, UpstreamTracking } from "../contracts/git";
import { ActiveBar, Badge, BrandLogo, Btn, Flyout, Icon, Search } from "../ui/controls";
import {
  palette as c,
  row,
  fill,
  font,
  monoFont,
  border,
  dim,
  tabular,
} from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 7) : "";
}

function headSummary(head: HeadInfo | undefined, hasRepo: boolean, loading: boolean, failed: boolean): string {
  if (!hasRepo) return "未打开";
  if (loading) return "…";
  if (failed || !head) return "读取失败";
  if (head.kind === "unborn") return `${head.branch ?? "main"} · 尚无提交`;
  if (head.kind === "detached") return `分离 HEAD · ${shortSha(head.commit)}`;
  return head.branch ?? "…";
}

function branchUpstreamBadge(upstream: UpstreamTracking | null): string {
  if (!upstream) return "无上游";
  if (!upstream.aheadBehind) return `${upstream.name} · ?`;
  return `${upstream.name} ↑${upstream.aheadBehind.ahead} ↓${upstream.aheadBehind.behind}`;
}

function Branches(props: { s: State }) {
  const s = props.s;
  const q = signal("");
  const name = signal("");
  const adding = signal(false);
  const createError = signal("");
  const hover = signal("");
  effect(() => {
    void name();
    createError.set("");
  });
  effect(() => {
    if (s.popup() !== "branches") createError.set("");
  });
  const head = () => s.overview()?.head;
  const branchLabel = () =>
    s.capabilities.demoControls
      ? (s.data()?.branch ?? "…")
      : headSummary(head(), !!s.repo(), s.skeleton(), !!s.workspaceError());
  const localBranches = computed<LocalBranch[]>(() => {
    const query = q().trim().toLowerCase();
    const items = s.overview()?.branches ?? [];
    return items.filter((b) => b.name.toLowerCase().includes(query));
  });
  function create() {
    if (!s.capabilities.branchWrite || s.busy()) return;
    createError.set("");
    void s.createBranch(name()).then((ok) => {
      if (ok) {
        name.set("");
        adding.set(false);
        createError.set("");
      } else {
        createError.set(s.noticeError()?.reason ?? "新建分支失败");
      }
    });
  }
  return (
    <Flyout
      open={s.popup}
      id="branches"
      width={392}
      trigger={
        <Btn
          id="branch"
          tip={branchLabel()}
          framed
          disabled={!s.repo()}
          style={{
            backgroundColor: "transparent",
            borderColor: c().lineSoft,
            paddingHorizontal: 10,
            justifyContent: "flex-start",
            width: Math.max(92, Math.min(148, windowSize().width - s.left() - 500)),
          }}
        >
          <Icon name="branch" color={c().ink} />
          <Motion scene="label" value={branchLabel()} direction={s.repoDirection()} style={fill}>
            <Text
              style={{
                ...fill,
                ...font(12.5, c().ink),
                lineHeight: 15,
                fontWeight: 500,
                numberOfLines: 1,
              }}
            >
              {branchLabel()}
            </Text>
          </Motion>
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
          tip={s.capabilities.branchWrite ? "新建分支" : "暂不支持新建分支"}
          disabled={!s.capabilities.branchWrite}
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
      {adding() && s.capabilities.branchWrite ? (
        <View style={{ gap: 6 }}>
          <View style={{ ...row, gap: 8 }}>
            <View style={fill}>
              <Search focus id="newBranch" value={name} hint="输入新分支名称" submit={create} />
            </View>
            <Btn
              id="createBranchSubmit"
              main
              label="创建"
              disabled={!!s.busy()}
              style={{ height: 34, paddingHorizontal: 12 }}
              onPress={create}
            />
          </View>
          {createError() ? (
            <Text style={{ ...font(11.5, c().delInk), lineHeight: 16, paddingHorizontal: 2 }}>
              {createError()}
            </Text>
          ) : null}
        </View>
      ) : null}
      {head()?.kind === "unborn" ? (
        <View
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            backgroundColor: c().selectedSoft,
            justifyContent: "space-between",
          }}
        >
          <Text style={{ ...monoFont(12, c().ink), fontWeight: 500 }}>{head()?.branch ?? "main"}</Text>
          <Badge label="尚无提交" tone="accent" />
        </View>
      ) : null}
      {head()?.kind === "detached" ? (
        <View
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            backgroundColor: c().warnBg,
            justifyContent: "space-between",
          }}
        >
          <Text style={{ ...font(12, c().warnInk), fontWeight: 500 }}>
            分离 HEAD · {shortSha(head()?.commit ?? null)}
          </Text>
          <Badge label={s.capabilities.branchWrite ? "可切回分支" : "只读"} tone="neutral" />
        </View>
      ) : null}
      <Scroll style={{ maxHeight: 320 }}>
        {localBranches().map((b) => {
          const isCurrent = () => b.isCurrent;
          const isHover = () => hover() === b.name;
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
                ...feedback("row"),
              }}
              onMouseEnter={() => hover.set(b.name)}
              onMouseLeave={() => hover.set("")}
              hoverStyle={{ backgroundColor: isCurrent() ? c().selectedSoft : c().hover }}
            >
              <View
                testID={"branch-" + b.name}
                focusable
                role="button"
                tooltip={s.capabilities.branchWrite || isCurrent() ? b.name : "暂不支持切换分支"}
                onFocus={() => hover.set(b.name)}
                onPress={() => {
                  if (isCurrent()) s.popup.set("");
                  else if (s.capabilities.branchWrite) void s.switchBranch(b.name);
                }}
                style={{
                  ...row,
                  ...fill,
                  gap: 7,
                  height: "100%",
                  cursor: s.capabilities.branchWrite || isCurrent() ? "pointer" : "default",
                }}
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
                  {b.name}
                </Text>
              </View>
              {isCurrent() ? (
                <View style={{ ...row, gap: 4, flexShrink: 0 }}>
                  {!s.capabilities.demoControls ? (
                    <Badge label={branchUpstreamBadge(b.upstream)} tone="neutral" mono size={10.5} />
                  ) : null}
                  <Badge label="当前分支" tone="accent" />
                </View>
              ) : s.capabilities.branchWrite && isHover() ? (
                <View style={{ ...row, gap: 4, flexShrink: 0 }}>
                  <Btn
                    id={"updateBranch-" + b.name}
                    label="更新并合入"
                    size={11.5}
                    main
                    disabled={!!s.busy()}
                    style={{ height: 24, paddingHorizontal: 8, borderRadius: 6 }}
                    onPress={() => void s.updateAndMergeBranch(b.name)}
                  />
                  <Btn
                    id={"mergeBranch-" + b.name}
                    label="合并"
                    size={11.5}
                    framed
                    disabled={!!s.busy()}
                    style={{ height: 24, paddingHorizontal: 8, borderRadius: 6, backgroundColor: c().surface }}
                    onPress={() => void s.mergeBranch(b.name)}
                  />
                  <Btn
                    icon="trash"
                    tip={"删除分支 " + b.name}
                    disabled={!!s.busy()}
                    color={c().delInk}
                    style={{ height: 24, width: 24, paddingHorizontal: 0, borderRadius: 6 }}
                    onPress={() => s.requestDeleteBranch(b.name)}
                  />
                </View>
              ) : !s.capabilities.demoControls && b.upstream ? (
                <Badge label={branchUpstreamBadge(b.upstream)} tone="neutral" mono size={10.5} />
              ) : null}
            </View>
          );
        })}
        {!localBranches().length && head()?.kind !== "unborn" ? (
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

  const visible = computed(() => {
    const pinned = s.pinnedRepos();
    const active = s.currentRepo();
    if (!active) return pinned;
    return pinned.some((item) => item.id === active.id) ? pinned : [...pinned, active];
  });
  const totalWidth = computed(() =>
    visible().reduce((max, item) => {
      const r = rects()[item.id];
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
      const target = q().trim().toLowerCase();
      if (!target) return true;
      const haystack = `${s.displayName(r)} ${r.path}`.toLowerCase();
      let i = 0;
      for (const ch of haystack) if (ch === target[i]) i++;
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
            {visible().map((item) => {
              const active = () => s.repo() === item.id;
              return (
                <View
                  style={{ flexShrink: 0, height: "100%", justifyContent: "center" }}
                  onLayout={(e) => {
                    const { x } = e.bounds.origin;
                    const { width } = e.bounds.size;
                    const prev = rects()[item.id];
                    if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.width - width) > 0.5) {
                      rects.set({ ...rects(), [item.id]: { x, width } });
                    }
                  }}
                >
                  <Btn
                    id={"repoTab-" + item.id}
                    label={s.displayName(item)}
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
                    onPress={() => s.switchRepo(item.id)}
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
                ...springMotion("indicator"),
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
        width={412}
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
        <View style={{ ...row, gap: 8 }}>
          <View style={fill}>
            <Search focus id="repoSearch" value={q} hint={t("repoSearch")} />
          </View>
          <Btn
            id="openRepo"
            icon="plus"
            label="打开"
            tip="打开本地 Git 仓库目录"
            framed
            size={12.5}
            color={c().ink}
            disabled={!!s.busy()}
            style={{
              height: 34,
              borderRadius: 8,
              paddingHorizontal: 11,
              borderColor: c().line,
              backgroundColor: c().surface,
            }}
            onPress={() => void s.pickAndOpenFolder()}
          />
        </View>
        <Scroll style={{ maxHeight: 380 }}>
          {[true, false].map((pin) => {
            const group = () => matches().filter((r) => r.pinned === pin);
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
                    {pin ? "常用置顶" : "最近仓库"}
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
                        gap: 4,
                        backgroundColor: active() ? c().selectedSoft : "transparent",
                        ...feedback("row"),
                      }}
                      hoverStyle={{ backgroundColor: active() ? c().selectedSoft : c().hover }}
                    >
                      {active() ? <ActiveBar inset={11} /> : null}
                      <View
                        testID={"repoItem-" + r.id}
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
                            numberOfLines: 1,
                          }}
                        >
                          {s.displayName(r)}
                        </Text>
                        <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>{r.path}</Text>
                      </View>
                      <Btn
                        id={(pin ? "unpin-" : "pin-") + r.id}
                        tip={pin ? "取消置顶" : "置顶"}
                        style={{ width: 26, height: 26, paddingHorizontal: 0 }}
                        onPress={() => void s.togglePin(r.id)}
                      >
                        <Icon name="star" size={13} solid={pin} color={pin ? c().accent : c().ink3} />
                      </Btn>
                      <Btn
                        id={"relocate-" + r.id}
                        tip={"重新定位 " + s.displayName(r)}
                        style={{ width: 26, height: 26, paddingHorizontal: 0 }}
                        onPress={() => void s.pickAndRelocate(r.id)}
                      >
                        <Icon name="folder" size={13} color={c().ink3} />
                      </Btn>
                      <Btn
                        id={"remove-" + r.id}
                        tip={"从列表移除 " + s.displayName(r)}
                        style={{ width: 26, height: 26, paddingHorizontal: 0 }}
                        onPress={() => s.requestRemoveRepository(r.id)}
                      >
                        <Icon name="trash" size={13} color={c().delInk} />
                      </Btn>
                    </View>
                  );
                })}
              </View>
            );
          })}
          {!matches().length ? (
            <Text style={{ ...font(12.5, c().ink3), paddingVertical: 20, textAlign: "center" }}>
              {s.repos().length ? "未匹配到仓库" : "尚未打开任何仓库"}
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
  const brandWidth = 33;
  const tabsOffset = 14 + brandWidth + tabGap;
  const changesCount = () => {
    if (s.workspaceError() || !s.repo()) return "0";
    return String(s.capabilities.demoControls ? s.files().length : s.overviewFiles().length);
  };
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
        <View style={{ ...row, width: brandWidth, gap: 10 }}>
          <BrandLogo id="brandLogo" size={18} />
          <View style={{ width: 1, height: 14, backgroundColor: c().line }} />
        </View>
        {[t("changes"), t("history")].map((label, i) => {
          const active = () => s.history() === (i === 1);
          const disabled = () => i === 1 && !s.capabilities.history;
          return (
            <Btn
              id={i === 0 ? "tabChanges" : "tabHistory"}
              label={label}
              tip={disabled() ? "暂不支持查看历史" : undefined}
              disabled={disabled()}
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
              onPress={() => s.setHistory(i === 1)}
            >
              {i === 0 ? (
                <Motion scene="label" value={changesCount()}>
                  <Text
                    style={{
                      ...monoFont(11, active() ? c().accent : c().ink3),
                      fontWeight: active() ? 600 : 500,
                      numberOfLines: 1,
                    }}
                  >
                    {changesCount()}
                  </Text>
                </Motion>
              ) : null}
            </Btn>
          );
        })}
        <View
          style={{
            position: "absolute",
            bottom: 0,
            left: tabsOffset,
            height: 2,
            borderRadius: 2,
            width: tabWidths[s.history() ? 1 : 0],
            transform: s.history() ? `translateX(${tabWidths[0] + tabGap}px)` : "translateX(0px)",
            backgroundColor: c().accent,
            ...springMotion("indicator"),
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
          gap: 8,
        }}
      >
        <Branches s={s} />
        <Btn
          id="refresh"
          icon="refresh"
          tip="刷新当前工作树"
          busy={s.refreshing()}
          disabled={!s.repo() || !!s.busy() || s.loading() || s.refreshing()}
          style={{
            width: dim.control,
            paddingHorizontal: 0,
          }}
          onPress={() => void s.refresh()}
        />
        <View
          style={{
            ...row,
            ...border(dim.radius),
            height: dim.control,
            overflow: "hidden",
            backgroundColor: "transparent",
            borderColor: c().lineSoft,
          }}
        >
          {(["pull", "push"] as const).map((kind) => {
            const counts = () => s.overview()?.head.upstream?.aheadBehind ?? null;
            const count = () =>
              s.capabilities.demoControls
                ? ((kind === "pull" ? s.data()?.behind : s.data()?.ahead) ?? 0)
                : (counts() ? (kind === "pull" ? counts()!.behind : counts()!.ahead) : 0);
            const showCount = () =>
              s.capabilities.demoControls ? count() > 0 : counts() !== null && count() > 0;
            const highlight = () => kind === "pull" && showCount();
            const iconColor = () => (highlight() ? c().ink : c().ink2);
            const disabled = () =>
              !s.repo() ||
              !!s.busy() ||
              s.loading() ||
              s.refreshing() ||
              !s.capabilities.remoteSync ||
              (!s.capabilities.demoControls && !s.overview());
            return (
              <Btn
                id={kind}
                tip={
                  !s.capabilities.remoteSync
                    ? "暂不支持拉取与推送"
                    : kind === "pull"
                      ? "仅快进拉取远端更新"
                      : "推送当前分支到远端"
                }
                style={{
                  height: dim.control - 2,
                  paddingHorizontal: 10,
                  borderRadius: 0,
                  borderWidth: 0,
                  boxShadow: undefined,
                  borderLeftWidth: kind === "push" ? 1 : 0,
                  borderColor: c().lineSoft,
                }}
                disabled={disabled()}
                onPress={() => void s.syncRemote(kind)}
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
                          ...feedback("status", "opacity, transform"),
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
                        visibility: showCount() ? "visible" : "hidden",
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
