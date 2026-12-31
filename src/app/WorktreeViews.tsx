import { formatLocalDateTime } from "../contracts/history";
import { createConfirmFocus } from "../ui/inputs";
import { createFadeMotion, delayedLoading, interactionTransition, motionDuration, motionOpacity } from "../ui/motion";
import { linkedSignal, Scroll, Text, View } from "nsh";
import { repoName } from "../contracts/git";
import { CreateWorktreeForm, worktreeStatusBadges } from "../features/Worktrees";
import type { State } from "./state";
import { border, dim, fill, palette as c, row, space, tabular, textToken, toolbarTokens } from "../design/theme";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { Badge, Banner, Btn, Check, createCopyFeedback, EmptyState, FocusableRow, Icon, SectionHeading, WorktreeDetailSkeleton } from "../ui/controls";

function PropertyRow(p: { label: string; children: import("nsh").JSX.Element; last?: boolean }) {
  return (
    <View
      style={{
        ...row,
        minHeight: 40,
        paddingVertical: 8,
        gap: 16,
        borderBottomWidth: p.last ? 0 : 1,
        borderColor: c().lineSoft,
      }}
    >
      <Text style={{ width: 112, flexShrink: 0, ...textToken("caption", c().ink3) }}>
        {p.label}
      </Text>
      <View style={{ ...row, ...fill, gap: 8 }}>
        {p.children}
      </View>
    </View>
  );
}

export function WorktreeDetail(props: { s: State }) {
  const s = props.s;
  const w = s.worktreeState;
  const removeFocus = createConfirmFocus();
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
  const showRawError = createDiagnosticsToggle(() => w.actionError());
  const pathCopy = createCopyFeedback();
  const headCopy = createCopyFeedback();
  const showDetailSkeleton = delayedLoading(() => w.loading());
  const detailMotion = createFadeMotion({
    value: () => w.creating() ? "create" : w.selected()?.path ?? "",
    ready: () => w.creating() || !!w.selected(),
    duration: motionDuration.worktreeDetail,
    startOpacity: motionOpacity.detailStart,
  });

  return (
    <View style={{ ...fill, backgroundColor: c().canvas }}>
      {w.creating() ? (
        <View style={{ ...fill, opacity: detailMotion.opacity }}>
          <CreateWorktreeForm s={s} />
        </View>
      ) : !w.selected() ? (
        w.loading() ? (
          <WorktreeDetailSkeleton
            animate={showDetailSkeleton()}
            label={showDetailSkeleton() ? "正在读取工作树详情" : undefined}
          />
        ) : (
          <EmptyState
            label="选择左侧工作树查看详情，或新建关联工作树"
            actionLabel="新建工作树"
            onAction={w.startCreate}
            style={fill}
          />
        )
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
          const title = () => wt().branch ?? (wt().detached ? "分离 HEAD" : repoName(wt().path));
          const repoTitle = () => {
            const entry = s.settledRepoEntry();
            return entry ? s.displayName(entry) : repoName(wt().path);
          };
          const statusDotColor = () =>
            wt().prunable ? c().delBar : wt().dirty === true ? c().warnInk : wt().dirty === false ? c().addBar : c().inkDisabled;
          const statusText = () =>
            wt().prunable ? "目录缺失" : wt().dirty === true ? "存在未提交改动" : wt().dirty === false ? "工作区干净" : "状态未知";
          const worktreeKindText = () => {
            const parts = [wt().isMain ? "主工作树" : "关联工作树"];
            if (wt().isCurrent) parts.push("当前查看");
            if (wt().locked) parts.push("已锁定");
            if (wt().mergedIntoBase === true) parts.push("分支已合并");
            return parts.join(" · ");
          };
          return (
            <View testID="worktreeDetail" style={{ ...fill, backgroundColor: c().canvas }}>
              <Scroll style={{ ...fill, paddingHorizontal: 32, paddingVertical: 28 }} smoothWheel>
                <View style={{ maxWidth: 680, gap: 22, opacity: detailMotion.opacity }}>
                  {/* 页面标题区：图标 + 所属仓库 + 16px 主标题 + 状态层级 */}
                  <View style={{ gap: 10 }}>
                    <View style={{ ...row, gap: 6 }}>
                      <Icon name={wt().locked ? "lock" : "worktree"} size={14} color={c().ink3} />
                      <Text style={textToken("caption", c().ink3)}>
                        {repoTitle()}
                      </Text>
                      {repoName(wt().path) !== repoTitle() ? (
                        <>
                          <Text style={textToken("caption", c().inkDisabled)}>/</Text>
                          <Text style={textToken("caption", c().ink2)}>
                            {repoName(wt().path)}
                          </Text>
                        </>
                      ) : null}
                    </View>
                    <View style={{ ...row, flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                      <SectionHeading
                        level={2}
                        style={{ ...textToken("pageTitle", c().ink), numberOfLines: 1, flexShrink: 1, minWidth: 0 }}
                      >
                        {title()}
                      </SectionHeading>
                      {worktreeStatusBadges(wt()).length ? (
                        <View style={{ ...row, flexWrap: "wrap", gap: 5 }}>
                          {worktreeStatusBadges(wt()).map((badge) => (
                            <Badge label={badge.label} tone={badge.tone} />
                          ))}
                        </View>
                      ) : null}
                    </View>
                  </View>

                  {/* 主要操作栏：切换、打开外部工具与独立危险操作 */}
                  <View style={{ ...row, flexWrap: "wrap", gap: space.md, alignItems: "center" }}>
                    <Btn
                      id="switchWorktreeBtn"
                      main={!wt().isCurrent && !wt().prunable}
                      framed={wt().isCurrent || wt().prunable}
                      label={wt().isCurrent ? "当前工作树" : "切换至此工作树"}
                      density="md"
                      style={{ paddingHorizontal: 12, gap: toolbarTokens.iconGap }}
                      disabled={wt().isCurrent || wt().prunable || (w.busy() || w.blocked())}
                      tip={wt().prunable ? "目录已缺失，无法切换" : undefined}
                      onPress={() => void w.switchTo(wt().path)}
                    />
                    {s.externalToolsAvailable ? (
                      <>
                        <Btn
                          label="打开编辑器"
                          density="md"
                          framed
                          disabled={wt().prunable || !!s.busy()}
                          style={{ backgroundColor: c().canvas }}
                          onPress={() => void s.openExternal("editor", wt().path)}
                        />
                        <Btn
                          label="打开终端"
                          density="md"
                          framed
                          disabled={wt().prunable || !!s.busy()}
                          style={{ backgroundColor: c().canvas }}
                          onPress={() => void s.openExternal("terminal", wt().path)}
                        />
                      </>
                    ) : null}
                    <View style={fill} />
                    <Btn
                      id="removeWorktreeBtn"
                      controlRef={removeFocus.trigger}
                      icon="trash"
                      label="一键清理"
                      color={removeDisabledReason() ? c().inkDisabled : c().ink2}
                      density="md"
                      disabled={!!removeDisabledReason() || (w.busy() || w.blocked())}
                      tip={removeDisabledReason() ?? undefined}
                      style={{ paddingHorizontal: 10, gap: toolbarTokens.iconGap }}
                      hoverStyle={removeDisabledReason() ? undefined : { backgroundColor: c().delBg }}
                      activeStyle={removeDisabledReason() ? undefined : { backgroundColor: c().delHi }}
                      onPress={() => confirmingRemove.set(!confirmingRemove())}
                    />
                  </View>

                  {/* 反馈与二次确认横幅 */}
                  {w.actionNotice() ? (
                    <Banner tone="success" reveal style={{ ...row, gap: 8, borderRadius: dim.radiusMd }}>
                      <Text style={{ ...fill, ...textToken("fileTitle", c().successInk) }}>
                        {w.actionNotice()}
                      </Text>
                      <Btn
                        id="dismissWorktreeNotice"
                        label="知道了"
                        framed
                        density="xs"
                        style={{ backgroundColor: c().surface }}
                        onPress={() => w.actionNotice.set(undefined)}
                      />
                    </Banner>
                  ) : null}

                  {dirtyPending() ? (
                    <Banner tone="danger" busy={w.busy()} reveal style={{ gap: 10, borderRadius: dim.radiusMd }}>
                      <Text style={textToken("fileTitle", c().dangerInk)}>
                        该工作树存在未提交改动或未跟踪文件，普通清理已中止。如确认放弃这些改动，可执行强制清理。
                      </Text>
                      <View style={{ ...row, gap: 8, flexWrap: "wrap" }}>
                        <Btn
                          controlRef={removeFocus.cancel}
                          label="取消"
                          framed
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          style={{ backgroundColor: c().surface }}
                          onPress={() => {
                            w.dirtyConfirm.set(undefined);
                            removeFocus.restore();
                            w.actionError.set(undefined);
                          }}
                        />
                        <Btn
                          id="forceRemoveWorktree"
                          danger
                          icon={w.busy() ? "refresh" : undefined}
                          busy={w.busy()}
                          label={w.busy() ? "正在清理…" : "强制清理"}
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          onPress={() => {
                            const req = dirtyPending()!;
                            void w.remove(req.path, true, req.deleteBranch);
                          }}
                        />
                        {w.actionError()?.diagnostics ? (
                          <Btn
                            id="toggleWorktreeErrorDiagnostics"
                            label={showRawError() ? "收起原始输出" : "查看原始输出"}
                            framed
                            density="sm"
                            style={{ backgroundColor: c().surface }}
                            onPress={() => showRawError.set(!showRawError())}
                          />
                        ) : null}
                      </View>
                      <DiagnosticsBox open={showRawError()} text={w.actionError()?.diagnostics} />
                    </Banner>
                  ) : w.actionError() ? (
                    <Banner tone="danger" reveal style={{ gap: 6, borderRadius: dim.radiusMd }}>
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
                            id="toggleWorktreeErrorDiagnostics"
                            label={showRawError() ? "收起原始输出" : "查看原始输出"}
                            framed
                            density="sm"
                            style={{ backgroundColor: c().surface }}
                            onPress={() => showRawError.set(!showRawError())}
                          />
                        ) : null}
                      </View>
                      <DiagnosticsBox open={showRawError()} text={w.actionError()!.diagnostics} />
                    </Banner>
                  ) : null}

                  {confirmingRemove() && !removeDisabledReason() && !dirtyPending() ? (
                    <Banner tone="warn" busy={w.busy()} reveal style={{ gap: 10, borderRadius: dim.radiusMd }}>
                      <Text style={textToken("fileTitle", c().warnInk)}>
                        {wt().prunable
                          ? "该工作树目录已缺失，清理将执行 git worktree prune，一并清理所有已缺失且未锁定的工作树残留记录。"
                          : `确定清理工作树「${repoName(wt().path)}」吗？将移除该工作树目录并同步从仓库列表清理记录。`}
                      </Text>
                      {!wt().prunable && wt().branch && !wt().isMain ? (
                        <Check
                          label="同时安全删除已合并分支"
                          caption={`同时安全删除关联分支 ${wt().branch}（仅 -d，未合并将自动保留）`}
                          on={deleteBranch()}
                          disabled={w.busy() || w.blocked()}
                          toggle={() => deleteBranch.set(!deleteBranch())}
                        />
                      ) : null}
                      <View style={{ ...row, gap: 8 }}>
                        <Btn
                          controlRef={removeFocus.cancel}
                          label="取消"
                          framed
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          style={{ backgroundColor: c().surface }}
                          onPress={() => { confirmingRemove.set(false); removeFocus.restore(); }}
                        />
                        <Btn
                          id="confirmRemoveWorktree"
                          main
                          icon={w.busy() ? "refresh" : undefined}
                          busy={w.busy()}
                          label={w.busy() ? "正在清理…" : "确认清理"}
                          density="sm"
                          disabled={(w.busy() || w.blocked())}
                          onPress={() => {
                            const targetPath = wt().path;
                            const dropBranch = !wt().prunable && !!wt().branch && deleteBranch();
                            void w.remove(targetPath, false, dropBranch).finally(() => {
                              confirmingRemove.set(false);
                            });
                          }}
                        />
                      </View>
                    </Banner>
                  ) : null}

                  {/* 统一属性列表 */}
                  <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: c().lineSoft }}>
                    <PropertyRow label="分支">
                      <Icon name="branch" size={13} color={c().ink3} />
                      <Text style={{ ...textToken("fileTitle", c().ink), numberOfLines: 1, textOverflow: "ellipsis-middle", flexShrink: 1 }}>
                        {wt().branch ?? (wt().detached ? "分离 HEAD" : "无")}
                      </Text>
                    </PropertyRow>
                    <PropertyRow label="HEAD 提交">
                      <Text style={textToken("mono", c().ink)}>
                        {wt().headCommit ? wt().headCommit!.slice(0, 7) : "尚无提交"}
                      </Text>
                      {wt().headCommit ? (
                        <Btn
                          icon={headCopy.copied() ? "check" : "copy"}
                          label={headCopy.copied() ? "已复制" : undefined}
                          tip="复制完整 HEAD 提交 SHA"
                          color={headCopy.copied() ? c().addInk : c().ink3}
                          density="xs"
                          style={{ paddingHorizontal: headCopy.copied() ? 6 : 0 }}
                          onPress={() => {
                            void s.copy(wt().headCommit!);
                            headCopy.mark();
                          }}
                        />
                      ) : null}
                    </PropertyRow>
                    <PropertyRow label="工作区状态">
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusDotColor() }} />
                      <Text style={textToken("body", wt().prunable ? c().dangerInk : c().ink)}>
                        {statusText()}
                      </Text>
                    </PropertyRow>
                    <PropertyRow label="工作树类型" last={!wt().locked && !wt().prunable}>
                      <Text style={textToken("body", c().ink2)}>
                        {worktreeKindText()}
                      </Text>
                    </PropertyRow>
                    {wt().locked ? (
                      <PropertyRow label="锁定说明" last={!wt().prunable}>
                        <Text style={textToken("body", c().dangerInk)}>
                          {wt().lockReason || "该工作树已锁定，需先在命令行执行 git worktree unlock 后才可清理。"}
                        </Text>
                      </PropertyRow>
                    ) : null}
                    {wt().prunable ? (
                      <PropertyRow label="缺失说明" last>
                        <Text style={textToken("body", c().dangerInk)}>
                          {wt().prunableReason || "工作树目录已从磁盘移除，可通过一键清理回收残留登记记录。"}
                        </Text>
                      </PropertyRow>
                    ) : null}
                  </View>

                  {/* 工作树路径独立展示区 */}
                  <View style={{ gap: 8 }}>
                    <Text style={textToken("captionStrong", c().ink3)}>
                      工作树路径
                    </Text>
                    <View
                      style={{
                        ...row,
                        ...border(dim.radiusMd),
                        borderColor: c().line,
                        backgroundColor: c().subToolbarBg,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        gap: 10,
                      }}
                    >
                      <Icon name="folder" size={14} color={c().ink3} />
                      <Text
                        testID="worktreeDetailPath"
                        style={{ ...fill, ...textToken("body", c().ink), userSelect: "text", numberOfLines: 2 }}
                      >
                        {wt().path}
                      </Text>
                      <Btn
                        id="copyWorktreePath"
                        icon={pathCopy.copied() ? "check" : "copy"}
                        label={pathCopy.copied() ? "已复制" : "复制"}
                        color={pathCopy.copied() ? c().addInk : undefined}
                        framed
                        density="xs"
                        style={{ backgroundColor: c().canvas }}
                        onPress={() => {
                          void s.copy(wt().path);
                          pathCopy.mark();
                        }}
                      />
                    </View>
                  </View>

                  {/* 暂存箱摘要区（点击直达暂存箱主页面） */}
                  {s.capabilities.stash ? (
                    <View style={{ gap: 8 }}>
                      <View style={{ ...row, gap: 8 }}>
                        <Text style={{ ...fill, ...textToken("captionStrong", c().ink3) }}>
                          {`暂存箱（${s.stashState.count()}）`}
                        </Text>
                        <Btn
                          id="worktreeOpenStash"
                          accessibilityLabel="打开暂存箱"
                          density="xs"
                          size={12}
                          onPress={() => s.setTab("stash")}
                        >
                          <View style={{ ...row, gap: 3 }}>
                            <Text style={textToken("captionStrong", c().ink2)}>打开暂存箱</Text>
                            <Icon name="right" size={11} color={c().ink3} />
                          </View>
                        </Btn>
                      </View>
                      <View
                        style={{
                          ...border(dim.radiusMd),
                          borderColor: c().line,
                          backgroundColor: c().subToolbarBg,
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                        }}
                      >
                        {s.stashState.entries().length === 0 ? (
                          <View style={{ paddingVertical: 8 }}>
                            <Text style={textToken("caption", c().ink3)}>当前没有暂存记录</Text>
                          </View>
                        ) : (
                          s.stashState
                            .entries()
                            .slice(0, 3)
                            .map((entry, idx) => (
                              <FocusableRow
                                role="button"
                                focusable
                                accessibilityLabel={`${entry.reference} ${entry.message || "未命名暂存"}`}
                                onPress={() => {
                                  s.stashState.selectEntry(entry.commitId);
                                  s.setTab("stash");
                                }}
                                style={{
                                  ...row,
                                  minHeight: 34,
                                  gap: 8,
                                  paddingHorizontal: 4,
                                  borderRadius: dim.radiusSm,
                                  borderTopWidth: idx === 0 ? 0 : 1,
                                  borderColor: c().lineSoft,
                                  ...interactionTransition("hover", "background-color"),
                                }}
                                hoverStyle={{ backgroundColor: c().hover }}
                              >
                                <Text style={{ ...textToken("mono", c().ink3), flexShrink: 0 }}>
                                  {entry.reference}
                                </Text>
                                <Text style={{ ...fill, ...textToken("body", c().ink), numberOfLines: 1 }}>
                                  {entry.message || "未命名暂存"}
                                </Text>
                                <Text style={{ ...textToken("caption", c().ink3), ...tabular, flexShrink: 0 }}>
                                  {formatLocalDateTime(entry.createdAt)}
                                </Text>
                              </FocusableRow>
                            ))
                        )}
                      </View>
                    </View>
                  ) : null}
                </View>
              </Scroll>
            </View>
          );
        })()
      )}
    </View>
  );
}
