import { interactionTransition, motionDuration } from "../ui/motion";
import { computed, reduceMotion, signal, Scroll, View, Text, windowSize } from "nsh";
import { Btn, CountPill, EmptyState, Flyout, FocusableRow, Icon, Search, SectionHeading, indicatorSelection } from "../ui/controls";
import { palette as c, row, fill, controlSize, dim, scaledDim, space, textToken } from "../design/theme";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

export function RepositoriesBar(props: { s: State; stripWidth?: () => number }) {
  const s = props.s;
  const q = signal("");
  const selection = indicatorSelection(s.repo, (id) => {
    const reveal = id !== s.repo() && s.overview() && !reduceMotion()
      ? new Promise<void>((resolve) => setTimeout(resolve, motionDuration.selection))
      : undefined;
    s.switchRepo(id, reveal);
  });
  const currentRepo = () => s.currentRepo();
  const currentLabel = () => (currentRepo() ? s.displayName(currentRepo()!) : "打开仓库");
  const currentTip = () =>
    currentRepo()
      ? `${currentLabel()}\n${currentRepo()!.path}`
      : "切换或管理仓库";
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
    <View style={{ ...row, flexShrink: 1, minWidth: 0 }}>
      <Flyout
        label="仓库管理"
        id="repos"
        open={s.popup}
        width={408}
        trigger={
          <Btn
            id="repos"
            accessibilityLabel={currentRepo() ? `${currentLabel()}，共 ${s.repos().length} 个仓库` : "打开仓库"}
            accessibilityHint="切换或管理仓库"
            tip={currentTip()}
            hasPopup
            expanded={s.popup() === "repos"}
            density="md"
            style={{
              height: scaledDim.control(),
              paddingHorizontal: 9,
              gap: 6,
              flexShrink: 1,
              minWidth: 0,
              maxWidth: 260,
              borderWidth: 1,
              borderColor: s.popup() === "repos" ? c().lineStrong : c().clusterBorder,
              backgroundColor: c().clusterBg,
              boxShadow: c().surfaceShadow,
            }}
            hoverStyle={{
              backgroundColor: c().secondaryBtnHover,
              borderColor: c().lineStrong,
            }}
          >
            <Text
              testID="currentRepoName"
              style={{
                ...textToken("repoAnchor", c().ink),
                numberOfLines: 1,
                textOverflow: "ellipsis-middle",
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              {currentLabel()}
            </Text>
            <If when={s.repos().length > 1}>
              <CountPill value={String(s.repos().length)} />
            </If>
            <Icon name="down" size={11} color={c().ink3} />
          </Btn>
        }
      >
        <View style={{ ...row, gap: 8 }}>
          <View style={fill}>
            <Search focus id="repoSearch" value={q} hint={t("repoSearch")} accessibilityLabel="搜索仓库" density="md" />
          </View>
          <Btn
            id="openRepo"
            icon="plus"
            label="打开"
            framed
            color={c().ink}
            disabled={!!s.busy()}
            density="md"
            onPress={() => void s.pickAndOpenFolder()}
          />
          {s.cloneAvailable ? <Btn id="cloneRepository" label="克隆…" framed density="md" disabled={!!s.busy()} onPress={s.requestClone} /> : null}
        </View>
        <If when={!!q().trim() && matches().length > 0}>
          <Text role="status" accessibilityLiveRegion="polite" style={textToken("caption", c().ink2)}>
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
                      ...textToken("captionStrong", c().ink3),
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
                        minHeight: 46,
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
                        onPress={() => {
                          if (!active() && s.activeOperation()?.blocksRepoSwitch) return;
                          q.set("");
                          s.popup.set("");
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
                            ...textToken(active() ? "fileListSelected" : "fileList", active() ? c().ink : c().ink2),
                            numberOfLines: 1,
                            textOverflow: "ellipsis-middle",
                          }}
                        >
                          {name}
                        </Text>
                        <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1, textOverflow: "ellipsis-middle" }}>{r.path}</Text>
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
