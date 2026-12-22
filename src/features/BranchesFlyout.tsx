import { Collapse, DirectionalLabel, interactionTransition } from "../ui/motion";
import { cleanup, computed, effect, linkedSignal, signal, Scroll, untracked, View, Text, windowSize } from "nsh";
import { formatHeadSummary, shortSha, type LocalBranch, type UpstreamTracking } from "../contracts/git";
import { Badge, Btn, EmptyState, Flyout, FocusableRow, FormField, Icon, Search } from "../ui/controls";
import { palette as c, row, fill, font, monoFont, controlSize, dim, scalePx, textScale } from "../design/theme";
import { shortcutLabel } from "../design/shortcuts";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { createVirtualViewport, createVirtualWindow } from "../ui/virtualWindow";

const BRANCH_ROW_PADDING_X = 10;
const BRANCH_ROW_BASE = { height: 48, marginBottom: 2 };
const branchRow = () => ({
  height: scalePx(BRANCH_ROW_BASE.height),
  marginBottom: BRANCH_ROW_BASE.marginBottom,
});
const branchRowStep = () => {
  const metrics = branchRow();
  return metrics.height + metrics.marginBottom;
};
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

function BranchRow(props: { s: State; b: LocalBranch; branchBlocked: () => boolean }) {
  const s = props.s;
  const b = props.b;
  const hovered = signal(false);
  const focused = signal(false);
  let focusToken = 0;
  const isCurrent = () => b.isCurrent;
  const branchBlocked = () => props.branchBlocked();
  const showActions = () => hovered() || focused();
  return (
    <View
      style={{
        ...row,
        ...branchRow(),
        marginRight: 4,
        borderRadius: dim.radiusMd,
        borderCurve: "continuous",
        backgroundColor: isCurrent() ? c().selectedSoft : "transparent",
        paddingHorizontal: BRANCH_ROW_PADDING_X,
        paddingVertical: 6,
        gap: 8,
        flexShrink: 0,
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
        id={"branch-" + b.name}
        focusable={!branchBlocked()}
        disabled={branchBlocked() && !isCurrent()}
        selected={isCurrent()}
        role="button"
        accessibilityLabel={`${b.name}${isCurrent() ? "，当前分支" : ""}，${branchUpstreamBadge(b.upstream, isCurrent())}`}
        tooltip={
          branchBlocked()
            ? s.activeOperation()!.label
            : s.capabilities.branchWrite || isCurrent()
              ? `${b.name} · ${branchUpstreamBadge(b.upstream, isCurrent())}`
              : "暂不支持切换分支"
        }
        onFocus={() => {
          focusToken++;
          focused.set(true);
        }}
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
                ...monoFont(12.5, isCurrent() || showActions() ? c().ink : c().ink2),
                fontWeight: isCurrent() ? 500 : 400,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {b.name}
            </Text>
            {isCurrent() ? <Badge label="当前分支" tone="accent" /> : null}
          </View>
          <View style={{ ...row, gap: 4, minWidth: 0 }}>
            <Badge
              label={branchUpstreamBadge(b.upstream, isCurrent())}
              tone={upstreamHasDelta(b.upstream) ? "accent" : "neutral"}
              mono
              size={10.5}
              style={{ flexShrink: 1 }}
            />
          </View>
        </View>
      </FocusableRow>
      {!isCurrent() && s.capabilities.branchWrite && showActions() ? (
        <View
          style={{
            ...row,
            position: "absolute",
            right: BRANCH_ROW_PADDING_X,
            top: 0,
            bottom: 0,
            gap: 4,
            backgroundColor: hovered() ? c().hover : c().overlayBg,
            ...interactionTransition("hover", "background-color"),
          }}
        >
          <Btn
            id={"updateBranch-" + b.name}
            label="更新并合入"
            size={11.5}
            main
            disabled={!!s.busy()}
            density="dense"
            onPress={() => s.requestUpdateAndMergeBranch(b.name)}
          />
          <Btn
            id={"mergeBranch-" + b.name}
            label="合并"
            size={11.5}
            framed
            disabled={!!s.busy()}
            density="dense"
            style={{ backgroundColor: c().surface }}
            onPress={() => s.requestMergeBranch(b.name)}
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
}

export function BranchesFlyout(props: { s: State; stripWidth?: () => number }) {
  const s = props.s;
  const lifecycleKey = computed(() => {
    const open = s.popup() === "branches";
    const repoId = s.repo();
    const current = s.overview()?.head;
    const headKey =
      !current
        ? ""
        : current.kind === "detached"
          ? `detached:${current.commit ?? ""}`
          : `${current.kind}:${current.branch ?? ""}`;
    return `${repoId}\u0000${headKey}\u0000${open ? "open" : "closed"}`;
  });
  const q = linkedSignal(() => {
    void lifecycleKey();
    return "";
  });
  const name = linkedSignal(() => {
    void lifecycleKey();
    return "";
  });
  const adding = linkedSignal(() => {
    void lifecycleKey();
    return false;
  });
  const createError = linkedSignal(() => {
    void name();
    void lifecycleKey();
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
    () => branchRowStep(),
    scrollTop,
    () => viewportHeight() || BRANCH_LIST_MAX_HEIGHT(),
  );
  const visibleBranches = computed(() => {
    const { start, end } = branchWindow();
    return localBranches().slice(start, end);
  });
  effect(() => {
    void q();
    void lifecycleKey();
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
    const strip = props.stripWidth?.() ?? 0;
    const minW = Math.round(116 * textScale());
    const maxW = Math.round(148 * textScale());
    if (strip > 0) {
      return Math.max(minW, Math.min(maxW, Math.round(strip * 0.34)));
    }
    return Math.max(minW, Math.min(maxW, windowSize().width - s.left() - 500));
  };
  return (
    <Flyout
      open={s.popup}
      id="branches"
      width={392}
      trigger={
        <Btn
          id="branch"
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
          framed
          disabled={!s.repo() || branchBlocked()}
          style={{
            backgroundColor: "transparent",
            borderColor: c().controlBorder,
            paddingHorizontal: 10,
            justifyContent: "flex-start",
            width: triggerWidth(),
            flexShrink: 0,
          }}
        >
          <Icon name={s.isBranchBusy() ? "refresh" : "branch"} color={c().ink} busy={s.isBranchBusy()} />
          <DirectionalLabel value={branchLabel()} direction={s.repoDirection()} style={fill}>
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
          </DirectionalLabel>
          <Icon name="down" size={12} color={c().ink3} />
        </Btn>
      }
    >
      <View style={{ ...row, gap: 8 }}>
        <View style={fill}>
          <Search focus id="branchSearch" value={q} hint={t("branchSearch")} accessibilityLabel="搜索分支" />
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
        style={{ maxHeight: BRANCH_LIST_MAX_HEIGHT() }}
        smoothWheel
        onLayout={viewport.onLayout}
        onScroll={viewport.onScroll}
      >
        {branchWindow().topSpacer > 0 ? <View style={{ height: branchWindow().topSpacer }} /> : null}
        {visibleBranches().map((b) => (
          <BranchRow s={s} b={b} branchBlocked={branchBlocked} />
        ))}
        {branchWindow().bottomSpacer > 0 ? <View style={{ height: branchWindow().bottomSpacer }} /> : null}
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
