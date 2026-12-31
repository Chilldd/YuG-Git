import { computed, signal, Scroll, Text, View, windowSize, type JSX } from "nsh";
import { formatHeadSummary, shortSha, type Commit, type OngoingOperation } from "../contracts/git";
import {
  border,
  dim,
  fill,
  palette as c,
  row,
  scalePx,
  tabular,
  textScale,
  textToken,
  typeScale,
} from "../design/theme";
import {
  AheadBehindBadge,
  Badge,
  Btn,
  createCopyFeedback,
  FocusableRow,
  Icon,
  PageHeader,
  SectionHeading,
  SkeletonBlock,
  SkeletonDecorative,
  SkeletonLine,
  SkeletonPulse,
} from "../ui/controls";
import type { IconName } from "../ui/icons";
import { Collapse, delayedLoading, FadeLabel, interactionTransition, rotateStyle } from "../ui/motion";
import type { State } from "../app/state";

interface AttentionItem {
  key: string;
  tone: "danger" | "warn" | "info";
  icon: IconName;
  title: string;
  statusLabel: string;
  meta: string;
  description: string;
  primaryAction?: { id: string; label: string; onPress: () => void; danger?: boolean };
  secondaryAction?: { id: string; label: string; onPress: () => void };
}

const operationNames: Record<OngoingOperation, string> = {
  merge: "合并 (Merge)",
  rebase: "变基 (Rebase)",
  cherryPick: "挑选提交 (Cherry-pick)",
  revert: "回退提交 (Revert)",
};

function authorInitial(author: string): string {
  const trimmed = author.trim();
  if (!trimmed) return "?";
  const first = Array.from(trimmed)[0] ?? "?";
  return /[a-z]/.test(first) ? first.toUpperCase() : first;
}

function AttentionRow(p: { item: AttentionItem; expanded: boolean; onToggle: () => void }) {
  const item = () => p.item;
  const iconBg = () =>
    item().tone === "danger"
      ? c().dangerBg
      : item().tone === "warn"
        ? c().warnBg
        : c().selected;
  const iconColor = () =>
    item().tone === "danger"
      ? c().dangerInk
      : item().tone === "warn"
        ? c().warnInk
        : c().ink;
  const statusColor = () =>
    item().tone === "danger"
      ? c().dangerInk
      : item().tone === "warn"
        ? c().warnInk
        : c().ink2;

  return (
    <View
      testID={`overviewAttention-${item().key}`}
      style={{
        ...border(dim.radiusMd),
        borderColor: c().cardBorder,
        backgroundColor: c().cardBg,
        overflow: "hidden",
      }}
    >
      <FocusableRow
        id={`overviewToggle-${item().key}`}
        role="button"
        focusable
        accessibilityLabel={`${item().title}，${item().statusLabel}`}
        accessibilityState={{ expanded: p.expanded }}
        onPress={p.onToggle}
        style={{
          ...row,
          minHeight: scalePx(44),
          paddingHorizontal: 12,
          paddingVertical: 8,
          gap: 10,
          ...interactionTransition("hover", "background-color"),
        }}
        hoverStyle={{ backgroundColor: c().hover }}
      >
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: 12,
            backgroundColor: iconBg(),
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Icon name={item().icon} size={13} color={iconColor()} />
        </View>
        <Text
          style={{
            ...textToken("fileTitle", c().ink),
            fontWeight: 600,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {item().title}
        </Text>
        <Text
          style={{
            ...textToken("captionStrong", statusColor()),
            numberOfLines: 1,
            flexShrink: 0,
          }}
        >
          {item().statusLabel}
        </Text>
        <View style={fill} />
        <Text
          style={{
            ...textToken("caption", c().ink3),
            ...tabular,
            numberOfLines: 1,
            flexShrink: 0,
          }}
        >
          {item().meta}
        </Text>
        <View style={{ width: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <View style={rotateStyle(p.expanded, 90)}>
            <Icon name="right" size={12} color={c().ink3} />
          </View>
        </View>
      </FocusableRow>
      <Collapse open={p.expanded}>
        <View
          style={{
            borderTopWidth: 1,
            borderColor: c().lineSoft,
            paddingTop: 12,
            paddingBottom: 12,
            paddingLeft: 46,
            paddingRight: 14,
            gap: 12,
          }}
        >
          <Text style={{ ...textToken("caption", c().ink2), maxWidth: 620 }}>
            {item().description}
          </Text>
          <View style={{ ...row, gap: 8, flexWrap: "wrap" }}>
            {item().primaryAction ? (
              <Btn
                id={item().primaryAction!.id}
                label={item().primaryAction!.label}
                main={!item().primaryAction!.danger}
                danger={item().primaryAction!.danger}
                density="sm"
                onPress={item().primaryAction!.onPress}
              />
            ) : null}
            {item().secondaryAction ? (
              <Btn
                id={item().secondaryAction!.id}
                label={item().secondaryAction!.label}
                framed
                density="sm"
                onPress={item().secondaryAction!.onPress}
              />
            ) : null}
          </View>
        </View>
      </Collapse>
    </View>
  );
}

function RecentCommitRow(p: {
  commit: Commit;
  isHead: boolean;
  onOpen: () => void;
}) {
  const cmt = p.commit;
  const visibleRefs = cmt.refs.slice(0, 2);
  return (
    <FocusableRow
      id={`recentCommit-${cmt.sha}`}
      role="button"
      focusable
      accessibilityLabel={`${cmt.subject}，${cmt.author}，${cmt.sha}`}
      onPress={p.onOpen}
      style={{
        ...row,
        height: scalePx(38),
        paddingHorizontal: 8,
        gap: 10,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={{ backgroundColor: c().hover }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: c().avatarBg,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <Text style={{ ...textToken("shortcut", c().avatarInk), fontSize: 10, fontWeight: 600 }}>
          {authorInitial(cmt.author)}
        </Text>
      </View>
      <View style={{ ...row, ...fill, gap: 6, minWidth: 0 }}>
        {p.isHead ? <Badge label="HEAD" tone="head" /> : null}
        {visibleRefs.map((refName) => (
          <Badge label={refName} tone="branch" bordered />
        ))}
        <Text
          style={{
            ...fill,
            ...textToken("fileList", c().ink),
            fontWeight: 500,
            numberOfLines: 1,
          }}
        >
          {cmt.subject || "(无提交说明)"}
        </Text>
      </View>
      <View style={{ ...row, gap: 6, flexShrink: 0 }}>
        <Text style={{ ...textToken("mono", c().ink3), fontSize: 12, numberOfLines: 1 }}>
          {cmt.sha}
        </Text>
        <Text style={{ ...textToken("caption", c().ink3), ...tabular, numberOfLines: 1 }}>
          {cmt.date || cmt.time}
        </Text>
      </View>
    </FocusableRow>
  );
}

function QuickActionRow(p: {
  id: string;
  icon: IconName;
  tileBg: string;
  title: string;
  subtitle: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <FocusableRow
      id={p.id}
      role="button"
      focusable={!p.disabled}
      disabled={p.disabled}
      accessibilityLabel={`${p.title}，${p.subtitle}`}
      onPress={p.onPress}
      style={{
        ...row,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 12,
        borderRadius: dim.radiusMd,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().cardBorder,
        backgroundColor: c().cardBg,
        opacity: p.disabled ? 0.5 : 1,
        ...interactionTransition("hover", "background-color, border-color"),
      }}
      hoverStyle={p.disabled ? undefined : { backgroundColor: c().hover, borderColor: c().lineStrong }}
    >
      <View
        style={{
          width: 28,
          height: 28,
          borderRadius: dim.radius,
          borderCurve: "continuous",
          backgroundColor: p.tileBg,
          boxShadow: c().surfaceShadow,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <Icon name={p.icon} size={14} color={c().tileIconInk} />
      </View>
      <View style={{ ...fill, gap: 1 }}>
        <Text style={{ ...textToken("fileTitle", c().ink), numberOfLines: 1 }}>{p.title}</Text>
        <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1 }}>{p.subtitle}</Text>
      </View>
      <Icon name="right" size={12} color={c().ink3} />
    </FocusableRow>
  );
}

export function Overview(props: { s: State; remoteSync: JSX.Element }) {
  const s = props.s;
  const branchCopy = createCopyFeedback();
  const expandedKey = signal<string | null>(null);
  const ov = () => s.overview();
  const head = () => ov()?.head;
  const branchName = () => formatHeadSummary(head(), !!s.repo(), s.skeleton(), !!s.workspaceError());
  const copyableBranch = () => head()?.branch ?? (head()?.commit ? shortSha(head()!.commit) : "");
  const upstreamLabel = () => {
    const h = head();
    if (!h) return "";
    if (h.kind === "detached") return "处于分离 HEAD 状态";
    if (h.kind === "unborn") return "新仓库 · 尚无提交";
    return h.upstream ? `跟踪 ${h.upstream.name}` : "尚未设置远程跟踪分支";
  };
  const ab = () => head()?.upstream?.aheadBehind ?? null;
  const wideLayout = computed(() => windowSize().width >= 1040 * textScale());

  const attentionItems = computed<AttentionItem[]>(() => {
    const currentOv = ov();
    if (!currentOv) return [];
    const items: AttentionItem[] = [];
    const conflicts = s.conflictFiles();
    if (conflicts.length > 0) {
      items.push({
        key: "conflict",
        tone: "danger",
        icon: "warn",
        title: `存在 ${conflicts.length} 个合并冲突文件`,
        statusLabel: "需解决冲突",
        meta: currentOv.operation ? operationNames[currentOv.operation] : "冲突未解决",
        description: "请先在编辑器中解决冲突标记，再回到「改动」页核对差异并刷新状态；如需放弃当前合并，可直接中止合并。",
        primaryAction: {
          id: "overviewResolveConflict",
          label: "查看冲突文件",
          onPress: () => s.selectConflict(1),
        },
        secondaryAction:
          currentOv.operation === "merge" && s.capabilities.branchWrite
            ? {
                id: "overviewAbortMerge",
                label: "中止合并",
                onPress: () => s.requestAbortMerge(),
              }
            : undefined,
      });
    } else if (currentOv.operation) {
      const opName = operationNames[currentOv.operation];
      items.push({
        key: "ongoing",
        tone: "warn",
        icon: "warn",
        title: `正在进行 ${opName}`,
        statusLabel: "只读保护中",
        meta: "操作未结束",
        description: "仓库处于未完成的 Git 流程中，提交与切分支已暂时锁定。请完成后点击刷新，或中止合并。",
        primaryAction: {
          id: "overviewRefreshOngoing",
          label: "刷新状态",
          onPress: () => void s.refresh(),
        },
        secondaryAction:
          currentOv.operation === "merge" && s.capabilities.branchWrite
            ? {
                id: "overviewAbortOngoingMerge",
                label: "中止合并",
                onPress: () => s.requestAbortMerge(),
              }
            : undefined,
      });
    }

    if (currentOv.head.kind === "detached") {
      items.push({
        key: "detached",
        tone: "warn",
        icon: "branch",
        title: `当前处于分离 HEAD（${shortSha(currentOv.head.commit)}）`,
        statusLabel: "游离状态",
        meta: "提交已锁定",
        description: "当前未指向本地分支，新提交可能不易找回。建议切换到已有分支或基于当前提交新建分支。",
        primaryAction: {
          id: "overviewSwitchBranch",
          label: "打开分支管理",
          onPress: () => s.popup.set("branches"),
        },
      });
    }

    const counts = currentOv.head.upstream?.aheadBehind;
    if (counts && counts.behind > 0) {
      items.push({
        key: "behind",
        tone: "warn",
        icon: "arrowDown",
        title: `落后 ${currentOv.head.upstream!.name}`,
        statusLabel: "待拉取",
        meta: `${counts.behind} 个远端提交`,
        description: `远端跟踪分支比本地新 ${counts.behind} 个提交。建议先执行安全快进拉取（--ff-only），保持本地与远端同步。`,
        primaryAction: s.capabilities.remoteSync
          ? {
              id: "overviewPullBtn",
              label: "拉取更新",
              onPress: () => void s.syncRemote("pull"),
            }
          : undefined,
        secondaryAction: s.capabilities.history
          ? {
              id: "overviewGoHistoryFromBehind",
              label: "查看历史",
              onPress: () => s.setTab("history"),
            }
          : undefined,
      });
    }

    if (counts && counts.ahead > 0) {
      items.push({
        key: "unpushed",
        tone: "info",
        icon: "arrowUp",
        title: `${counts.ahead} 个本地提交未推送`,
        statusLabel: "待推送",
        meta: currentOv.head.upstream!.name,
        description: `当前分支领先 ${currentOv.head.upstream!.name} 共 ${counts.ahead} 个提交。确认审阅无误后可推送至远端。`,
        primaryAction: s.capabilities.remoteSync
          ? {
              id: "overviewPushBtn",
              label: `推送到 ${currentOv.head.upstream!.name}`,
              onPress: () => s.requestPush(),
            }
          : undefined,
        secondaryAction: s.capabilities.history
          ? {
              id: "overviewInspectUnpushed",
              label: "查看提交记录",
              onPress: () => s.setTab("history"),
            }
          : undefined,
      });
    } else if (currentOv.head.kind === "branch" && !currentOv.head.upstream && currentOv.head.branch) {
      items.push({
        key: "unpublished",
        tone: "info",
        icon: "arrowUp",
        title: `分支 ${currentOv.head.branch} 尚未发布到远端`,
        statusLabel: "仅在本地",
        meta: "无上游分支",
        description: "该分支目前仅存在于本地仓库，发布后将自动关联远程跟踪分支。",
        primaryAction: s.capabilities.remoteSync
          ? {
              id: "overviewPublishBranch",
              label: "发布分支",
              onPress: () => s.requestPush(),
            }
          : undefined,
      });
    }

    return items;
  });

  const activeExpanded = computed(() => {
    const list = attentionItems();
    if (!list.length) return null;
    const picked = expandedKey();
    if (picked === "") return null;
    if (picked && list.some((item) => item.key === picked)) return picked;
    // 默认展开第一条真正需要同步或解决的待办项（若有）。
    return list[0]!.key;
  });

  const recentCommits = computed(() => s.logState.commits().slice(0, 7));
  const recentLoading = computed(() => s.logState.pending() && recentCommits().length === 0);
  const showRecentSkeleton = delayedLoading(recentLoading);

  function openCommitInHistory(commit: Commit) {
    s.logState.sha.set(commit.fullSha);
    s.setTab("history");
  }

  return (
    <View testID="overviewPage" style={{ ...fill, backgroundColor: c().contentBg }}>
      <PageHeader testID="overviewHeader">
        <View style={{ ...row, gap: 9, minWidth: 0, flexShrink: 1, ...s.headerMotion }}>
          <FadeLabel value={branchName()}>
            <SectionHeading level={1} style={{ ...textToken("bigNum", c().ink), numberOfLines: 1 }}>
              {branchName()}
            </SectionHeading>
          </FadeLabel>
          <Text style={{ ...textToken("caption", c().ink3), numberOfLines: 1, flexShrink: 1 }}>
            {upstreamLabel()}
          </Text>
          <If when={!!copyableBranch()}>
            <Btn
              id="copyOverviewBranch"
              icon={branchCopy.copied() ? "check" : "copy"}
              color={branchCopy.copied() ? c().successInk : c().ink3}
              tip={branchCopy.copied() ? "已复制分支名" : "复制当前分支名"}
              accessibilityLabel="复制当前分支名"
              density="xs"
              style={{ width: 24, height: 24, paddingHorizontal: 0 }}
              onPress={() => {
                const value = copyableBranch();
                if (!value) return;
                void s.copy(value, "分支名");
                branchCopy.mark();
              }}
            />
          </If>
          <AheadBehindBadge ahead={ab()?.ahead} behind={ab()?.behind} />
        </View>
        <View style={fill} />
        {props.remoteSync}
      </PageHeader>

      <Scroll style={{ ...fill, backgroundColor: c().contentBg }} smoothWheel>
        <View
          style={{
            paddingHorizontal: dim.pageGutter,
            paddingTop: 16,
            paddingBottom: 24,
            gap: 14,
            maxWidth: 1240,
            width: "100%",
          }}
        >
          {/* 需要你处理面板 */}
          <View
            testID="overviewAttentionPanel"
            style={{
              ...border(dim.radiusMd),
              borderColor: c().cardBorder,
              backgroundColor: c().cardSubtleBg,
              padding: 16,
              gap: 10,
            }}
          >
            <View style={{ ...row, gap: 8 }}>
              <SectionHeading level={2} style={textToken("sectionTitle", c().ink)}>
                {attentionItems().length > 0 ? `需要关注 ${attentionItems().length} 项` : "工作区状态"}
              </SectionHeading>
              <View style={fill} />
              <Text style={textToken("caption", c().ink3)}>
                {attentionItems().length > 0 ? "点击任意条目展开处理" : "全部就绪"}
              </Text>
            </View>

            <If
              when={attentionItems().length > 0}
              else={
                <View
                  testID="overviewAllReady"
                  style={{
                    ...row,
                    gap: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 11,
                    borderRadius: dim.radiusMd,
                    borderWidth: 1,
                    borderColor: c().successBorder,
                    backgroundColor: c().successBg,
                  }}
                >
                  <Icon name="check" size={13} color={c().successInk} />
                  <Text style={textToken("fileTitle", c().successInk)}>
                    工作区干净且已与远端同步，当前无需额外处理
                  </Text>
                </View>
              }
            >
              <View style={{ gap: 8 }}>
                {attentionItems().map((item) => {
                  const open = () => activeExpanded() === item.key;
                  return (
                    <AttentionRow
                      item={item}
                      expanded={open()}
                      onToggle={() => expandedKey.set(open() ? "" : item.key)}
                    />
                  );
                })}
              </View>
            </If>
          </View>

          {/* 主内容双列：左最近提交 + 右工作区快览与快捷操作 */}
          <View
            style={{
              flexDirection: wideLayout() ? "row" : "column",
              alignItems: "stretch",
              gap: 14,
            }}
          >
            {/* 最近提交卡片 */}
            <View
              testID="overviewRecentCommits"
              style={{
                flex: wideLayout() ? 1.55 : undefined,
                minWidth: 0,
                ...border(dim.radiusMd),
                borderColor: c().cardBorder,
                backgroundColor: c().cardBg,
                padding: 16,
                gap: 8,
              }}
            >
              <View style={{ ...row, gap: 8, marginBottom: 2 }}>
                <SectionHeading level={2} style={{ ...fill, ...textToken("sectionTitle", c().ink) }}>
                  最近提交
                </SectionHeading>
                <If when={s.capabilities.history}>
                  <Btn
                    id="overviewGoHistory"
                    accessibilityLabel="全部历史"
                    density="xs"
                    size={12}
                    onPress={() => s.setTab("history")}
                  >
                    <View style={{ ...row, gap: 3 }}>
                      <Text style={textToken("captionStrong", c().ink2)}>全部历史</Text>
                      <Icon name="right" size={11} color={c().ink3} />
                    </View>
                  </Btn>
                </If>
              </View>

              <If
                when={!recentLoading()}
                else={
                  <SkeletonDecorative style={{ gap: 6, paddingVertical: 4 }}>
                    <SkeletonPulse animate={showRecentSkeleton()} style={{ gap: 6 }}>
                      {[0, 1, 2, 3, 4].map((idx) => (
                        <View style={{ ...row, height: 32, gap: 10, paddingHorizontal: 4 }}>
                          <SkeletonBlock width={20} height={20} radius={10} tone="secondary" />
                          <View style={fill}>
                            <SkeletonLine fontSize={typeScale.body} role="ui" width={idx % 2 === 0 ? "68%" : "54%"} />
                          </View>
                          <SkeletonBlock width={86} height={12} tone="secondary" />
                        </View>
                      ))}
                    </SkeletonPulse>
                  </SkeletonDecorative>
                }
              >
                <If
                  when={recentCommits().length > 0}
                  else={
                    <View style={{ paddingVertical: 20, alignItems: "center" }}>
                      <Text style={textToken("caption", c().ink3)}>
                        {head()?.kind === "unborn" ? "当前仓库还没有任何提交记录" : "暂无可展示的提交记录"}
                      </Text>
                    </View>
                  }
                >
                  <View style={{ gap: 2 }}>
                    {recentCommits().map((cmt) => (
                      <RecentCommitRow
                        commit={cmt}
                        isHead={!!head()?.commit && cmt.fullSha === head()!.commit}
                        onOpen={() => openCommitInHistory(cmt)}
                      />
                    ))}
                  </View>
                </If>
              </If>
            </View>

            {/* 右侧：工作区概览与快捷操作 */}
            <View
              style={{
                flex: wideLayout() ? 1 : undefined,
                minWidth: wideLayout() ? 280 : 0,
                gap: 14,
              }}
            >
              <View
                style={{
                  ...border(dim.radiusMd),
                  borderColor: c().cardBorder,
                  backgroundColor: c().cardBg,
                  padding: 16,
                  gap: 6,
                }}
              >
                <SectionHeading level={2} style={{ ...textToken("sectionTitle", c().ink), marginBottom: 4 }}>
                  当前仓库摘要
                </SectionHeading>
                <View style={{ ...row, height: 32, borderBottomWidth: 1, borderColor: c().lineSoft }}>
                  <Text style={{ ...fill, ...textToken("body", c().ink2) }}>工作区改动</Text>
                  <Text style={{ ...textToken("captionStrong", c().ink), ...tabular }}>
                    {s.overviewFiles().length > 0 ? `${s.overviewFiles().length} 个文件` : "工作区干净"}
                  </Text>
                </View>
                <View style={{ ...row, height: 32, borderBottomWidth: 1, borderColor: c().lineSoft }}>
                  <Text style={{ ...fill, ...textToken("body", c().ink2) }}>本地分支</Text>
                  <Text style={{ ...textToken("captionStrong", c().ink), ...tabular }}>
                    {`${(ov()?.branches ?? []).length} 个`}
                  </Text>
                </View>
                <View style={{ ...row, height: 32 }}>
                  <Text style={{ ...fill, ...textToken("body", c().ink2) }}>暂存箱</Text>
                  <Text style={{ ...textToken("captionStrong", c().ink), ...tabular }}>
                    {`${s.stashState.count()} 条`}
                  </Text>
                </View>
              </View>

              <View
                style={{
                  ...border(dim.radiusMd),
                  borderColor: c().cardBorder,
                  backgroundColor: c().cardBg,
                  padding: 16,
                  gap: 8,
                }}
              >
                <SectionHeading level={2} style={{ ...textToken("sectionTitle", c().ink), marginBottom: 2 }}>
                  快捷入口
                </SectionHeading>
                <QuickActionRow
                  id="overviewQuickChanges"
                  icon="changes"
                  tileBg={c().tileChanges}
                  title="审阅代码改动"
                  subtitle={
                    s.overviewFiles().length > 0
                      ? `${s.overviewFiles().length} 个文件待查看 · 已选 ${s.chosen().length} 个`
                      : "查看工作区状态与提交面板"
                  }
                  onPress={() => s.setTab("changes")}
                />
                {s.externalToolsAvailable ? (
                  <>
                    <QuickActionRow
                      id="overviewOpenTerminal"
                      icon="terminal"
                      tileBg={c().tileTerminal}
                      title="打开终端"
                      subtitle={s.settledRepoEntry()?.path ?? "在当前仓库根目录启动终端"}
                      disabled={!!s.busy()}
                      onPress={() => void s.openExternal("terminal")}
                    />
                    <QuickActionRow
                      id="overviewOpenEditor"
                      icon="editor"
                      tileBg={c().tileEditor}
                      title="在编辑器中打开"
                      subtitle="使用已配置的编辑器打开当前仓库"
                      disabled={!!s.busy()}
                      onPress={() => void s.openExternal("editor")}
                    />
                  </>
                ) : null}
                {s.capabilities.worktreeManage ? (
                  <QuickActionRow
                    id="overviewQuickWorktrees"
                    icon="worktree"
                    tileBg={c().tileWorktree}
                    title="管理工作树"
                    subtitle="并行分支工作区创建与一键清理"
                    onPress={() => s.setTab("worktrees")}
                  />
                ) : null}
              </View>
            </View>
          </View>
        </View>
      </Scroll>
    </View>
  );
}
