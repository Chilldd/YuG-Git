import { formatLocalDateTime } from "../contracts/history";
import { DialogSurface, dialogAnimation, feedback } from "../ui/motion";
import { computed, signal, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { hasTextPatch } from "../contracts/diff";
import { splitGitPath, stashFileKey } from "../contracts/git";
import type { State } from "../app/state";
import { border, dim, fill, font, monoFont, palette as c, row, tabular } from "../design/theme";
import {
  Badge,
  Banner,
  Btn,
  Check,
  CodeDiffView,
  EmptyState,
  FocusableRow,
  Icon,
  SectionHeading,
  Skeleton,
  StatusCodeMark,
  TextField,
} from "../ui/controls";

export function StashDialog(props: { s: State }) {
  const s = props.s;
  const st = s.stashState;
  const message = signal("");
  const includeUntracked = signal(true);

  const detailError = computed(() => {
    const res = st.detail();
    return res && !res.ok ? res.error : undefined;
  });

  const diffError = computed(() => {
    const res = st.fileDiff();
    return res && !res.ok ? res.error : undefined;
  });

  const patchContent = computed(() => {
    const res = st.fileDiff();
    return res?.ok && hasTextPatch(res.value) ? res.value : undefined;
  });

  const nonTextContent = computed(() => {
    const res = st.fileDiff();
    return res?.ok && !hasTextPatch(res.value) ? res.value : undefined;
  });

  function create() {
    if (st.blocked()) return;
    void st.create(message(), includeUntracked()).then((ok) => {
      if (ok) message.set("");
    });
  }

  return (
    <Dialog
      role="dialog"
      backdropStyle={{ backgroundColor: c().scrim }}
      open={st.open()}
      onOpenChange={(e) => {
        if (!e.open) st.closeDialog();
      }}
      animation={dialogAnimation()}
      style={{ margin: "auto", backgroundColor: "transparent" }}
    >
      <DialogSurface
        open={st.open()}
        style={{
          width: 820,
          height: 560,
          padding: 0,
          gap: 0,
        }}
      >
        <View testID="stashDialog" style={fill}>
          {/* 顶部标题栏 */}
          <View
            style={{
              ...row,
              height: 46,
              paddingHorizontal: 16,
              gap: 8,
              borderBottomWidth: 1,
              borderColor: c().line,
              backgroundColor: c().chrome,
            }}
          >
            <Icon name="stash" size={14} color={c().ink} />
            <SectionHeading level={2} style={{ ...font(14, c().ink), fontWeight: 600 }}>暂存箱</SectionHeading>
            <Badge label={String(st.count())} mono />
            <View style={fill} />
            <Btn
              id="refreshStashes"
              icon="refresh"
              tip="刷新暂存列表"
              busy={st.loading()}
              disabled={st.loading() || (st.busy() || st.blocked())}
              density="sm"
              style={{ width: 26, paddingHorizontal: 0 }}
              onPress={() => void st.refreshList(false)}
            />
            <Btn
              id="closeStashDialog"
              icon="close"
              tip="关闭暂存箱"
              density="sm"
              style={{ width: 26, paddingHorizontal: 0 }}
              onPress={st.closeDialog}
            />
          </View>

          {/* 创建区 */}
          <View
            style={{
              ...row,
              paddingHorizontal: 16,
              paddingVertical: 10,
              gap: 10,
              borderBottomWidth: 1,
              borderColor: c().line,
              backgroundColor: c().canvas,
            }}
          >
            <View style={fill}>
              <TextField
                id="stashMessageInput"
                accessibilityLabel="暂存说明"
                value={message}
                hint="暂存说明（可选）"
                disabled={(st.busy() || st.blocked())}
                submit={create}
              />
            </View>
            <View style={{ ...row, gap: 6, flexShrink: 0 }}>
              <Check
                label="包含未跟踪文件"
                on={includeUntracked()}
                disabled={(st.busy() || st.blocked())}
                toggle={() => includeUntracked.set(!includeUntracked())}
              />
              <Text style={{ ...font(12, c().ink2), numberOfLines: 1 }}>包含未跟踪文件</Text>
            </View>
            <Btn
              id="createStashBtn"
              main
              label={st.busy() ? "处理中…" : "暂存当前改动"}
              density="lg"
              disabled={(st.busy() || st.blocked())}
              onPress={create}
            />
          </View>

          {/* 操作反馈条 */}
          {st.feedback() ? (
            <Banner tone={st.feedback()!.tone} reveal style={{ gap: 4 }}>
              <View style={{ ...row, gap: 8 }}>
                <Text style={{ ...fill, ...font(12.5, c().ink), fontWeight: 500 }}>
                  {st.feedback()!.title}
                </Text>
                <Btn
                  label="关闭"
                  size={11.5}
                  framed
                  density="xs"
                  style={{ backgroundColor: c().surface }}
                  onPress={() => st.feedback.set(undefined)}
                />
              </View>
              {st.feedback()!.detail ? (
                <Text style={{ ...font(12, c().ink2), lineHeight: 17 }}>{st.feedback()!.detail}</Text>
              ) : null}
              {st.feedback()!.paths?.length ? (
                <Text style={{ ...monoFont(11.5, c().dangerInk), lineHeight: 17, userSelect: "text" }}>
                  {st.feedback()!.paths!.join("    ")}
                </Text>
              ) : null}
            </Banner>
          ) : null}

          {/* 删除内联二次确认条（不嵌套第二个 Dialog） */}
          {st.dropTarget() ? (
            <Banner tone="danger" reveal style={{ ...row, gap: 10 }}>
              <Text style={{ ...fill, ...font(12.5, c().dangerInk), fontWeight: 500 }}>
                确定永久删除 {st.dropTarget()!.reference}（{st.dropTarget()!.message}）吗？此操作无法撤销。
              </Text>
              <Btn
                id="confirmDropStash"
                label="确认删除"
                framed
                color={c().delInk}
                density="sm"
                disabled={(st.busy() || st.blocked())}
                style={{ backgroundColor: c().delBg, borderColor: c().delBar }}
                onPress={() => void st.confirmDrop()}
              />
              <Btn
                label="取消"
                framed
                density="sm"
                disabled={(st.busy() || st.blocked())}
                style={{ backgroundColor: c().surface }}
                onPress={st.cancelDrop}
              />
            </Banner>
          ) : null}

          {/* 主体左右双栏 */}
          <View style={{ ...fill, flexDirection: "row" }}>
            {/* 左侧 Stash 列表 */}
            <View
              style={{
                width: 288,
                backgroundColor: c().chrome,
                borderRightWidth: 1,
                borderColor: c().line,
              }}
            >
              {st.loading() && !st.entries().length ? (
                <Skeleton />
              ) : st.error() ? (
                <EmptyState
                  tone="danger"
                  label={st.error()!.reason}
                  actionLabel="重试"
                  onAction={() => void st.refreshList(false)}
                  style={fill}
                />
              ) : !st.entries().length ? (
                <EmptyState label="当前没有暂存记录" style={fill} />
              ) : (
                <Scroll style={{ ...fill, padding: 8 }} smoothWheel>
                  {st.entries().map((entry) => {
                    const active = () => st.selectedEntry()?.commitId === entry.commitId;
                    return (
                      <View
                        testID={"stashItem-" + entry.index}
                        style={{
                          padding: 10,
                          marginBottom: 4,
                          borderRadius: dim.radiusMd,
                          borderCurve: "continuous",
                          borderWidth: 1,
                          borderColor: active() ? c().accentBorder : "transparent",
                          backgroundColor: active() ? c().selected : "transparent",
                          gap: 6,
                          ...feedback("row", "background-color, border-color"),
                        }}
                        hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                      >
                        <FocusableRow
                          role="button"
                          focusable
                          selected={active()}
                          accessibilityLabel={`${entry.reference}，${entry.message || "无说明"}${entry.branch ? `，分支 ${entry.branch}` : ""}`}
                          onPress={() => st.selectEntry(entry.commitId)}
                          style={{ gap: 3, cursor: "pointer", borderRadius: dim.radiusSm }}
                        >
                          <View style={{ ...row, gap: 6, justifyContent: "space-between" }}>
                            <Text style={{ ...monoFont(11.5, c().accent), fontWeight: 600 }}>
                              {entry.reference}
                            </Text>
                            <Text style={{ ...monoFont(10.5, c().ink3), ...tabular }}>
                              {formatLocalDateTime(entry.createdAt)}
                            </Text>
                          </View>
                          <Text
                            style={{
                              ...font(12.5, active() ? c().ink : c().ink2),
                              fontWeight: active() ? 500 : 400,
                              numberOfLines: 2,
                              lineHeight: 17,
                            }}
                          >
                            {entry.message || "(无说明)"}
                          </Text>
                          {entry.branch ? (
                            <Text style={{ ...monoFont(10.5, c().ink3), numberOfLines: 1 }}>
                              分支 · {entry.branch}
                            </Text>
                          ) : null}
                        </FocusableRow>
                        <View style={{ ...row, gap: 4 }}>
                          <Btn
                            id={"applyStash-" + entry.index}
                            label="应用"
                            framed
                            density="xs"
                            disabled={(st.busy() || st.blocked())}
                            style={{ backgroundColor: c().canvas }}
                            onPress={() => void st.apply(entry)}
                          />
                          <Btn
                            id={"popStash-" + entry.index}
                            label="弹出"
                            framed
                            density="xs"
                            disabled={(st.busy() || st.blocked())}
                            style={{ backgroundColor: c().canvas }}
                            onPress={() => void st.pop(entry)}
                          />
                          <View style={fill} />
                          <Btn
                            id={"dropStash-" + entry.index}
                            label="删除"
                            color={c().delInk}
                            density="xs"
                            disabled={(st.busy() || st.blocked())}
                            onPress={() => st.requestDrop(entry)}
                          />
                        </View>
                      </View>
                    );
                  })}
                </Scroll>
              )}
            </View>

            {/* 右侧文件清单 + 统一 Diff 预览 */}
            <View style={{ ...fill, backgroundColor: c().canvas }}>
              {!st.selectedEntry() ? (
                <EmptyState label="选择左侧暂存记录以预览改动文件" style={fill} />
              ) : st.detailLoading() ? (
                <Skeleton code />
              ) : detailError() ? (
                <EmptyState
                  tone="danger"
                  label={detailError()!.reason || "暂存详情读取失败"}
                  style={fill}
                />
              ) : (
                <View style={fill}>
                  {/* 文件清单 */}
                  <View
                    style={{
                      maxHeight: 148,
                      borderBottomWidth: 1,
                      borderColor: c().line,
                      backgroundColor: c().chrome,
                    }}
                  >
                    <Scroll style={{ padding: 6 }} smoothWheel>
                      {!st.detailFiles().length ? (
                        <Text style={{ ...font(12, c().ink3), padding: 10 }}>该暂存无文件改动</Text>
                      ) : (
                        st.detailFiles().map((file) => {
                          const key = stashFileKey(file);
                          const active = () => st.selectedFile() && stashFileKey(st.selectedFile()!) === key;
                          const parts = splitGitPath(file.path);
                          return (
                            <FocusableRow
                              id={"stashFile-" + parts.name}
                              role="button"
                              focusable
                              selected={!!active()}
                              accessibilityLabel={file.originalPath ? `${file.originalPath} 重命名为 ${file.path}` : file.path}
                              onPress={() => st.selectFile(file)}
                              style={{
                                ...row,
                                height: 28,
                                paddingHorizontal: 8,
                                borderRadius: dim.radiusSm,
                                gap: 8,
                                backgroundColor: active() ? c().selected : "transparent",
                                cursor: "pointer",
                                ...feedback("row", "background-color"),
                              }}
                              hoverStyle={{ backgroundColor: active() ? c().selected : c().hover }}
                            >
                              <Text
                                style={{
                                  ...fill,
                                  ...monoFont(12, active() ? c().ink : c().ink2),
                                  fontWeight: active() ? 600 : 400,
                                  numberOfLines: 1,
                                  textOverflow: "ellipsis-middle",
                                }}
                              >
                                {file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}
                              </Text>
                              {file.source === "untracked" ? (
                                <Badge label="未跟踪" tone="add" size={10} />
                              ) : file.source === "index" ? (
                                <Badge label="暂存区" tone="accent" size={10} />
                              ) : null}
                              <StatusCodeMark
                                label={file.status}
                                tone={file.status === "A" ? "add" : file.status === "D" ? "del" : "accent"}
                              />
                            </FocusableRow>
                          );
                        })
                      )}
                    </Scroll>
                  </View>

                  {/* 统一 Diff 预览 */}
                  <View style={fill}>
                    {st.fileDiffLoading() ? (
                      <Skeleton code />
                    ) : diffError() ? (
                      <EmptyState
                        tone="danger"
                        label={diffError()?.reason || "差异读取失败"}
                        style={fill}
                      />
                    ) : nonTextContent() ? (
                      <EmptyState
                        label={nonTextContent()?.text || "无文本差异可预览"}
                        style={fill}
                      />
                    ) : patchContent() ? (
                      <View style={fill}>
                        {patchContent()?.truncated ? (
                          <Banner>
                            <Text style={font(12, c().warnInk)}>
                              差异过长，仅显示前 128 KiB 预览部分
                            </Text>
                          </Banner>
                        ) : null}
                        <CodeDiffView
                          patch={patchContent()?.text ?? ""}
                          language={st.selectedFile()?.path}
                          layout="unified"
                          softWrap={s.pref().wrap}
                        />
                      </View>
                    ) : (
                      <EmptyState label="选择文件以查看差异" style={fill} />
                    )}
                  </View>
                </View>
              )}
            </View>
          </View>
        </View>
      </DialogSurface>
    </Dialog>
  );
}
