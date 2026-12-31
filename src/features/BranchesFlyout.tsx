import {
  Collapse,
  FadeLabel,
  animateNextLayout,
  createHighlightMotion,
  interactionTransition,
  shouldAnimateListLayout,
} from "../ui/motion";
import { cleanup, computed, effect, linkedSignal, signal, Scroll, untracked, View, Text, windowSize, type ViewRef } from "nsh";
import { formatHeadSummary, shortSha, type LocalBranch, type UpstreamTracking } from "../contracts/git";
import { Badge, Btn, EmptyState, Flyout, FocusableRow, FormField, Icon, Search } from "../ui/controls";
import { palette as c, row, fill, controlSize, dim, scalePx, textScale, textToken } from "../design/theme";
import { shortcutLabel } from "../design/shortcuts";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { createRowNavigation, createVirtualViewport, createVirtualWindow, VIRTUALIZE_MIN_ITEMS } from "../ui/virtualWindow";

const branchRowStep = () => scalePx(50);
const BRANCH_LIST_MAX_HEIGHT = () =>
  Math.min(320, Math.max(120, windowSize().height - dim.overlayMargin * 2 - 220));

function branchUpstreamBadge(upstream: UpstreamTracking | null, isCurrent: boolean): string {
  if (!upstream) return "无上游";
  if (!upstream.aheadBehind) return isCurrent ? `${upstream.name} · ?` : upstream.name;
  return `${upstream.name} ↑${upstream.aheadBehind.ahead} ↓${upstream.aheadBehind.behind}`;
}

function upstreamHasDelta(upstream: UpstreamTracking | null): boolean {
  return !!upstream?.aheadBehind && (upstream.aheadBehind.ahead > 0 || upstream.aheadBehind.behind > 0);
}

function BranchRow(props: { navigation: import("../ui/virtualWindow").RowNavigation; s: State; b: () => LocalBranch; branchBlocked: () => boolean }) {
  const s = props.s;
  const b = props.b;
  const hovered = signal(false);
  const focused = signal(false);
  let focusToken = 0;
  const isCurrent = () => b().isCurrent;
  const branchBlocked = () => props.branchBlocked();
  const showActions = () => hovered() || focused();
  const highlightToken = computed(() => {
    const change = s.visualChange();
    if (!change) return "";
    if (change.kind !== "create" && change.kind !== "switch" && change.kind !== "merge" && change.kind !== "update" && change.kind !== "fetch" && change.kind !== "pull" && change.kind !== "push") {
      return "";
    }
    const branchName = b().name;
    const matched = change.targets.some((target) => target.type === "ref" && target.name === branchName);
    return matched ? `${change.id}:${branchName}` : "";
  });
  const rowHighlight = createHighlightMotion({
    token: highlightToken,
    active: () => highlightToken() !== "",
  });
  return (
    <View
      style={{
        ...row,
        position: "relative",
        height: branchRowStep() - 2,
        marginBottom: 2,
        marginRight: 4,
        borderRadius: dim.radiusMd,
        borderCurve: "continuous",
        backgroundColor: isCurrent() ? c().selectedSoft : "transparent",
        paddingHorizontal: 10,
        paddingVertical: 6,
        gap: 8,
        ...interactionTransition("selection", "background-color"),
      }}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => {
        if (hovered()) hovered.set(false);
      }}
      onFocusIn={() => {
        focusToken++;
        focused.set(true);
      }}
      onFocusOut={() => {
        const token = ++focusToken;
        queueMicrotask(() => {
          if (focusToken === token && focused()) {
            focused.set(false);
          }
        });
      }}
      hoverStyle={{ backgroundColor: isCurrent() ? c().selectedSoft : c().hover }}
    >
      <FocusableRow
        navigation={props.navigation}
        id={"branch-" + b().name}
        focusable={!branchBlocked()}
        disabled={branchBlocked() && !isCurrent()}
        selected={isCurrent()}
        role="button"
        accessibilityLabel={`${b().name}${isCurrent() ? "，当前分支" : ""}，${branchUpstreamBadge(b().upstream, isCurrent())}`}
        tooltip={branchBlocked() ? s.activeOperation()!.label : undefined}
        onFocus={() => {
          focusToken++;
          focused.set(true);
        }}
        onPress={() => {
          if (branchBlocked()) return;
          if (isCurrent()) s.popup.set("");
          else if (s.capabilities.branchWrite) void s.switchBranch(b().name);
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
                ...textToken(isCurrent() ? "fileListSelected" : "fileList", isCurrent() || showActions() ? c().ink : c().ink2),
                numberOfLines: 1,
                textOverflow: "ellipsis-middle",
                flexShrink: 1,
              }}
            >
              {b().name}
            </Text>
            {isCurrent() ? <Badge label="当前分支" tone="current" /> : null}
          </View>
          <View style={{ ...row, gap: 4, minWidth: 0 }}>
            <Badge
              label={branchUpstreamBadge(b().upstream, isCurrent())}
              tone={upstreamHasDelta(b().upstream) ? "accent" : "neutral"}
              mono
              style={{ flexShrink: 1 }}
            />
          </View>
        </View>
      </FocusableRow>
      {!isCurrent() && s.capabilities.branchWrite && showActions() ? (
        <View style={{ ...row, gap: 4, flexShrink: 0 }}>
          <Btn
            id={"updateBranch-" + b().name}
            label="更新并合入"
            size={12}
            main
            disabled={!!s.busy()}
            density="dense"
            onPress={() => s.requestUpdateAndMergeBranch(b().name)}
          />
          <Btn
            id={"mergeBranch-" + b().name}
            label="合并"
            size={12}
            framed
            disabled={!!s.busy()}
            density="dense"
            style={{ backgroundColor: c().surface }}
            onPress={() => s.requestMergeBranch(b().name)}
          />
          <Btn
            icon="trash"
            tip={"删除分支 " + b().name}
            disabled={!!s.busy()}
            color={c().delInk}
            density="dense"
            style={{ width: controlSize.dense.height, paddingHorizontal: 0 }}
            onPress={() => s.requestDeleteBranch(b().name)}
          />
        </View>
      ) : null}
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          borderRadius: dim.radiusMd,
          borderCurve: "continuous",
          borderWidth: 1,
          borderColor: c().accentBorder,
          backgroundColor: c().accentSoft,
          opacity: rowHighlight.progress,
          pointerEvents: "none",
        }}
      />
    </View>
  );
}

export function BranchesFlyout(props: { s: State; compact?: () => boolean; sidebarMode?: boolean; stripWidth?: () => number }) {
  const s = props.s;
  const compact = () => !!props.compact?.();
  const sidebarMode = !!props.sidebarMode;
  const q = signal("");
  const name = signal("");
  const adding = signal(false);
  const createError = linkedSignal(() => {
    void name();
    void (s.popup() === "branches");
    return "";
  });
  const head = () => s.overview()?.head;
  const branchLabel = () =>
    formatHeadSummary(head(), !!s.repo(), s.skeleton(), !!s.workspaceError());
  const localBranches = computed<LocalBranch[]>(() => {
    const query = q().trim().toLowerCase();
    const items = s.overview()?.branches ?? [];
    return items.filter((b) => b.name.toLowerCase().includes(query));
  });
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  const branchWindow = createVirtualWindow(
    () => localBranches().length,
    branchRowStep,
    scrollTop,
    () => viewportHeight() || BRANCH_LIST_MAX_HEIGHT(),
  );
  const nav = createRowNavigation(viewport, branchWindow, () => localBranches().length, branchRowStep);
  const visibleBranches = computed(() => {
    const { start, end } = branchWindow();
    return localBranches().slice(start, end);
  });
  const isVirtualized = computed(() => localBranches().length > VIRTUALIZE_MIN_ITEMS);
  let listContainer: ViewRef | undefined;
  const branchListScope = computed(() => `${s.settledRepo()}\0${q().trim().toLowerCase()}`);
  const branchKeys = computed(() => (isVirtualized() ? [] : localBranches().map((b) => b.name)));
  let prevBranchScope = "";
  let prevBranchKeys: readonly string[] = [];
  let lastAnimatedBranchChangeId = 0;
  effect(() => {
    const scope = branchListScope();
    const keys = branchKeys();
    const sameScope = prevBranchScope !== "" && prevBranchScope === scope;
    const before = prevBranchKeys;
    prevBranchScope = scope;
    prevBranchKeys = keys;
    if (!sameScope || untracked(() => s.popup() !== "branches")) return;
    const change = untracked(s.visualChange);
    if (!change || change.id === lastAnimatedBranchChangeId) return;
    if (change.kind !== "create" && change.kind !== "delete" && change.kind !== "switch") return;
    const diff = shouldAnimateListLayout(before, keys, { maxItems: VIRTUALIZE_MIN_ITEMS });
    if (!diff) return;
    lastAnimatedBranchChangeId = change.id;
    if (listContainer) {
      animateNextLayout({ target: listContainer, mode: "spring" });
    }
  });
  effect(() => {
    void q();
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
      untracked(() => {
        if (scrollTop() !== 0) scrollTop.set(0);
      });
    });
  });
  let prevOpened = false;
  let prevRepoId = "";
  let prevBranchKey = "";
  effect(() => {
    const opened = s.popup() === "branches";
    const repoId = s.repo();
    const current = s.overview()?.head;
    const branchKey = !current
      ? ""
      : current.kind === "detached"
        ? `detached:${current.commit ?? ""}`
        : `${current.kind}:${current.branch ?? ""}`;
    const closed = prevOpened && !opened;
    const contextChanged =
      (prevRepoId !== "" && repoId !== prevRepoId) ||
      (prevBranchKey !== "" && branchKey !== prevBranchKey);
    prevOpened = opened;
    prevRepoId = repoId;
    prevBranchKey = branchKey;
    if (!closed && !contextChanged) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    queueMicrotask(() => {
      if (!active) return;
      untracked(() => {
        if (q() !== "") q.set("");
        if (scrollTop() !== 0) scrollTop.set(0);
        if (contextChanged) {
          if (adding()) adding.set(false);
          if (name() !== "") name.set("");
        } else if (closed && !name().trim() && adding()) {
          adding.set(false);
        }
      });
    });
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
  const triggerWidth = () => {
    const winW = windowSize().width;
    const minW = Math.round(104 * textScale());
    const maxW = Math.round((winW < 1040 * textScale() ? 152 : 212) * textScale());
    let labelWidth = 0;
    for (const ch of branchLabel()) labelWidth += ch.charCodeAt(0) > 0xff ? 13.5 : 8;
    const preferred = Math.round((18 + 14 + 6 + labelWidth + 6 + 12 + 10) * textScale());
    return Math.max(minW, Math.min(maxW, preferred));
  };
  return (
    <Flyout
      label="分支管理"
      open={s.popup}
      id="branches"
      end={!sidebarMode}
      width={392}
      trigger={
        sidebarMode ? (
          compact() ? (
            <Btn
              id="branch"
              icon={s.isBranchBusy() ? "refresh" : "branch"}
              busy={s.isBranchBusy()}
              accessibilityLabel={`分支管理，当前 ${branchLabel()}`}
              tip={
                branchBlocked()
                  ? s.activeOperation()!.label
                  : `分支管理 · ${branchLabel()}（${shortcutLabel("branches")}）`
              }
              hasPopup
              expanded={s.popup() === "branches"}
              disabled={!s.repo() || branchBlocked()}
              density="sm"
              style={{
                width: 34,
                height: 30,
                minHeight: 30,
                paddingHorizontal: 0,
                borderRadius: dim.radius,
              }}
            />
          ) : (
            <Btn
              id="branch"
              icon={s.isBranchBusy() ? "refresh" : "plus"}
              busy={s.isBranchBusy()}
              accessibilityLabel={`新建或管理分支，当前 ${branchLabel()}`}
              tip={
                branchBlocked()
                  ? s.activeOperation()!.label
                  : `新建或管理分支（${shortcutLabel("branches")}）`
              }
              hasPopup
              expanded={s.popup() === "branches"}
              disabled={!s.repo() || branchBlocked()}
              density="xs"
              style={{
                width: 22,
                height: 22,
                minWidth: 22,
                minHeight: 22,
                paddingHorizontal: 0,
                borderRadius: dim.radiusXs,
              }}
            />
          )
        ) : (
          <Btn
            id="branch"
            framed
            accessibilityLabel={branchLabel()}
            accessibilityHint={branchBlocked() ? s.activeOperation()!.label : "切换或管理分支"}
            tip={
              branchBlocked()
                ? s.activeOperation()!.label
                : `${branchLabel()}（${shortcutLabel("branches")}）`
            }
            hasPopup
            expanded={s.popup() === "branches"}
            busy={s.isBranchBusy()}
            disabled={!s.repo() || branchBlocked()}
            style={{
              backgroundColor: c().clusterBg,
              borderColor: s.popup() === "branches" ? c().lineStrong : c().clusterBorder,
              boxShadow: c().surfaceShadow,
              paddingHorizontal: 9,
              gap: 6,
              justifyContent: "flex-start",
              width: triggerWidth(),
              flexShrink: 1,
            }}
            hoverStyle={{
              backgroundColor: c().secondaryBtnHover,
              borderColor: c().lineStrong,
            }}
          >
            <Icon name={s.isBranchBusy() ? "refresh" : "branch"} size={13} color={c().ink2} busy={s.isBranchBusy()} />
            <FadeLabel value={branchLabel()} style={fill}>
              <Text
                style={{
                  ...fill,
                  ...textToken("button", c().ink),
                  numberOfLines: 1,
                  textOverflow: "ellipsis-middle",
                }}
              >
                {branchLabel()}
              </Text>
            </FadeLabel>
            <Icon name="down" size={11} color={c().ink3} />
          </Btn>
        )
      }
    >
      <View style={{ ...row, gap: 8 }}>
        <View style={fill}>
          <Search focus id="branchSearch" value={q} hint={t("branchSearch")} accessibilityLabel="搜索分支" />
        </View>
        <Btn
          id="新建分支"
          icon="plus"
          label="新建"
          tip={s.capabilities.branchWrite ? undefined : "暂不支持新建分支"}
          disabled={!s.capabilities.branchWrite || branchBlocked()}
          framed
          color={c().ink}
          density="lg"
          style={{
            borderColor: c().controlBorder,
            backgroundColor: c().surface,
          }}
          onPress={() => adding.set(!adding())}
        />
      </View>
      <Collapse open={adding() && s.capabilities.branchWrite}>
        <FormField
          accessibilityLabel="新分支名称"
          error={createError() || undefined}
          errorTestID="createBranchError"
        >
          {(field) => (
            <View style={{ ...row, gap: 8 }}>
              <View style={fill}>
                <Search
                  focus
                  id="newBranch"
                  value={name}
                  hint="输入新分支名称"
                  accessibilityLabel={field.accessibilityLabel}
                  accessibilityDescribedBy={field.accessibilityDescribedBy}
                  invalid={field.invalid}
                  submit={create}
                />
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
          )}
        </FormField>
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
          <Text style={textToken("monoStrong", c().ink)}>{head()?.branch ?? "main"}</Text>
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
          <Text style={textToken("captionStrong", c().warnInk)}>
            分离 HEAD · {shortSha(head()?.commit ?? null)}
          </Text>
          <Badge label={s.capabilities.branchWrite ? "可切回分支" : "只读"} tone="neutral" />
        </View>
      ) : null}
      <If when={!!q().trim() && localBranches().length > 0}>
        <Text role="status" accessibilityLiveRegion="polite" style={textToken("caption", c().ink2)}>
          {"匹配 " + localBranches().length + " 项"}
        </Text>
      </If>
      <Scroll
        ref={nav.attach}
        style={{ maxHeight: BRANCH_LIST_MAX_HEIGHT() }}
        smoothWheel
        onLayout={viewport.onLayout}
        onScroll={viewport.onScroll}
      >
        <View
          ref={(el) => {
            listContainer = el;
          }}
        >
          {branchWindow().topSpacer > 0 ? <View style={{ height: branchWindow().topSpacer }} /> : null}
          <If
            when={isVirtualized()}
            else={
              <Each of={localBranches()} key={(b) => b.name}>
                {(b, slot) => <BranchRow navigation={nav.bind(slot)} s={s} b={b} branchBlocked={branchBlocked} />}
              </Each>
            }
          >
            <Each of={visibleBranches()} key="index">
              {(b, slot) => <BranchRow navigation={nav.bind(slot)} s={s} b={b} branchBlocked={branchBlocked} />}
            </Each>
          </If>
          {branchWindow().bottomSpacer > 0 ? <View style={{ height: branchWindow().bottomSpacer }} /> : null}
          {!localBranches().length && head()?.kind !== "unborn" ? (
            <EmptyState
              label={q().trim() && (s.overview()?.branches.length ?? 0) > 0 ? "没有匹配的分支" : "暂无本地分支"}
              actionLabel={q().trim() && (s.overview()?.branches.length ?? 0) > 0 ? "重置筛选" : undefined}
              onAction={q().trim() && (s.overview()?.branches.length ?? 0) > 0 ? () => q.set("") : undefined}
              style={{ paddingVertical: 20 }}
            />
          ) : null}
        </View>
      </Scroll>
    </Flyout>
  );
}
