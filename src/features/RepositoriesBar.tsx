import { interactionTransition } from "../ui/motion";
import { computed, effect, reduceMotion, signal, Scroll, View, Text, windowSize, type ScrollRef } from "nsh";
import { ActiveBar, Btn, EmptyState, Flyout, FocusableRow, Icon, Search, SectionHeading, SlidingUnderline, indicatorSelection } from "../ui/controls";
import { palette as c, row, fill, font, monoFont, controlSize, dim, scaledDim, textScale } from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
export function RepositoriesBar(props: { s: State; stripWidth?: () => number }) {
  const s = props.s;
  const collapseTabs = () => {
    const w = props.stripWidth?.() ?? 0;
    return w > 0 && w < 420 * textScale();
  };
  const q = signal(""); const rects = signal<Record<string, { x: number; width: number }>>({});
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
  const canScrollLeft = computed(
    () => totalWidth() > 0 && viewportWidth() > 0 && totalWidth() > viewportWidth() + 2 && scrollX() > 2,
  );
  const activeRect = computed(() => rects()[s.repo()]);
  effect(() => {
    const rect = activeRect();
    const viewW = viewportWidth();
    if (!rect || !viewW || !scroller || totalWidth() <= viewW) return;
    const targetX = Math.max(0, Math.round(rect.x + rect.width / 2 - viewW / 2));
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
      {collapseTabs() ? null : (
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
                    borderRadius: dim.radiusPill,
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
                onKeyDown={(e) => {
                  if (s.activeOperation()?.blocksRepoSwitch) return;
                  const list = visible();
                  const pos = list.findIndex((entry) => entry.id === s.repo());
                  if (pos < 0 || list.length <= 1) return;
                  if (e.key === "ArrowRight") {
                    selection.select(list[(pos + 1) % list.length]!.id);
                  } else if (e.key === "ArrowLeft") {
                    selection.select(list[(pos - 1 + list.length) % list.length]!.id);
                  }
                }}
                style={{ ...row, gap: 2, height: scaledDim.bar() }}
              >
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
                        role="tab"
                        selected={active()}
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
                          height: scaledDim.control(),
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
                <SlidingUnderline activeKey={s.repo()} rect={activeRect()} inset={9} bottom={5} animate={selection.animate()} />
              </View>
            </Scroll>
            {canScrollLeft() ? (
              <View
                testID="repoScrollLeftFade"
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  bottom: 3,
                  width: 24,
                  backgroundImage: `linear-gradient(to left, transparent, ${c().chrome})`,
                  pointerEvents: "none",
                }}
              />
            ) : null}
            {canScrollRight() ? (
              <View
                testID="repoScrollRightFade"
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
        </>
      )}
      <Flyout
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
                        borderRadius: dim.radiusMd,
                        borderCurve: "continuous",
                        marginBottom: 2,
                        gap: 4,
                        backgroundColor: active() ? c().selectedSoft : "transparent",
                        ...interactionTransition("selection", "background-color"),
                      }}
                      hoverStyle={{ backgroundColor: active() ? c().selectedSoft : c().hover }}
                    >
                      {active() ? <ActiveBar inset={11} /> : null}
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
