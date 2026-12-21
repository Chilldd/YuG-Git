import { feedback } from "../ui/motion";
import { computed, linkedSignal, Scroll, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import type { State } from "../app/state";
import { shortSha, splitCommitMessage, type GitError } from "../contracts/git";
import { border, controlSize, dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { createIncrementalGraphLayout, HistoryGraph } from "../ui/historyGraph";
import { createVirtualViewport, createVirtualWindow } from "../ui/virtualWindow";
import {
  Badge,
  Banner,
  Btn,
  EmptyState,
  FocusableRow,
  PanelHeader,
  Search,
  SectionHeading,
  Select,
  Skeleton,
  SlidingActiveBar,
  type SelectItem,
} from "../ui/controls";

export function History(props: { s: State; h: State["logState"] }) {
  const s = props.s,
    h = props.h;
  const showRaw = createDiagnosticsToggle(() => h.pageError());
  const viewport = createVirtualViewport();
  const { scrollTop, viewportHeight } = viewport;
  const graphLayout = createIncrementalGraphLayout(h.commits);
  const win = createVirtualWindow(
    () => h.commits().length,
    () => dim.row,
    scrollTop,
    viewportHeight,
  );
  const visibleCommits = computed(() => {
    const { start, end } = win();
    return h.commits().slice(start, end);
  });
  const graphWidth = computed(() => Math.max(66, 24 + graphLayout().maxLane * 16));
  const activeIndex = computed(() => {
    const current = h.current();
    return current ? h.commits().indexOf(current) : -1;
  });
  const scopeItems = computed<SelectItem[]>(() => {
    const branchNames = s.overview()?.branches.map((b) => b.name) ?? [];
    return [
      { value: "scope:currentHead", title: "当前分支" },
      { value: "scope:allBranches", title: "全部分支" },
      ...branchNames.map((name) => ({ value: `branch:${name}`, title: name, group: "本地分支" })),
    ];
  });
  const scopeValue = computed(() => {
    if (h.scope() === "allBranches") return "scope:allBranches";
    if (h.scope() === "branch" && h.branch()) return `branch:${h.branch()}`;
    return "scope:currentHead";
  });
  return (
    <View style={{ ...fill, backgroundColor: c().chrome }}>
      <PanelHeader style={{ paddingHorizontal: 14, gap: 10 }}>
        <Select
          id="historyScopeSelect"
          accessibilityLabel="历史范围"
          items={scopeItems()}
          value={scopeValue()}
          width={132}
          density="md"
          disabled={!s.capabilities.historyFilter}
          onChange={(val) => {
            if (val === "scope:allBranches") h.setScope("allBranches", null);
            else if (val.startsWith("branch:")) h.setScope("branch", val.slice("branch:".length));
            else h.setScope("currentHead", null);
          }}
        />
        <View style={{ ...fill, maxWidth: 340 }}>
          <Search value={h.query} id="historySearch" hint="搜索提交说明、作者或 SHA" accessibilityLabel="搜索提交历史" />
        </View>
      </PanelHeader>
      {h.pending() && !h.commits().length && !h.query() ? (
        <View testID="historyListSkeleton" style={fill}>
          <Skeleton log />
        </View>
      ) : (
        <Scroll
          style={{ ...fill, paddingVertical: 4 }}
          smoothWheel
          onLayout={viewport.onLayout}
          onScroll={(e) => {
            viewport.onScroll(e);
            if (h.next() != null && !h.pageError() && e.offset.y + e.size.height >= e.contentSize.height - 80) h.more();
          }}
        >
          <View style={{ flexDirection: "row", paddingHorizontal: 12 }}>
            <View style={{ width: graphWidth() }}>
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              <HistoryGraph
                layout={graphLayout()}
                start={win().start}
                end={win().end}
                activeSha={h.current()?.fullSha}
              />
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
            </View>
            <View style={fill}>
              {win().topSpacer > 0 ? <View style={{ height: win().topSpacer }} /> : null}
              {visibleCommits().map((item, offset) => {
                const index = win().start + offset;
                const active = () => h.current() === item;
                const lane = () => graphLayout().lanes[index] ?? item.lane;
                const isHead = () =>
                  !!s.overview()?.head.commit && item.fullSha === s.overview()!.head.commit;
                const refLabel = () =>
                  isHead()
                    ? ["HEAD", ...item.refs].join(" · ")
                    : item.refs.join(" · ");
                const topologyLabel = () => {
                  if (item.parents.length === 0) return "根提交";
                  if (item.parents.length > 1) {
                    return `合并提交，${item.parents.length} 个父提交（${item.parents.map((sha) => shortSha(sha)).join("、")}）`;
                  }
                  return `父提交 ${shortSha(item.parents[0])}`;
                };
                const rowLabel = () =>
                  [
                    item.subject,
                    refLabel() ? `分支 ${refLabel()}` : null,
                    `轨道 ${lane() + 1}`,
                    topologyLabel(),
                    item.author,
                    item.time,
                    item.sha,
                  ]
                    .filter(Boolean)
                    .join("，");
                return (
                  <FocusableRow
                    role="button"
                    focusable
                    selected={active()}
                    accessibilityLabel={rowLabel()}
                    onPress={() => {
                      h.sha.set(item.fullSha);
                    }}
                    style={{
                      ...row,
                      height: dim.row,
                      gap: 10,
                      paddingHorizontal: 10,
                      borderRadius: dim.radius,
                      borderCurve: "continuous",
                      backgroundColor: active() ? c().selected : "transparent",
                      cursor: "pointer",
                      ...feedback("row", "background-color"),
                    }}
                    hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                  >
                    <Text
                      style={{
                        ...fill,
                        ...font(13, active() ? c().ink : c().ink2),
                        fontWeight: active() ? 500 : 400,
                        numberOfLines: 1,
                      }}
                    >
                      {item.subject}
                    </Text>
                    {isHead() || item.refs.length ? (
                      <Badge
                        label={isHead() ? ["HEAD", ...item.refs].join(" · ") : item.refs.join("  ")}
                        tone={isHead() ? "accent" : "neutral"}
                        mono
                        bordered
                        size={10.5}
                        style={{
                          maxWidth: 156,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          ...(isHead() ? {} : { backgroundColor: "transparent", borderColor: c().line }),
                        }}
                      />
                    ) : null}
                    <Text style={{ ...font(12, c().ink3), width: 58, numberOfLines: 1 }}>{item.author}</Text>
                    <Text style={{ ...font(11.5, c().ink3), ...tabular, width: 76, textAlign: "right" }}>
                      {item.time}
                    </Text>
                    <Text style={{ ...monoFont(11.5, c().ink3), width: 56, textAlign: "right" }}>{item.sha}</Text>
                  </FocusableRow>
                );
              })}
              {win().bottomSpacer > 0 ? <View style={{ height: win().bottomSpacer }} /> : null}
              {!h.commits().length && !h.pending() && !h.pageError() ? (
                <EmptyState
                  label={h.query() ? "没有匹配的提交" : "暂无提交"}
                  actionLabel={h.query() ? "重置筛选" : undefined}
                  onAction={h.query() ? () => h.query.set("") : undefined}
                  style={{ padding: 28 }}
                />
              ) : null}
              <SlidingActiveBar index={activeIndex()} row={{ height: dim.row }} inset={8} left={0} />
            </View>
          </View>
          {h.pending() ? (
            <Text role="status" accessibilityLiveRegion="polite" style={{ ...font(12, c().ink3), padding: 12 }}>
              正在读取历史…
            </Text>
          ) : null}
          {h.pageError() ? (
            <Banner tone="danger" style={{ gap: 6 }}>
              <View style={{ ...row, gap: 10 }}>
                <View style={{ ...fill, gap: 2 }}>
                  <Text style={{ ...font(12.5, c().dangerInk), fontWeight: 500 }}>
                    {h.pageError()!.reason}
                  </Text>
                  {h.pageError()!.nextStep ? (
                    <Text style={{ ...font(12, c().ink2), lineHeight: 17 }}>
                      {h.pageError()!.nextStep}
                    </Text>
                  ) : null}
                </View>
                {h.pageError()!.diagnostics ? (
                  <Btn
                    id="toggleHistoryDiagnostics"
                    label={showRaw() ? "收起原始输出" : "查看原始输出"}
                    size={12}
                    framed
                    density="sm" style={{ backgroundColor: c().surface }}
                    onPress={() => showRaw.set(!showRaw())}
                  />
                ) : null}
                <Btn
                  id="retryHistory"
                  label="重试加载历史"
                  size={12}
                  framed
                  density="sm" style={{ backgroundColor: c().surface }}
                  onPress={h.more}
                />
              </View>
              <DiagnosticsBox open={showRaw()} text={h.pageError()!.diagnostics} />
            </Banner>
          ) : null}
          {!h.pending() && !h.pageError() && h.scanTruncated() ? (
            <Text
              testID="historyScanTruncated"
              role="status"
              accessibilityLiveRegion="polite"
              style={{ ...font(11.5, c().ink3), paddingHorizontal: 14, paddingVertical: 8 }}
            >
              已达到 50,000 条提交扫描上限，请缩小搜索范围或按分支筛选
            </Text>
          ) : null}
          {!h.pending() && !h.pageError() && h.next() != null ? (
            <Btn label="加载更多提交" onPress={h.more} />
          ) : null}
        </Scroll>
      )}
    </View>
  );
}

export function SidebarCommitCard(props: { s: State }) {
  const h = props.s.logState;
  const fullMessage = computed(() => {
    const current = h.current();
    if (!current) return "";
    const detailInfo = h.info();
    if (detailInfo && detailInfo.commit.id === current.fullSha) {
      return detailInfo.commit.message;
    }
    return h.currentSummary()?.message ?? current.subject;
  });
  const message = computed(() => splitCommitMessage(fullMessage()));
  return (
    <View>
      {h.current() ? (
        <View
          testID="historyCommitCard"
          style={{
            paddingHorizontal: dim.barInset,
            paddingTop: 11,
            paddingBottom: 11,
            gap: 8,
            backgroundColor: c().chrome,
            borderTopWidth: 1,
            borderColor: c().line,
          }}
        >
          <Scroll style={{ maxHeight: 140 }} smoothWheel>
            <FocusableRow
              role="button"
              focusable
              tooltip="点击复制提交说明"
              onPress={() => void props.s.copy(fullMessage())}
              style={{
                gap: 5,
                paddingVertical: 2,
                borderRadius: dim.radiusSm,
                borderCurve: "continuous",
                cursor: "pointer",
                ...feedback("row", "background-color"),
              }}
              hoverStyle={{ backgroundColor: c().hover }}
            >
              <Text style={{ ...font(13.5, c().ink), fontWeight: 600, lineHeight: 19 }}>
                {message().subject || "(无提交说明)"}
              </Text>
              {message().body ? <Text style={{ ...font(12, c().ink2), lineHeight: 18 }}>{message().body}</Text> : null}
            </FocusableRow>
          </Scroll>
          <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
            <View style={{ ...row, ...fill, gap: 5 }}>
              <Text style={{ ...font(11.5, c().ink2), fontWeight: 500, numberOfLines: 1, flexShrink: 1 }}>
                {h.current()!.author}
              </Text>
              <Text style={font(11, c().ink3)}>·</Text>
              <Text style={{ ...monoFont(11, c().ink3), numberOfLines: 1 }}>
                {h.current()!.date}
              </Text>
            </View>
            <Btn
              id="copyCommitSha"
              accessibilityLabel={"复制提交 " + h.current()!.sha}
              tip="复制完整提交 SHA"
              density="xs"
              style={{
                paddingHorizontal: 5,
                flexShrink: 0,
              }}
              onPress={() => void props.s.copy(h.current()!.fullSha)}
            >
              <Text style={{ ...monoFont(11, c().ink3), fontWeight: 400, numberOfLines: 1 }}>
                {h.current()!.sha}
              </Text>
            </Btn>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function SidebarHistoryDetailError(props: { s: State; error: GitError; footer?: JSX.Element | null }) {
  const h = props.s.logState;
  return (
    <View style={fill}>
      <PanelHeader style={{ paddingHorizontal: dim.barInset, gap: 8 }}>
        <SectionHeading level={2} style={{ ...font(12.5, c().ink2), lineHeight: 16, fontWeight: 500, numberOfLines: 1 }}>
          改动文件
        </SectionHeading>
      </PanelHeader>
      <EmptyState
        testID="sidebarHistoryDetailError"
        tone="danger"
        divider={false}
        label="提交文件读取失败"
        style={{ ...fill, paddingHorizontal: 20 }}
        actionId="retrySidebarHistoryDetail"
        actionLabel="重试读取"
        onAction={h.retryDetail}
      >
        <Text style={{ ...font(12, c().ink2), lineHeight: 17, textAlign: "center" }}>
          {props.error.reason}
        </Text>
      </EmptyState>
      {props.footer ?? null}
    </View>
  );
}
