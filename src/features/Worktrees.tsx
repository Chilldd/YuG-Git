import { Motion, feedback } from "../ui/motion";
import { computed, linkedSignal, signal, untracked, Scroll, Text, View } from "nsh";
import { repoName, type LinkedWorktree } from "../contracts/git";
import type { State } from "../app/state";
import { border, controlSize, dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import {
  Badge,
  Banner,
  Btn,
  Check,
  EmptyState,
  FocusableRow,
  Icon,
  PanelHeader,
  SectionHeading,
  Select,
  Skeleton,
  SlidingActiveBar,
  TextField,
  type SelectItem,
} from "../ui/controls";

const WORKTREE_ROW = { height: 58, marginBottom: 4 };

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
  if (wt.isCurrent) badges.push({ label: "当前", tone: "accent" });
  if (wt.isMain) badges.push({ label: "主工作树", tone: "neutral" });
  if (wt.locked) badges.push({ label: "已锁定", tone: "del" });
  if (wt.prunable) badges.push({ label: "目录缺失", tone: "del" });
  if (!wt.prunable && wt.dirty === true) badges.push({ label: "有改动", tone: "accent" });
  if (wt.mergedIntoBase === true) badges.push({ label: "已合并 · 可清理", tone: "add" });
  return badges;
}

export function WorktreeList(props: { s: State }) {
  const s = props.s;
  const w = s.worktreeState;
  const activeIndex = computed(() => {
    const selected = w.selected();
    if (!selected || w.creating()) return -1;
    return w.items().findIndex((item) => item.path === selected.path);
  });

  return (
    <View testID="worktreeList" style={fill}>
      <PanelHeader style={{ paddingHorizontal: dim.barInset, gap: 8 }}>
        <View style={{ ...row, ...fill, gap: 7 }}>
          <SectionHeading level={2} style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>工作树</SectionHeading>
          <Text
            style={{
              ...font(11.5, c().ink3),
              ...tabular,
              lineHeight: 16,
              transform: "translateY(1px)",
              fontWeight: 500,
              numberOfLines: 1,
            }}
          >
            {String(w.items().length)}
          </Text>
        </View>
        <Btn
          id="refreshWorktrees"
          icon="refresh"
          tip="刷新工作树列表"
          busy={w.loading()}
          disabled={w.loading() || (w.busy() || w.blocked())}
          density="sm"
          style={{ width: controlSize.sm.height, paddingHorizontal: 0 }}
          onPress={() => void w.refresh()}
        />
        <Btn
          id="newWorktreeBtn"
          icon="plus"
          label="新建"
          tip="基于指定分支新建关联工作树"
          disabled={(w.busy() || w.blocked()) || !s.repo()}
          framed
          density="sm"
          style={{ backgroundColor: c().surface }}
          onPress={w.startCreate}
        />
      </PanelHeader>
      {w.loading() && !w.items().length ? (
        <Skeleton />
      ) : w.error() ? (
        <EmptyState
          testID="worktreeListError"
          tone="danger"
          label={w.error()!.reason}
          actionId="retryWorktrees"
          actionLabel="重新读取"
          onAction={() => void w.refresh()}
          style={fill}
        />
      ) : !w.items().length ? (
        <EmptyState
          label="暂无关联工作树"
          actionLabel="新建工作树"
          onAction={w.startCreate}
          style={fill}
        />
      ) : (
        <Scroll style={{ ...fill, paddingTop: 6, paddingBottom: 8 }} smoothWheel>
          <View>
            {w.items().map((wt) => {
              const active = () => !w.creating() && w.selected()?.path === wt.path;
              const title = () => (wt.branch ? wt.branch : wt.detached ? "分离 HEAD" : "无分支");
              const badges = () => worktreeStatusBadges(wt);
              return (
                <FocusableRow
                  id={"worktreeItem-" + repoName(wt.path)}
                  role="button"
                  focusable
                  selected={active()}
                  accessibilityLabel={`${title()}，${repoName(wt.path)}${badges().length ? "，" + badges().map((b) => b.label).join("、") : ""}`}
                  onPress={() => w.select(wt.path)}
                  style={{
                    height: WORKTREE_ROW.height,
                    marginBottom: WORKTREE_ROW.marginBottom,
                    marginHorizontal: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: dim.radius,
                    borderCurve: "continuous",
                    justifyContent: "center",
                    gap: 4,
                    backgroundColor: active() ? c().selected : "transparent",
                    cursor: "pointer",
                    ...feedback("row", "background-color"),
                  }}
                  hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                >
                  <View style={{ ...row, gap: 6, minWidth: 0 }}>
                    <Icon name={wt.locked ? "lock" : "worktree"} size={12.5} color={active() ? c().ink : c().ink3} />
                    <Text
                      style={{
                        ...fill,
                        ...monoFont(12.5, active() ? c().ink : c().ink2),
                        fontWeight: active() ? 600 : 500,
                        numberOfLines: 1,
                      }}
                    >
                      {title()}
                    </Text>
                  </View>
                  <View style={{ ...row, gap: 5, minWidth: 0 }}>
                    <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1, flexShrink: 1 }}>
                      {repoName(wt.path)}
                    </Text>
                    {badges()
                      .slice(0, 2)
                      .map((badge) => (
                        <Badge label={badge.label} tone={badge.tone} size={10} />
                      ))}
                  </View>
                </FocusableRow>
              );
            })}
            <SlidingActiveBar index={activeIndex()} row={WORKTREE_ROW} inset={10} />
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
  const pathTouched = signal(false);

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

  async function pickTargetDir() {
    const folder = await s.pickDirectory();
    if (folder) {
      pathTouched.set(true);
      targetPath.set(folder);
    }
  }

  function submit() {
    if (!branchName().trim() || !targetPath().trim() || !baseRef().trim() || w.busy() || w.blocked()) return;
    void w.create(branchName(), baseRef(), targetPath());
  }

  return (
    <View testID="createWorktreeForm" style={{ ...fill, backgroundColor: c().canvas }}>
      <PanelHeader>
        <Icon name="worktree" size={14} color={c().ink} />
        <SectionHeading level={2} style={{ ...font(13.5, c().ink), fontWeight: 600 }}>新建关联工作树</SectionHeading>
        <View style={fill} />
        <Btn label="取消" framed density="sm" disabled={(w.busy() || w.blocked())} onPress={w.cancelCreate} />
      </PanelHeader>
      <Scroll style={{ ...fill, padding: 24 }} smoothWheel>
        <View style={{ maxWidth: 520, gap: 16 }}>
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 19 }}>
            基于现有分支在独立目录中创建关联工作树，适合并行处理多条分支任务而不打断当前工作区。
          </Text>
          {w.actionError() ? (
            <Banner tone="danger" style={{ gap: 4 }}>
              <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500 }}>
                {w.actionError()!.reason}
              </Text>
              {w.actionError()!.nextStep ? (
                <Text style={{ ...font(12, c().ink2) }}>{w.actionError()!.nextStep}</Text>
              ) : null}
            </Banner>
          ) : null}
          <View style={{ gap: 6 }}>
            <Text style={{ ...font(12, c().ink2), fontWeight: 500 }}>基分支</Text>
            <Select
              id="worktreeBaseSelect"
              accessibilityLabel="选择基分支"
              items={baseItems()}
              value={baseRef() || null}
              placeholder="选择基分支"
              density="lg"
              disabled={(w.busy() || w.blocked()) || !baseItems().length}
              onChange={(v) => baseRef.set(v)}
            />
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ ...font(12, c().ink2), fontWeight: 500 }}>新分支名</Text>
            <TextField
              id="worktreeBranchInput"
              accessibilityLabel="新分支名"
              value={branchName}
              hint="例如 feat/worktree-ui"
              mono
              focus
              disabled={(w.busy() || w.blocked())}
              submit={submit}
            />
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ ...font(12, c().ink2), fontWeight: 500 }}>目标目录</Text>
            <View style={{ ...row, gap: 8 }}>
              <View style={fill}>
                <TextField
                  id="worktreePathInput"
                  accessibilityLabel="目标目录"
                  value={targetPath}
                  hint="选择或输入不存在的新目录路径"
                  mono
                  disabled={(w.busy() || w.blocked())}
                  submit={submit}
                />
              </View>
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
          </View>
          <View style={{ ...row, gap: 8, paddingTop: 4 }}>
            <Btn
              id="createWorktreeSubmit"
              main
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

