import { Collapse, Motion, feedback } from "../ui/motion";
import { computed, effect, linkedSignal, platform, reduceMotion, signal, Scroll, View, Text, windowSize, type ScrollRef } from "nsh";
import { TitleBar } from "nsh/base";
import { titleBar } from "nsh/desktop";
import type { HeadInfo, LocalBranch, UpstreamTracking } from "../contracts/git";
import { ActiveBar, Badge, BrandLogo, Btn, EmptyState, Flyout, Icon, Search, SlidingUnderline, indicatorSelection } from "../ui/controls";
import {
  palette as c,
  row,
  fill,
  font,
  monoFont,
  border,
  controlSize,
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

function branchUpstreamBadge(upstream: UpstreamTracking | null, isCurrent: boolean): string {
  if (!upstream) return "无上游";
  if (!upstream.aheadBehind) return isCurrent ? `${upstream.name} · ?` : upstream.name;
  return `${upstream.name} ↑${upstream.aheadBehind.ahead} ↓${upstream.aheadBehind.behind}`;
}

function upstreamHasDelta(upstream: UpstreamTracking | null): boolean {
  return !!upstream?.aheadBehind && (upstream.aheadBehind.ahead > 0 || upstream.aheadBehind.behind > 0);
}

const WINDOWS_CAPTION_FALLBACK = 130;

// TitleBar 已按系统窗口控制按钮自动留白；系统尚未报告标题栏区域时，Windows 上仍预留标准按钮宽度。
function titleBarInsets() {
  const area = titleBar();
  const left = Math.max(0, area.left);
  const right = Math.max(0, area.right);
  const rightControls = right > 0 || platform.os !== "windows" ? 0 : WINDOWS_CAPTION_FALLBACK;
  return { left, right, rightControls };
}

function Branches(props: { s: State }) {
  const s = props.s;
  const q = signal("");
  const name = signal("");
  const adding = signal(false);
  const createError = linkedSignal(() => {
    void name();
    void (s.popup() === "branches");
    return "";
  });
  const hover = signal("");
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
  const branchBlocked = () => !!s.activeOperation()?.blocksBranchOps;
  return (
    <Flyout
      open={s.popup}
      id="branches"
      width={392}
      trigger={
        <Btn
          id="branch"
          tip={branchBlocked() ? s.activeOperation()!.label : branchLabel()}
          framed
          disabled={!s.repo() || branchBlocked()}
          style={{
            backgroundColor: "transparent",
            borderColor: c().lineSoft,
            paddingHorizontal: 10,
            justifyContent: "flex-start",
            width: Math.max(92, Math.min(148, windowSize().width - s.left() - 500)),
          }}
        >
          <Icon name={s.isBranchBusy() ? "refresh" : "branch"} color={c().ink} busy={s.isBranchBusy()} />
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
          disabled={!s.capabilities.branchWrite || branchBlocked()}
          framed
          size={12.5}
          color={c().ink}
          density="lg"
          style={{
            borderColor: c().line,
            backgroundColor: c().surface,
          }}
          onPress={() => adding.set(!adding())}
        />
      </View>
      <Collapse open={adding() && s.capabilities.branchWrite}>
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
              density="lg"
              onPress={create}
            />
          </View>
          {createError() ? (
            <Text style={{ ...font(11.5, c().delInk), lineHeight: 16, paddingHorizontal: 2 }}>
              {createError()}
            </Text>
          ) : null}
        </View>
      </Collapse>
      {head()?.kind === "unborn" ? (
        <View
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: dim.radiusMd,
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
            borderRadius: dim.radiusMd,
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
      <Scroll
        style={{ maxHeight: Math.min(320, Math.max(120, windowSize().height - dim.overlayMargin * 2 - 220)) }}
        smoothWheel
      >
        {localBranches().map((b) => {
          const isCurrent = () => b.isCurrent;
          const isHover = () => hover() === b.name;
          return (
            <View
              style={{
                ...row,
                height: 48,
                marginBottom: 2,
                marginRight: 4,
                borderRadius: dim.radiusMd,
                borderCurve: "continuous",
                backgroundColor: isCurrent() ? c().selectedSoft : "transparent",
                paddingHorizontal: 10,
                paddingVertical: 5,
                gap: 8,
                ...feedback("row", "background-color"),
              }}
              onMouseEnter={() => hover.set(b.name)}
              onMouseLeave={() => hover.set("")}
              hoverStyle={{ backgroundColor: isCurrent() ? c().selectedSoft : c().hover }}
            >
              <View
                testID={"branch-" + b.name}
                focusable={!branchBlocked()}
                role="button"
                tooltip={
                  branchBlocked()
                    ? s.activeOperation()!.label
                    : s.capabilities.branchWrite || isCurrent()
                      ? b.name
                      : "暂不支持切换分支"
                }
                onFocus={() => hover.set(b.name)}
                onPress={() => {
                  if (branchBlocked()) return;
                  if (isCurrent()) s.popup.set("");
                  else if (s.capabilities.branchWrite) void s.switchBranch(b.name);
                }}
                style={{
                  ...row,
                  ...fill,
                  gap: 8,
                  height: "100%",
                  opacity: branchBlocked() && !isCurrent() ? 0.5 : 1,
                  cursor: branchBlocked()
                    ? "not-allowed"
                    : s.capabilities.branchWrite || isCurrent()
                      ? "pointer"
                      : "default",
                }}
              >
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: isCurrent() ? c().accent : c().lineStrong,
                    flexShrink: 0,
                  }}
                />
                <View style={{ ...fill, gap: 3, justifyContent: "center" }}>
                  <View style={{ ...row, gap: 6, minWidth: 0 }}>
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
                    {isCurrent() ? <Badge label="当前分支" tone="accent" /> : null}
                  </View>
                  {!s.capabilities.demoControls ? (
                    <View style={{ ...row, gap: 4, minWidth: 0 }}>
                      <Badge
                        label={branchUpstreamBadge(b.upstream, isCurrent())}
                        tone={upstreamHasDelta(b.upstream) ? "accent" : "neutral"}
                        mono
                        size={10.5}
                        style={{ flexShrink: 1 }}
                      />
                    </View>
                  ) : null}
                </View>
              </View>
              {!isCurrent() && s.capabilities.branchWrite && isHover() ? (
                <View style={{ ...row, gap: 4, flexShrink: 0 }}>
                  <Btn
                    id={"updateBranch-" + b.name}
                    label="更新并合入"
                    size={11.5}
                    main
                    disabled={!!s.busy()}
                    density="dense"
                    onPress={() => void s.updateAndMergeBranch(b.name)}
                  />
                  <Btn
                    id={"mergeBranch-" + b.name}
                    label="合并"
                    size={11.5}
                    framed
                    disabled={!!s.busy()}
                    density="dense"
                    style={{ backgroundColor: c().surface }}
                    onPress={() => void s.mergeBranch(b.name)}
                  />
                  <Btn
                    icon="trash"
                    tip={"删除分支 " + b.name}
                    disabled={!!s.busy()}
                    color={c().delInk}
                    density="dense"
                    style={{ width: controlSize.dense.height, paddingHorizontal: 0 }}
                    onPress={() => s.requestDeleteBranch(b.name)}
                  />
                </View>
              ) : null}
            </View>
          );
        })}
        {!localBranches().length && head()?.kind !== "unborn" ? (
          <EmptyState
            label={q().trim() && (s.overview()?.branches.length ?? 0) > 0 ? "没有匹配的分支" : "暂无本地分支"}
            actionLabel={q().trim() && (s.overview()?.branches.length ?? 0) > 0 ? "重置筛选" : undefined}
            onAction={q().trim() && (s.overview()?.branches.length ?? 0) > 0 ? () => q.set("") : undefined}
            style={{ paddingVertical: 20 }}
          />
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
  const selection = indicatorSelection(s.repo, s.switchRepo);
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
                    disabled={!active() && !!s.activeOperation()?.blocksRepoSwitch}
                    tip={
                      !active() && s.activeOperation()?.blocksRepoSwitch
                        ? s.activeOperation()!.label
                        : undefined
                    }
                    style={{
                      height: dim.control,
                      paddingHorizontal: 9,
                      borderRadius: dim.radiusXs,
                      borderWidth: 0,
                      backgroundColor: "transparent",
                      boxShadow: undefined,
                    }}
                    onPress={() => selection.select(item.id)}
                  />
                </View>
              );
            })}
            <SlidingUnderline rect={activeRect()} inset={9} bottom={5} animate={selection.animate()} />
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
            density="sm"
            style={{ paddingHorizontal: 8 }}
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
            density="lg"
            style={{
              borderColor: c().line,
              backgroundColor: c().surface,
            }}
            onPress={() => void s.pickAndOpenFolder()}
          />
        </View>
        <Scroll
          style={{ maxHeight: Math.min(380, Math.max(140, windowSize().height - dim.overlayMargin * 2 - 140)) }}
          smoothWheel
        >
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
                        borderRadius: dim.radiusMd,
                        borderCurve: "continuous",
                        marginBottom: 2,
                        gap: 4,
                        backgroundColor: active() ? c().selectedSoft : "transparent",
                        ...feedback("row", "background-color"),
                      }}
                      hoverStyle={{ backgroundColor: active() ? c().selectedSoft : c().hover }}
                    >
                      {active() ? <ActiveBar inset={11} /> : null}
                      <View
                        testID={"repoItem-" + r.id}
                        role="button"
                        focusable={!(!active() && !!s.activeOperation()?.blocksRepoSwitch)}
                        onPress={() => {
                          if (!active() && s.activeOperation()?.blocksRepoSwitch) return;
                          q.set("");
                          selection.select(r.id);
                        }}
                        style={{
                          ...fill,
                          gap: 2,
                          cursor: !active() && s.activeOperation()?.blocksRepoSwitch ? "not-allowed" : "pointer",
                          opacity: !active() && s.activeOperation()?.blocksRepoSwitch ? 0.5 : 1,
                          justifyContent: "center",
                        }}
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
                        disabled={!!s.activeOperation()}
                        style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
                        onPress={() => void s.togglePin(r.id)}
                      >
                        <Icon name="star" size={13} solid={pin} color={pin ? c().accent : c().ink3} />
                      </Btn>
                      <Btn
                        id={"relocate-" + r.id}
                        tip={"重新定位 " + s.displayName(r)}
                        disabled={!!s.activeOperation()}
                        style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
                        onPress={() => void s.pickAndRelocate(r.id)}
                      >
                        <Icon name="folder" size={13} color={c().ink3} />
                      </Btn>
                      <Btn
                        id={"remove-" + r.id}
                        tip={"从列表移除 " + s.displayName(r)}
                        disabled={!!s.activeOperation()}
                        style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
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
            <EmptyState
              label={s.repos().length ? "未匹配到仓库" : "尚未打开任何仓库"}
              actionLabel={s.repos().length && q().trim() ? "重置筛选" : undefined}
              onAction={s.repos().length && q().trim() ? () => q.set("") : undefined}
              style={{ paddingVertical: 20 }}
            />
          ) : null}
        </Scroll>
      </Flyout>
    </View>
  );
}

export function TopBar(props: { s: State }) {
  const s = props.s;
  const tabGap = 4;
  const brandWidth = 33;
  const tabRects = signal<Record<string, { x: number; width: number }>>({});
  const tabSelection = indicatorSelection(s.tab, s.setTab);
  const changesCount = () => {
    if (s.workspaceError() || !s.repo()) return "0";
    return String(s.capabilities.demoControls ? s.files().length : s.overviewFiles().length);
  };
  const tabs: { key: "changes" | "history" | "worktrees"; id: string; label: string }[] = [
    { key: "changes", id: "tabChanges", label: t("changes") },
    { key: "history", id: "tabHistory", label: t("history") },
    { key: "worktrees", id: "tabWorktrees", label: "工作树" },
  ];
  const activeTabRect = computed(() => tabRects()[s.tab()]);
  const remoteDisabled = () =>
    !s.repo() ||
    !!s.busy() ||
    s.loading() ||
    s.refreshing() ||
    !s.capabilities.remoteSync ||
    (!s.capabilities.demoControls && !s.overview());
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
          // TitleBar 已为左侧控制按钮留白；扣除后标题栏分隔线与下方侧栏保持对齐。
          width: Math.max(0, (s.measured() ?? s.left()) - titleBarInsets().left),
          height: "100%",
          paddingLeft: dim.barInset,
          gap: 6,
          borderRightWidth: 1,
          borderColor: c().line,
        }}
      >
        <View style={{ ...row, width: brandWidth, gap: 10, flexShrink: 0 }}>
          <BrandLogo id="brandLogo" size={18} />
          <View style={{ width: 1, height: 14, backgroundColor: c().line }} />
        </View>
        <View style={{ ...row, height: "100%", gap: tabGap, flexShrink: 1, minWidth: 0 }}>
          {tabs.map((item) => {
            const active = () => s.tab() === item.key;
            const disabled = () =>
              (item.key === "history" && !s.capabilities.history) ||
              (item.key === "worktrees" && !s.capabilities.worktreeManage);
            const tip = () =>
              item.key === "history" && !s.capabilities.history
                ? "暂不支持查看历史"
                : item.key === "worktrees" && !s.capabilities.worktreeManage
                  ? "暂不支持工作树管理"
                  : undefined;
            return (
              <View
                style={{ flexShrink: 0, height: "100%", justifyContent: "center" }}
                onLayout={(e) => {
                  const { x } = e.bounds.origin;
                  const { width } = e.bounds.size;
                  const prev = tabRects()[item.key];
                  if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.width - width) > 0.5) {
                    tabRects.set({ ...tabRects(), [item.key]: { x, width } });
                  }
                }}
              >
                <Btn
                  id={item.id}
                  label={item.label}
                  tip={tip()}
                  disabled={disabled()}
                  size={13}
                  weight={active() ? 600 : 400}
                  color={active() ? c().ink : c().ink3}
                  density="item"
                  style={{
                    paddingHorizontal: 6,
                    gap: 4,
                    backgroundColor: "transparent",
                  }}
                  onPress={() => tabSelection.select(item.key)}
                >
                  {item.key === "changes" ? (
                    <Motion
                      scene="label"
                      value={changesCount()}
                      style={{ height: 17, justifyContent: "center", marginTop: 1.5 }}
                    >
                      <Text
                        style={{
                          ...font(11.5, active() ? c().accent : c().ink3),
                          ...tabular,
                          lineHeight: 17,
                          fontWeight: active() ? 600 : 500,
                          numberOfLines: 1,
                        }}
                      >
                        {changesCount()}
                      </Text>
                    </Motion>
                  ) : null}
                </Btn>
              </View>
            );
          })}
          <SlidingUnderline rect={activeTabRect()} animate={tabSelection.animate()} />
        </View>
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
          paddingLeft: dim.barInset,
          paddingRight: dim.barInset + titleBarInsets().rightControls,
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
          {(["fetch", "pull", "push"] as const).map((kind) => {
            const demo = () => s.capabilities.demoControls;
            const counts = () => s.overview()?.head.upstream?.aheadBehind ?? null;
            const behind = () => (demo() ? (s.data()?.behind ?? 0) : (counts()?.behind ?? 0));
            const ahead = () => (demo() ? (s.data()?.ahead ?? 0) : (counts()?.ahead ?? 0));
            const behindVisible = () => (demo() ? behind() > 0 : counts() !== null && behind() > 0);
            const aheadVisible = () => (demo() ? ahead() > 0 : counts() !== null && ahead() > 0);
            const unpublished = () =>
              !demo() && kind === "push" && s.overview()?.head.kind === "branch" && !s.overview()?.head.upstream;
            const count = () => (kind === "push" ? ahead() : behind());
            const showCount = () => {
              if (kind === "fetch") return false;
              return kind === "pull" ? behindVisible() : aheadVisible();
            };
            const highlight = () => {
              if (kind === "fetch") return false;
              if (kind === "pull") return behindVisible();
              return aheadVisible() || unpublished();
            };
            const label = () =>
              kind === "fetch" ? "获取" : kind === "pull" ? "拉取" : unpublished() ? "发布" : "推送";
            const tip = () => {
              if (!s.capabilities.remoteSync) return "暂不支持远程同步";
              if (kind === "fetch") {
                return demo() ? "演示模式不支持获取远端状态" : "从远端获取分支与提交状态（不改动本地）";
              }
              if (kind === "pull") return "仅快进拉取并同步远端更新";
              return unpublished() ? "发布当前分支到远端" : "推送当前分支到远端";
            };
            const highlightColor = () => (highlight() ? c().ink : c().ink2);
            return (
              <Btn
                id={kind}
                tip={tip()}
                style={{
                  height: dim.control - 2,
                  paddingHorizontal: 9,
                  borderRadius: 0,
                  borderWidth: 0,
                  boxShadow: undefined,
                  borderLeftWidth: kind === "fetch" ? 0 : 1,
                  borderColor: c().lineSoft,
                }}
                disabled={remoteDisabled() || (kind === "fetch" && demo())}
                onPress={() =>
                  kind === "fetch" ? void s.fetchRemote() : void s.syncRemote(kind)
                }
              >
                <View style={{ ...row, gap: 5 }}>
                  <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
                    <Icon name={kind} color={highlightColor()} busy={s.busy() === kind} />
                    {kind !== "fetch" ? (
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
                    {label()}
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: highlight() ? c().dotAccent : c().ink2,
                        visibility: showCount() ? "visible" : "hidden",
                        ...tabular,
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
