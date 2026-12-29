import { interactionTransition, motionDuration } from "../ui/motion";
import { cleanup, computed, effect, keymap, reduceMotion, signal, Scroll, View, Text, untracked, windowSize, type ScrollRef, type ViewRef } from "nsh";
import { Btn, EmptyState, Flyout, FocusableRow, Icon, Search, SectionHeading, SlidingUnderline, indicatorSelection } from "../ui/controls";
import { palette as c, row, fill, font, monoFont, controlSize, dim, scaledDim, textScale, typeScale } from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
export function RepositoriesBar(props: { s: State; stripWidth?: () => number }) {
  const s = props.s;
  const collapseTabs = computed(() => {
    const w = props.stripWidth?.() ?? 0;
    return w > 0 && w < 420 * textScale();
  });
  const q = signal(""); const rects = signal<Record<string, { x: number; width: number }>>({});
  const viewportWidth = signal(0);
  let currentScrollX = 0;
  const scrollEdgeTick = signal(0);
  const edgeFadeWidth = 24;
  const selection = indicatorSelection(s.repo, (id) => {
    // 首份差异就绪即原子切换，慢请求最多等到下划线选中周期结束，避免中途拆建与白屏。
    const reveal = id !== s.repo() && s.overview() && !reduceMotion()
      ? new Promise<void>((resolve) => setTimeout(resolve, motionDuration.selection))
      : undefined;
    s.switchRepo(id, reveal);
  });
  let scroller: ScrollRef | undefined;
  const tabRefs = new Map<string, ViewRef>();
  const visible = computed((prev?: ReturnType<typeof s.pinnedRepos>) => {
    const pinned = s.pinnedRepos();
    const active = s.currentRepo();
    const next = !active || pinned.some((item) => item.id === active.id) ? pinned : [...pinned, active];
    if (
      prev &&
      prev.length === next.length &&
      prev.every((entry, i) => entry.id === next[i]?.id && entry.path === next[i]?.path)
    ) {
      return prev;
    }
    return next;
  });
  // 原生滚动容器会先消费方向键，沿用分段控件的焦点范围绑定。
  function moveTab(step: -1 | 1) {
    if (s.activeOperation()?.blocksRepoSwitch) return;
    const list = visible();
    const pos = list.findIndex((entry) => entry.id === s.repo());
    if (pos < 0 || list.length <= 1) return;
    const id = list[(pos + step + list.length) % list.length]!.id;
    selection.select(id);
    tabRefs.get(id)?.focus();
  }
  let unbind: (() => void) | undefined;
  function releaseKeys() {
    unbind?.();
    unbind = undefined;
  }
  cleanup(releaseKeys);
  function bindKeys() {
    releaseKeys();
    unbind = keymap.bind({
      ArrowRight: () => moveTab(1),
      ArrowLeft: () => moveTab(-1),
    }, { forFocus: true });
  }
  const totalWidth = computed(() =>
    visible().reduce((max, item) => {
      const r = rects()[item.id];
      return r ? Math.max(max, r.x + r.width) : max;
    }, 0),
  );
  const canScrollLeft = computed(() => {
    void scrollEdgeTick();
    return currentScrollX > 2;
  });
  const canScrollRight = computed(() => {
    void scrollEdgeTick();
    const total = totalWidth();
    const viewW = viewportWidth();
    return total > 0 && viewW > 0 && currentScrollX + viewW + 2 < total;
  });
  const activeRect = computed(() => rects()[s.repo()]);
  effect(() => {
    const rect = activeRect();
    const viewW = viewportWidth();
    if (!rect || !viewW || !scroller || totalWidth() <= viewW) return;
    // 已完整显示的标签保持原位，避免滚动抵消下划线的滑动。手动滚动不触发重新定位。
    const left = currentScrollX;
    const right = left + viewW - (untracked(canScrollRight) ? edgeFadeWidth : 0);
    const end = rect.x + rect.width;
    if (rect.x >= left && end <= right) return;
    // 边缘标签只滚动被遮住的部分，完全在视口外或过宽的项目才居中。
    const partial = end > left && rect.x < left + viewW && rect.width <= viewW - edgeFadeWidth;
    const targetX = partial
      ? (rect.x < left ? rect.x : end + edgeFadeWidth - viewW)
      : Math.max(0, Math.round(rect.x + rect.width / 2 - viewW / 2));
    scroller.scrollTo({ x: targetX, animated: !reduceMotion() });
  });
  const matches = computed(() => {
    const target = q().trim().toLowerCase();
    if (!target) return s.repos();
    return s.repos().filter((r) => {
      const haystack = `${s.displayName(r)} ${r.path}`.toLowerCase();
      let i = 0;
      for (const ch of haystack) if (ch === target[i]) i++;
      return i === target.length;
    });
  });
  return (
    <View style={{ ...row, ...fill, gap: 4, justifyContent: collapseTabs() ? "flex-end" : "flex-start" }}>
      <If when={!collapseTabs()}>
        <>
          <Icon name="folder" size={13} color={c().ink3} />
          <View
            style={{
              width: totalWidth() ? totalWidth() + 4 : undefined,
              maxWidth: 480,
              height: scaledDim.bar(),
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
              onScroll={(e) => {
                currentScrollX = e.offset.x;
                const total = untracked(totalWidth);
                const viewW = untracked(viewportWidth);
                const nextLeft = currentScrollX > 2;
                const nextRight = total > 0 && viewW > 0 && currentScrollX + viewW + 2 < total;
                if (nextLeft !== untracked(canScrollLeft) || nextRight !== untracked(canScrollRight)) {
                  scrollEdgeTick.update((n) => n + 1);
                }
              }}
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
                height: scaledDim.bar(),
              }}
            >
              <View
                role="tablist"
                accessibilityLabel="已置顶仓库"
                onFocusIn={bindKeys}
                onFocusOut={releaseKeys}
                style={{ ...row, gap: 2, height: scaledDim.bar() }}
              >
                <SlidingUnderline
                  activeKey={s.repo()}
                  rect={activeRect()}
                  inset={0}
                  top={Math.round((scaledDim.bar() - scaledDim.control()) / 2)}
                  height={scaledDim.control()}
                  radius={dim.radiusXs}
                  color={c().repoTabActiveBg}
                  boxShadow={c().repoTabActiveShadow}
                  animate={selection.animate()}
                />
                <Each of={visible()} key={(entry) => entry.id}>
                  {(item) => {
                    const id = item().id;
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
                          id={"repoTab-" + id}
                          controlRef={(node) => {
                            if (node) tabRefs.set(id, node);
                            else tabRefs.delete(id);
                          }}
                          role="tab"
                          selected={active()}
                          label={s.displayName(item())}
                          weight={500}
                          size={typeScale.body}
                          color={active() ? c().repoTabActiveInk : c().ink2}
                          disabled={!active() && !!s.activeOperation()?.blocksRepoSwitch}
                          tip={
                            !active() && s.activeOperation()?.blocksRepoSwitch
                              ? s.activeOperation()!.label
                              : undefined
                          }
                          style={{
                            height: scaledDim.control(),
                            paddingHorizontal: 8,
                            borderRadius: dim.radiusXs,
                            borderWidth: 0,
                            backgroundColor: "transparent",
                            boxShadow: undefined,
                          }}
                          onPress={() => {
                            tabRefs.get(id)?.focus();
                            selection.select(id);
                          }}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
            <If when={canScrollLeft()}>
              <View
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  bottom: 3,
                  width: edgeFadeWidth,
                  backgroundImage: `linear-gradient(to left, transparent, ${c().toolbarBg})`,
                  pointerEvents: "none",
                }}
              />
            </If>
            <If when={canScrollRight()}>
              <View
                style={{
                  position: "absolute",
                  right: 0,
                  top: 0,
                  bottom: 3,
                  width: edgeFadeWidth,
                  backgroundImage: `linear-gradient(to right, transparent, ${c().toolbarBg})`,
                  pointerEvents: "none",
                }}
              />
            </If>
          </View>
        </>
      </If>
      <Flyout label="仓库管理"
        id="repos"
        open={s.popup}
        end
        width={412}
        trigger={
          <Btn
            id="repos"
            icon={collapseTabs() ? "folder" : undefined}
            label={"全部 " + s.repos().length}
            accessibilityHint="切换或管理仓库"
            hasPopup
            expanded={s.popup() === "repos"}
            size={12}
            density="sm"
            style={{ paddingHorizontal: 8, flexShrink: 0 }}
          >
            <Icon name="down" size={11.5} color={c().ink3} />
          </Btn>
        }
      >
        <View style={{ ...row, gap: 8 }}>
          <View style={fill}>
            <Search focus id="repoSearch" value={q} hint={t("repoSearch")} accessibilityLabel="搜索仓库" />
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
              borderColor: c().controlBorder,
              backgroundColor: c().surface,
            }}
            onPress={() => void s.pickAndOpenFolder()}
          />
          {s.cloneAvailable ? <Btn id="cloneRepository" label="克隆…" framed density="sm" disabled={!!s.busy()} onPress={s.requestClone} /> : null}
        </View>
        <If when={!!q().trim() && matches().length > 0}>
        <Text role="status" accessibilityLiveRegion="polite" style={font(12, c().ink2)}>
          {"匹配 " + matches().length + " 项"}
        </Text>
      </If>
      <Scroll
          style={{ maxHeight: Math.min(380, Math.max(140, windowSize().height - dim.overlayMargin * 2 - 140)) }}
          smoothWheel
        >
          {[true, false].map((pin) => {
            const group = () => matches().filter((r) => r.pinned === pin);
            return (
              <View>
                {group().length ? (
                  <SectionHeading
                    level={3}
                    style={{
                      ...font(11, c().ink3),
                      fontWeight: 500,
                      paddingHorizontal: 10,
                      paddingTop: 8,
                      paddingBottom: 4,
                    }}
                  >
                    {pin ? "常用置顶" : "最近仓库"}
                  </SectionHeading>
                ) : null}
                {group().map((r) => {
                  const active = () => s.repo() === r.id;
                  const name = s.displayName(r);
                  return (
                    <View
                      style={{
                        ...row,
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        minHeight: 48,
                        borderRadius: dim.radius,
                        borderCurve: "continuous",
                        marginBottom: 2,
                        gap: 4,
                        backgroundColor: active() ? c().selected : "transparent",
                        ...interactionTransition("selection", "background-color"),
                      }}
                      hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                    >
                      <FocusableRow
                        id={"repoItem-" + r.id}
                        role="button"
                        focusable={!(!active() && !!s.activeOperation()?.blocksRepoSwitch)}
                        selected={active()}
                        disabled={!active() && !!s.activeOperation()?.blocksRepoSwitch}
                        accessibilityLabel={`${name}，${r.path}${active() ? "，当前仓库" : ""}`}
                        tooltip={`${name}\n${r.path}`}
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
                            numberOfLines: 2,
                          }}
                        >
                          {name}
                        </Text>
                        <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 2 }}>{r.path}</Text>
                      </FocusableRow>
                      <Btn
                        id={(pin ? "unpin-" : "pin-") + r.id}
                        accessibilityLabel={(pin ? "取消置顶 " : "置顶 ") + name}
                        tip={pin ? "取消置顶" : "置顶"}
                        pressed={pin}
                        disabled={!!s.activeOperation()}
                        style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
                        onPress={() => void s.togglePin(r.id)}
                      >
                        <Icon name="star" size={13} solid={pin} color={pin ? c().accent : c().ink3} />
                      </Btn>
                      <Btn
                        id={"relocate-" + r.id}
                        tip={"重新定位 " + name}
                        disabled={!!s.activeOperation()}
                        style={{ width: controlSize.sm.height, height: controlSize.sm.height, paddingHorizontal: 0 }}
                        onPress={() => void s.pickAndRelocate(r.id)}
                      >
                        <Icon name="folder" size={13} color={c().ink3} />
                      </Btn>
                      <Btn
                        id={"remove-" + r.id}
                        tip={"从列表移除 " + name}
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
