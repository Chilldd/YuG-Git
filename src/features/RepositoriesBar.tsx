import { interactionTransition, motionDuration, motionEasing } from "../ui/motion";
import { computed, reduceMotion, signal, Scroll, View, Text, windowSize } from "nsh";
import { Btn, EmptyState, Flyout, FocusableRow, Icon, Search, SectionHeading, indicatorSelection } from "../ui/controls";
import { palette as c, row, fill, controlSize, dim, textToken } from "../design/theme";
import { shortcutLabel } from "../design/shortcuts";
import { t } from "nsh/i18n";
import type { State } from "../app/state";

export function RepositoriesBar(props: { s: State; compact?: () => boolean; stripWidth?: () => number }) {
  const s = props.s;
  const compact = () => !!props.compact?.();
  const q = signal("");
  const selection = indicatorSelection(s.repo, (id) => {
    const reveal =
      id !== s.repo() && s.overview() && !reduceMotion()
        ? new Promise<void>((resolve) => setTimeout(resolve, motionDuration.selection))
        : undefined;
    s.switchRepo(id, reveal);
  });
  const currentRepo = () => s.currentRepo();
  const currentLabel = () => (currentRepo() ? s.displayName(currentRepo()!) : "打开仓库");
  const currentPath = () => currentRepo()?.path ?? "选择或克隆本地仓库";
  const currentInitial = () => {
    const label = currentLabel().trim();
    return label ? Array.from(label)[0]!.toUpperCase() : "G";
  };
  const currentTip = () =>
    currentRepo()
      ? `${currentLabel()}（${shortcutLabel("openRepoSwitcher")}）\n${currentRepo()!.path}`
      : `切换或管理仓库（${shortcutLabel("openRepoSwitcher")}）`;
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
    <View style={{ ...row, flexShrink: 1, minWidth: 0, width: "100%" }}>
      <Flyout
        label="仓库管理"
        id="repos"
        open={s.popup}
        width={388}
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
              width: "100%",
              height: 40,
              minHeight: 40,
              paddingLeft: 5.5,
              paddingRight: 4,
              justifyContent: "flex-start",
              gap: 8,
              overflow: "hidden",
              borderRadius: dim.radiusMd,
              borderWidth: 0,
              backgroundColor: s.popup() === "repos" ? c().sideSelected : "transparent",
            }}
            hoverStyle={{
              backgroundColor: s.popup() === "repos" ? c().sideSelected : c().sideHover,
            }}
          >
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 7,
                borderCurve: "continuous",
                backgroundColor: c().tileOverview,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  ...textToken("captionStrong", c().tileIconInk),
                  numberOfLines: 1,
                }}
              >
                {currentInitial()}
              </Text>
            </View>
            <View
              accessibilityElementsHidden={compact()}
              style={{
                ...row,
                ...fill,
                minWidth: 114,
                gap: 4,
                overflow: "hidden",
                opacity: compact() ? 0 : 1,
                pointerEvents: compact() ? "none" : "auto",
                transitionProperty: "opacity",
                transitionDuration: reduceMotion()
                  ? 0
                  : compact()
                    ? motionDuration.sidebarFadeOut
                    : motionDuration.sidebarFadeIn,
                transitionDelay: reduceMotion() ? 0 : compact() ? 0 : motionDuration.sidebarFadeInDelay,
                transitionTimingFunction: compact() ? motionEasing.sidebar : motionEasing.enter,
              }}
            >
              <View style={{ ...fill, minWidth: 0, gap: 1 }}>
                <Text
                  testID="currentRepoName"
                  style={{
                    ...textToken("repoAnchor", c().ink),
                    numberOfLines: 1,
                    textOverflow: "ellipsis-middle",
                  }}
                >
                  {currentLabel()}
                </Text>
                <Text
                  style={{
                    ...textToken("microMono", c().sideSectionInk),
                    numberOfLines: 1,
                    textOverflow: "ellipsis-middle",
                  }}
                >
                  {currentPath()}
                </Text>
              </View>
              <Icon name="chevronsUpDown" size={12} color={c().sideSectionInk} />
            </View>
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
            label="打开…"
            framed
            color={c().ink}
            disabled={!!s.busy()}
            density="md"
            onPress={() => void s.pickAndOpenFolder()}
          />
          {s.cloneAvailable ? (
            <Btn id="cloneRepository" label="克隆…" framed density="md" disabled={!!s.busy()} onPress={s.requestClone} />
          ) : null}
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
                      ...textToken("navSection", c().ink3),
                      paddingHorizontal: 10,
                      paddingTop: 8,
                      paddingBottom: 4,
                    }}
                  >
                    {pin ? "常用置顶" : "最近项目"}
                  </SectionHeading>
                ) : null}
                {group().map((r) => {
                  const active = () => s.repo() === r.id;
                  const name = s.displayName(r);
                  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "G";
                  return (
                    <View
                      style={{
                        ...row,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        minHeight: 46,
                        borderRadius: dim.radius,
                        borderCurve: "continuous",
                        marginBottom: 2,
                        gap: 8,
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
                          ...row,
                          ...fill,
                          gap: 9,
                          cursor: !active() && s.activeOperation()?.blocksRepoSwitch ? "not-allowed" : "default",
                          opacity: !active() && s.activeOperation()?.blocksRepoSwitch ? 0.5 : 1,
                        }}
                      >
                        <View
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 6,
                            backgroundColor: active() ? c().ctaBg : c().surface,
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <Text
                            style={{
                              ...textToken("micro", active() ? c().ctaInk : c().ink2),
                            }}
                          >
                            {initial}
                          </Text>
                        </View>
                        <View style={{ ...fill, gap: 2, justifyContent: "center" }}>
                          <Text
                            style={{
                              ...textToken(active() ? "fileListSelected" : "fileList", active() ? c().ink : c().ink2),
                              numberOfLines: 1,
                              textOverflow: "ellipsis-middle",
                            }}
                          >
                            {name}
                          </Text>
                          <Text style={{ ...textToken("microMono", c().ink3), numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
                            {r.path}
                          </Text>
                        </View>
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
                        <Icon name="star" size={13} solid={pin} color={pin ? c().ink : c().ink3} />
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
