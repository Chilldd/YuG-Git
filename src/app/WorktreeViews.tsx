import { Motion } from "../ui/motion";
import { computed, linkedSignal, Scroll, Text, View } from "nsh";
import { repoName } from "../contracts/git";
import { CreateWorktreeForm, worktreeStatusBadges } from "../features/Worktrees";
import type { State } from "./state";
import { border, dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import { Badge, Banner, Btn, Check, EmptyState, Icon, PanelHeader, SectionHeading } from "../ui/controls";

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
                <SectionHeading level={2} style={{ ...monoFont(13.5, c().ink), fontWeight: 600, numberOfLines: 1, flexShrink: 1 }}>
                  {wt().branch ?? (wt().detached ? "分离 HEAD" : repoName(wt().path))}
                </SectionHeading>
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

