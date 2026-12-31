import {
  FadeLabel,
  animateNextLayout,
  createHighlightMotion,
  delayedLoading,
  interactionTransition,
  shouldAnimateListLayout,
} from "../ui/motion";
import { computed, effect, linkedSignal, signal, untracked, Scroll, Text, View, type ViewRef } from "nsh";
import { repoName, type LinkedWorktree } from "../contracts/git";
import type { State } from "../app/state";
import { dim, fill, measure, palette as c, row, scalePx, textToken, toolbarTokens } from "../design/theme";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { VIRTUALIZE_MIN_ITEMS } from "../ui/virtualWindow";
import {
  Badge,
  Banner,
  Btn,
  EmptyState,
  FocusableRow,
  FormField,
  Icon,
  PanelHeader,
  SectionHeading,
  Select,
  TextField,
  WorktreeListSkeleton,
  type SelectItem,
} from "../ui/controls";

const WORKTREE_ROW_BASE = { height: 58, marginBottom: 4 };
const worktreeRow = () => ({ height: scalePx(WORKTREE_ROW_BASE.height), marginBottom: WORKTREE_ROW_BASE.marginBottom });

function suggestWorktreePath(repoRoot: string, branchName: string): string {
  const normalized = repoRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  const parent = slash > 0 ? normalized.slice(0, slash) : normalized;
  const repo = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const slug = branchName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug ? `${parent}/${repo}-${slug}` : `${parent}/${repo}-wt`;
}

export function worktreeStatusBadges(wt: LinkedWorktree): { label: string; tone: "neutral" | "accent" | "add" | "del" }[] {
  const badges: { label: string; tone: "neutral" | "accent" | "add" | "del" }[] = [];
  if (wt.locked) badges.push({ label: "已锁定", tone: "del" });
  if (wt.prunable) badges.push({ label: "目录缺失", tone: "del" });
  if (!wt.prunable && wt.dirty === true) badges.push({ label: "有改动", tone: "accent" });
  if (wt.mergedIntoBase === true) badges.push({ label: "已合并 · 可清理", tone: "add" });
  if (wt.isCurrent) badges.push({ label: "当前", tone: "accent" });
  if (wt.isMain) badges.push({ label: "主工作树", tone: "neutral" });
  return badges;
}

export function WorktreeList(props: { s: State; hideHeader?: boolean }) {
  const s = props.s;
  const w = s.worktreeState;
  const showRawListError = createDiagnosticsToggle(() => w.error());
  const waiting = computed(() => !w.items().length && w.loading());
  const showListSkeleton = delayedLoading(waiting);
  let listContainer: ViewRef | undefined;
  const worktreeKeys = computed(() => w.items().map((item) => item.path));
  let prevRepo = "";
  let prevWorktreeKeys: readonly string[] = [];
  let lastAnimatedWorktreeChangeId = 0;
  effect(() => {
    const repoId = s.settledRepo();
    const keys = worktreeKeys();
    const sameRepo = prevRepo !== "" && prevRepo === repoId;
    const before = prevWorktreeKeys;
    prevRepo = repoId;
    prevWorktreeKeys = keys;
    if (!sameRepo) return;
    const change = untracked(s.visualChange);
    if (!change || change.id === lastAnimatedWorktreeChangeId || change.kind !== "worktree") return;
    const diff = shouldAnimateListLayout(before, keys, { maxItems: VIRTUALIZE_MIN_ITEMS });
    if (!diff) return;
    lastAnimatedWorktreeChangeId = change.id;
    if (listContainer) {
      animateNextLayout({ target: listContainer, mode: "spring" });
    }
  });

  return (
    <View testID="worktreeList" style={fill}>
      {props.hideHeader ? null : (
        <PanelHeader style={{ paddingHorizontal: dim.barInset, gap: 8 }}>
          <View style={{ ...row, ...fill, gap: 7, ...s.headerMotion }}>
            <SectionHeading level={2} style={{ ...textToken("sectionTitle", c().ink), numberOfLines: 1 }}>工作树</SectionHeading>
            <FadeLabel value={String(w.items().length)} style={{ paddingHorizontal: 5, height: 18, borderRadius: dim.radiusSm, backgroundColor: c().segTrackBg, alignItems: "center", justifyContent: "center" }}>
              <Text
                style={{
                  ...textToken("badge", c().ink2),
                  numberOfLines: 1,
                }}
              >
                {String(w.items().length)}
              </Text>
            </FadeLabel>
          </View>
          <Btn
            id="refreshWorktrees"
            icon="refresh"
            tip="刷新工作树列表"
            busy={w.loading()}
            disabled={w.loading() || (w.busy() || w.blocked())}
            density="md"
            style={{ width: scalePx(toolbarTokens.iconButton), paddingHorizontal: 0 }}
            onPress={() => void w.refresh()}
          />
          <Btn
            id="newWorktreeBtn"
            icon="plus"
            label="新建"
            disabled={(w.busy() || w.blocked()) || !s.repo()}
            framed
            density="md"
            style={{ backgroundColor: c().surface, paddingHorizontal: toolbarTokens.buttonPadX, gap: toolbarTokens.iconGap }}
            onPress={w.startCreate}
          />
        </PanelHeader>
      )}
      {waiting() ? (
        <WorktreeListSkeleton
          testID={showListSkeleton() ? "worktreeListSkeleton" : "worktreeListPlaceholder"}
          label="正在读取工作树列表"
          animate={showListSkeleton()}
        />
      ) : w.error() ? (
        <EmptyState
          testID="worktreeListError"
          tone="danger"
          label={w.error()!.reason}
          actionId="retryWorktrees"
          actionLabel="重新读取"
          onAction={() => void w.refresh()}
          style={fill}
        >
          {w.error()!.diagnostics ? (
            <>
              <Btn
                id="toggleWorktreeListDiagnostics"
                label={showRawListError() ? "收起原始输出" : "查看原始输出"}
                framed
                density="sm"
                style={{ backgroundColor: c().surface }}
                onPress={() => showRawListError.set(!showRawListError())}
              />
              <DiagnosticsBox
                open={showRawListError()}
                text={w.error()!.diagnostics}
                style={{ width: "100%" }}
              />
            </>
          ) : null}
        </EmptyState>
      ) : !w.items().length ? (
        <EmptyState
          illustration="worktree"
          label="暂无关联工作树"
          actionLabel="新建工作树"
          onAction={w.startCreate}
          style={fill}
        />
      ) : (
        <Scroll style={{ ...fill, paddingTop: 6, paddingBottom: 8 }} smoothWheel>
          <View
            ref={(el) => {
              listContainer = el;
            }}
          >
            <Each of={w.items()} key={(wt) => wt.path}>
              {(wt, idx) => {
                const active = () => !w.creating() && w.selected()?.path === wt().path;
                const title = () => (wt().branch ? wt().branch : wt().detached ? "分离 HEAD" : "无分支");
                const badges = () => worktreeStatusBadges(wt());
                const tileBg = () => {
                  const t = c();
                  if (wt().isMain) return t.tileOverview;
                  const palette = [t.branchDot1, t.branchDot2, t.branchDot3, t.branchDot4, t.branchDot5];
                  return palette[Math.max(0, idx() - 1) % palette.length]!;
                };
                const highlightToken = computed(() => {
                  const change = s.visualChange();
                  if (!change || change.kind !== "worktree") return "";
                  const path = wt().path;
                  const matched = change.targets.some((target) => target.type === "worktree" && target.path === path);
                  return matched ? `${change.id}:${path}` : "";
                });
                const rowHighlight = createHighlightMotion({
                  token: highlightToken,
                  active: () => highlightToken() !== "",
                });
                return (
                  <View style={{ position: "relative", marginHorizontal: 10, marginBottom: 6 }}>
                    <FocusableRow
                      id={"worktreeItem-" + repoName(wt().path)}
                      role="button"
                      focusable
                      selected={active()}
                      accessibilityLabel={`${title()}，${repoName(wt().path)}${badges().length ? "，" + badges().map((b) => b.label).join("、") : ""}`}
                      onPress={() => w.select(wt().path)}
                      style={{
                        ...row,
                        height: worktreeRow().height,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        gap: 11,
                        borderRadius: dim.radiusMd,
                        borderCurve: "continuous",
                        borderWidth: 1,
                        borderColor: active() ? c().lineStrong : c().cardBorder,
                        backgroundColor: active() ? c().selected : c().cardBg,
                        ...interactionTransition("selection", "background-color, border-color"),
                      }}
                      hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                    >
                      <View
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: dim.radius,
                          borderCurve: "continuous",
                          backgroundColor: tileBg(),
                          boxShadow: c().surfaceShadow,
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        <Icon name={wt().locked ? "lock" : "branch"} size={14} color={c().tileIconInk} />
                      </View>
                      <View style={{ ...fill, gap: 4, justifyContent: "center", minWidth: 0 }}>
                        <View style={{ ...row, gap: 6, minWidth: 0 }}>
                          <Text
                            style={{
                              ...textToken(active() ? "fileListSelected" : "fileTitle", active() ? c().ink : c().ink2),
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {title()}
                          </Text>
                          {badges()
                            .slice(0, 3)
                            .map((badge) => (
                              <Badge label={badge.label} tone={badge.tone} />
                            ))}
                          {badges().length > 3 ? (
                            <Badge
                              label={`+${badges().length - 3}`}
                              tone="neutral"
                              mono
                              tooltip={badges().map((b) => b.label).join(" · ")}
                            />
                          ) : null}
                        </View>
                        <Text style={{ ...textToken("mono", c().ink3), textOverflow: "ellipsis-middle", numberOfLines: 1 }}>
                          {repoName(wt().path)}
                        </Text>
                      </View>
                    </FocusableRow>
                    <View
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        borderRadius: dim.radius,
                        borderCurve: "continuous",
                        borderWidth: 1,
                        borderColor: c().successBorder,
                        backgroundColor: c().successBg,
                        opacity: rowHighlight.progress,
                        pointerEvents: "none",
                      }}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      )}
    </View>
  );
}

export function CreateWorktreeForm(props: { s: State }) {
  const s = props.s;
  const w = s.worktreeState;
  const branchName = signal("");
  const branchTouched = signal(false);
  const pathTouched = signal(false);
  const showRawFormError = createDiagnosticsToggle(() => w.actionError());

  const branchNames = computed(() => {
    return s.overview()?.branches.map((b) => b.name) ?? [];
  });
  const defaultBase = computed(() => {
    return s.overview()?.head.branch ?? branchNames()[0] ?? "";
  });
  const baseRef = linkedSignal(() => defaultBase());
  const targetPath = linkedSignal((): string => {
    const b = branchName();
    if (pathTouched()) return untracked(() => targetPath());
    const root = s.settledRepoEntry()?.path ?? "";
    return root && b.trim() ? suggestWorktreePath(root, b) : "";
  });

  const baseItems = computed<SelectItem[]>(() =>
    branchNames().map((name) => ({ value: name, title: name })),
  );

  function resetSuggestedPath() {
    pathTouched.set(false);
    const root = s.settledRepoEntry()?.path ?? "";
    const b = branchName().trim();
    targetPath.set(root && b ? suggestWorktreePath(root, b) : "");
  }

  async function pickTargetDir() {
    const folder = await s.pickDirectory();
    if (folder) {
      pathTouched.set(true);
      targetPath.set(folder);
    }
  }

  const branchHint = () =>
    !branchName().trim() ? "请输入新分支名（例如 feat/worktree-ui）" : undefined;
  const baseHint = () => (!baseRef().trim() ? "请选择一个基分支" : undefined);
  const pathHint = () =>
    !targetPath().trim() ? "请选择或输入不存在的新目录路径" : pathTouched() ? "已使用自定义目录" : undefined;

  function submit() {
    if (!branchName().trim() || !targetPath().trim() || !baseRef().trim() || w.busy() || w.blocked()) return;
    void w.create(branchName(), baseRef(), targetPath());
  }

  return (
    <View testID="createWorktreeForm" style={{ ...fill, backgroundColor: c().canvas }}>
      <PanelHeader>
        <Icon name="worktree" size={14} color={c().ink} />
        <SectionHeading level={2} style={textToken("sectionTitle", c().ink)}>新建关联工作树</SectionHeading>
      </PanelHeader>
      <Scroll style={{ ...fill, padding: 24 }} smoothWheel>
        <View style={{ maxWidth: 520, gap: 16 }}>
          <Text style={{ ...textToken("prose", c().ink2), maxWidth: measure.prose }}>
            基于现有分支在独立目录中创建关联工作树，适合并行处理多条分支任务而不打断当前工作区。
          </Text>
          {w.actionError() ? (
            <Banner tone="danger" style={{ gap: 6 }}>
              <View style={{ ...row, gap: 8 }}>
                <View style={{ ...fill, gap: 2 }}>
                  <Text style={textToken("fileTitle", c().dangerInk)}>
                    {w.actionError()!.reason}
                  </Text>
                  {w.actionError()!.nextStep ? (
                    <Text style={textToken("caption", c().ink2)}>{w.actionError()!.nextStep}</Text>
                  ) : null}
                </View>
                {w.actionError()!.diagnostics ? (
                  <Btn
                    id="toggleCreateWorktreeDiagnostics"
                    label={showRawFormError() ? "收起原始输出" : "查看原始输出"}
                    framed
                    density="sm"
                    style={{ backgroundColor: c().surface }}
                    onPress={() => showRawFormError.set(!showRawFormError())}
                  />
                ) : null}
              </View>
              <DiagnosticsBox open={showRawFormError()} text={w.actionError()!.diagnostics} />
            </Banner>
          ) : null}
          <FormField label="基分支" error={baseHint()}>
            {(field) => (
              <Select
                id="worktreeBaseSelect"
                accessibilityLabel={field.accessibilityLabel}
                accessibilityDescribedBy={field.accessibilityDescribedBy}
                invalid={field.invalid}
                items={baseItems()}
                value={baseRef() || null}
                placeholder="选择基分支"
                density="lg"
                disabled={(w.busy() || w.blocked()) || !baseItems().length}
                onChange={(v) => baseRef.set(v)}
              />
            )}
          </FormField>
          <FormField label="新分支名" hint={branchHint()} error={branchTouched() ? branchHint() : undefined}>
            {(field) => (
              <TextField
                id="worktreeBranchInput"
                accessibilityLabel={field.accessibilityLabel}
                accessibilityDescribedBy={field.accessibilityDescribedBy}
                invalid={field.invalid}
                value={branchName}
                onChange={() => branchTouched.set(true)}
                hint="例如 feat/worktree-ui"
                mono
                focus
                disabled={(w.busy() || w.blocked())}
                submit={submit}
              />
            )}
          </FormField>
          <FormField label="目标目录" error={pathTouched() && !targetPath().trim() ? pathHint() : undefined} hint={pathHint()}>
            {(field) => (
              <View style={{ ...row, gap: 8 }}>
                <View style={fill}>
                  <TextField
                    id="worktreePathInput"
                    accessibilityLabel={field.accessibilityLabel}
                    accessibilityDescribedBy={field.accessibilityDescribedBy}
                    invalid={field.invalid}
                    value={targetPath}
                    onChange={() => {
                      if (!pathTouched()) pathTouched.set(true);
                    }}
                    hint="选择或输入不存在的新目录路径"
                    mono
                    disabled={(w.busy() || w.blocked())}
                    submit={submit}
                  />
                </View>
                {pathTouched() ? (
                  <Btn
                    id="worktreeResetPath"
                    label="恢复默认"
                    framed
                    density="lg"
                    disabled={(w.busy() || w.blocked())}
                    style={{ backgroundColor: c().surface }}
                    onPress={resetSuggestedPath}
                  />
                ) : null}
                <Btn
                  id="worktreePickFolder"
                  icon="folder"
                  label="选择目录…"
                  framed
                  density="lg"
                  disabled={(w.busy() || w.blocked())}
                  style={{ backgroundColor: c().surface }}
                  onPress={() => void pickTargetDir()}
                />
              </View>
            )}
          </FormField>
          <View style={{ ...row, gap: 8, paddingTop: 4 }}>
            <Btn
              id="createWorktreeSubmit"
              main
              icon={w.busy() ? "refresh" : undefined}
              busy={w.busy()}
              label={w.busy() ? "正在创建…" : "创建并打开"}
              density="lg"
              disabled={(w.busy() || w.blocked()) || !branchName().trim() || !targetPath().trim() || !baseRef().trim()}
              onPress={submit}
            />
            <Btn label="取消" framed density="lg" disabled={(w.busy() || w.blocked())} onPress={w.cancelCreate} />
          </View>
        </View>
      </Scroll>
    </View>
  );
}
