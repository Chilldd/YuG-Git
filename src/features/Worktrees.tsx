import { Motion, feedback } from "../ui/motion";
import { computed, linkedSignal, signal, untracked, Scroll, Text, View } from "nsh";
import { repoName, type LinkedWorktree } from "../contracts/git";
import type { State } from "../app/state";
import { border, dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import {
  Badge,
  Banner,
  Btn,
  Check,
  EmptyState,
  Icon,
  PanelHeader,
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

function worktreeStatusBadges(wt: LinkedWorktree): { label: string; tone: "neutral" | "accent" | "add" | "del" }[] {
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
          <Text style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>工作树</Text>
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
          style={{ width: 26, paddingHorizontal: 0 }}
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
                <View
                  testID={"worktreeItem-" + repoName(wt.path)}
                  role="button"
                  focusable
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
                  focusVisibleStyle={{ outlineColor: c().accentBorder, outlineWidth: 1.5, outlineOffset: 1 }}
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
                </View>
              );
            })}
            <SlidingActiveBar index={activeIndex()} row={WORKTREE_ROW} inset={10} />
          </View>
        </Scroll>
      )}
    </View>
  );
}

function CreateWorktreeForm(props: { s: State }) {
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
        <Text style={{ ...font(13.5, c().ink), fontWeight: 600 }}>新建关联工作树</Text>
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

export function WorktreeDetail(props: { s: State }) {
  const s = props.s;
  const w = s.worktreeState;
  const confirmingRemove = linkedSignal(() => {
    void w.selected()?.path;
    void w.creating();
    return false;
  });
  const deleteBranch = linkedSignal(() => {
    void w.selected()?.path;
    void w.creating();
    return true;
  });

  const viewKey = computed(() => (w.creating() ? "create" : `detail:${w.selected()?.path ?? "empty"}`));

  return (
    <Motion scene="list" scope={s.settledRepo()} value={viewKey()} direction={0} style={{ ...fill, backgroundColor: c().canvas }}>
      {w.creating() ? (
        <CreateWorktreeForm s={s} />
      ) : !w.selected() ? (
        <EmptyState
          label={w.loading() ? "正在读取关联工作树…" : "选择左侧工作树查看详情，或新建关联工作树"}
          actionLabel={!w.loading() ? "新建工作树" : undefined}
          onAction={!w.loading() ? w.startCreate : undefined}
          style={fill}
        />
      ) : (
        (() => {
          const wt = () => w.selected()!;
          const removeDisabledReason = () => {
            const item = wt();
            if (item.isMain) return "主工作树不可移除";
            if (item.isCurrent) return "当前正在查看该工作树，请先切换到其他工作树后再清理";
            if (item.locked) return item.lockReason ? `工作树已锁定：${item.lockReason}` : "工作树已锁定，请先在命令行解锁";
            return undefined;
          };
          const dirtyPending = () => {
            const dirty = w.dirtyConfirm();
            return dirty && dirty.path === wt().path ? dirty : undefined;
          };
          return (
            <View testID="worktreeDetail" style={{ ...fill, backgroundColor: c().canvas }}>
              <PanelHeader>
                <Icon name={wt().locked ? "lock" : "worktree"} size={14} color={c().ink} />
                <Text style={{ ...monoFont(13.5, c().ink), fontWeight: 600, numberOfLines: 1, flexShrink: 1 }}>
                  {wt().branch ?? (wt().detached ? "分离 HEAD" : repoName(wt().path))}
                </Text>
                <View style={{ ...row, gap: 5, flexShrink: 0 }}>
                  {worktreeStatusBadges(wt()).map((badge) => (
                    <Badge label={badge.label} tone={badge.tone} />
                  ))}
                </View>
                <View style={fill} />
                <Btn
                  id="switchWorktreeBtn"
                  main={!wt().isCurrent && !wt().prunable}
                  framed={wt().isCurrent || wt().prunable}
                  label={wt().isCurrent ? "当前工作树" : "切换至此工作树"}
                  density="sm"
                  disabled={wt().isCurrent || wt().prunable || (w.busy() || w.blocked())}
                  tip={wt().prunable ? "目录已缺失，无法切换" : undefined}
                  onPress={() => void w.switchTo(wt().path)}
                />
                <Btn
                  id="removeWorktreeBtn"
                  icon="trash"
                  label="一键清理"
                  color={removeDisabledReason() ? c().ink3 : c().delInk}
                  framed
                  density="sm"
                  disabled={!!removeDisabledReason() || (w.busy() || w.blocked())}
                  tip={removeDisabledReason() ?? "清理该关联工作树"}
                  style={{ backgroundColor: c().surface }}
                  onPress={() => confirmingRemove.set(!confirmingRemove())}
                />
              </PanelHeader>
              <Scroll style={{ ...fill, padding: 24 }} smoothWheel>
                <View style={{ maxWidth: 640, gap: 16 }}>
                  {w.actionNotice() ? (
                    <Banner tone="success" reveal style={{ ...row, gap: 8 }}>
                      <Text style={{ ...fill, ...font(12.5, c().successInk), fontWeight: 500 }}>
                        {w.actionNotice()}
                      </Text>
                    </Banner>
                  ) : null}

                  {dirtyPending() ? (
                    <Banner tone="danger" reveal style={{ gap: 10 }}>
                      <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500, lineHeight: 18 }}>
                        该工作树存在未提交改动或未跟踪文件，普通清理已中止。如确认放弃这些改动，可执行强制清理。
                      </Text>
                      <View style={{ ...row, gap: 8 }}>
                        <Btn
                          id="forceRemoveWorktree"
                          label="强制清理"
                          framed
                          color={c().delInk}
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          style={{ backgroundColor: c().delBg, borderColor: c().delBar }}
                          onPress={() => {
                            const req = dirtyPending()!;
                            void w.remove(req.path, true, req.deleteBranch);
                          }}
                        />
                        <Btn
                          label="取消"
                          framed
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          style={{ backgroundColor: c().surface }}
                          onPress={() => {
                            w.dirtyConfirm.set(undefined);
                            w.actionError.set(undefined);
                          }}
                        />
                      </View>
                    </Banner>
                  ) : w.actionError() ? (
                    <Banner tone="danger" reveal style={{ gap: 4 }}>
                      <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500 }}>
                        {w.actionError()!.reason}
                      </Text>
                      {w.actionError()!.nextStep ? (
                        <Text style={{ ...font(12, c().ink2) }}>{w.actionError()!.nextStep}</Text>
                      ) : null}
                    </Banner>
                  ) : null}

                  {confirmingRemove() && !removeDisabledReason() && !dirtyPending() ? (
                    <Banner tone="warn" reveal style={{ gap: 10 }}>
                      <Text style={{ ...font(12.5, c().warnInk), fontWeight: 500, lineHeight: 19 }}>
                        {wt().prunable
                          ? "该工作树目录已缺失，清理将执行 git worktree prune，一并清理所有已缺失且未锁定的工作树残留记录。"
                          : `确定清理工作树「${repoName(wt().path)}」吗？将移除该工作树目录并同步从仓库列表清理记录。`}
                      </Text>
                      {!wt().prunable && wt().branch && !wt().isMain ? (
                        <View style={{ ...row, gap: 8 }}>
                          <Check
                            label="同时安全删除已合并分支"
                            on={deleteBranch()}
                            toggle={() => deleteBranch.set(!deleteBranch())}
                          />
                          <Text style={{ ...font(12, c().ink2) }}>
                            同时安全删除关联分支 {wt().branch}（仅 -d，未合并将自动保留）
                          </Text>
                        </View>
                      ) : null}
                      <View style={{ ...row, gap: 8 }}>
                        <Btn
                          id="confirmRemoveWorktree"
                          main
                          label={w.busy() ? "正在清理…" : "确认清理"}
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          onPress={() => {
                            confirmingRemove.set(false);
                            void w.remove(wt().path, false, !wt().prunable && !!wt().branch && deleteBranch());
                          }}
                        />
                        <Btn
                          label="取消"
                          framed
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          style={{ backgroundColor: c().surface }}
                          onPress={() => confirmingRemove.set(false)}
                        />
                      </View>
                    </Banner>
                  ) : null}

                  <View
                    style={{
                      ...border(dim.radiusLg),
                      borderColor: c().line,
                      backgroundColor: c().chrome,
                      padding: 16,
                      gap: 12,
                    }}
                  >
                    <View style={{ gap: 4 }}>
                      <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>工作树路径</Text>
                      <View style={{ ...row, gap: 8 }}>
                        <Text
                          testID="worktreeDetailPath"
                          style={{ ...fill, ...monoFont(12.5, c().ink), lineHeight: 18, userSelect: "text" }}
                        >
                          {wt().path}
                        </Text>
                        <Btn
                          id="copyWorktreePath"
                          icon="copy"
                          label="复制"
                          framed
                          density="xs"
                          style={{ backgroundColor: c().canvas }}
                          onPress={() => void s.copy(wt().path)}
                        />
                      </View>
                    </View>
                    <View style={{ height: 1, backgroundColor: c().lineSoft }} />
                    <View style={{ ...row, gap: 24 }}>
                      <View style={{ gap: 4 }}>
                        <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>分支</Text>
                        <Text style={{ ...monoFont(12.5, c().ink), fontWeight: 500 }}>
                          {wt().branch ?? (wt().detached ? "分离 HEAD" : "无")}
                        </Text>
                      </View>
                      <View style={{ gap: 4 }}>
                        <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>HEAD 提交</Text>
                        <Text style={{ ...monoFont(12.5, c().ink2), ...tabular }}>
                          {wt().headCommit ? wt().headCommit!.slice(0, 7) : "尚无提交"}
                        </Text>
                      </View>
                      <View style={{ gap: 4 }}>
                        <Text style={{ ...font(11.5, c().ink3), fontWeight: 500 }}>工作区状态</Text>
                        <Text style={{ ...font(12.5, wt().dirty ? c().accent : c().ink2) }}>
                          {wt().prunable ? "目录缺失" : wt().dirty === true ? "存在未提交改动" : wt().dirty === false ? "干净" : "未知"}
                        </Text>
                      </View>
                    </View>
                    {wt().locked ? (
                      <>
                        <View style={{ height: 1, backgroundColor: c().lineSoft }} />
                        <View style={{ gap: 4 }}>
                          <Text style={{ ...font(11.5, c().delInk), fontWeight: 500 }}>锁定说明</Text>
                          <Text style={{ ...font(12.5, c().ink2) }}>
                            {wt().lockReason || "该工作树已锁定，需先在命令行执行 git worktree unlock 后才可清理。"}
                          </Text>
                        </View>
                      </>
                    ) : null}
                    {wt().prunable ? (
                      <>
                        <View style={{ height: 1, backgroundColor: c().lineSoft }} />
                        <View style={{ gap: 4 }}>
                          <Text style={{ ...font(11.5, c().delInk), fontWeight: 500 }}>缺失说明</Text>
                          <Text style={{ ...font(12.5, c().ink2) }}>
                            {wt().prunableReason || "工作树目录已从磁盘移除，可通过一键清理回收残留登记记录。"}
                          </Text>
                        </View>
                      </>
                    ) : null}
                  </View>
                </View>
              </Scroll>
            </View>
          );
        })()
      )}
    </Motion>
  );
}
