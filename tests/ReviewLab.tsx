import { mount, signal, Text, View } from "nsh";
import { setLocale } from "nsh/i18n";
import { Shell, type WorkspaceAccessory } from "../src/app/Shell";
import { mockService } from "../src/services/mock/service";
import { dim, fill, font, installTheme, palette as c, row, typeScale } from "../src/design/theme";
import { Btn, RowActionMenu } from "../src/ui/controls";

setLocale("zh-CN");
installTheme();

// 只替换数据源。复核、进度、筛选、提交、历史与正式窗口使用同一套组件和状态。
mount(() => {
  const service = mockService();
  const read = service.fileDiff;
  const pause = signal(false);
  const fail = signal(false);
  const truncate = signal(false);
  const resume = signal<(() => void) | undefined>(undefined);
  service.fileDiff = async (...args) => {
    const result = await read(...args);
    if (!truncate() || !result.ok || result.value.kind !== "text") return result;
    return { ok: true, value: { ...result.value, truncated: true, text: result.value.text.split("\n@@ ")[0]! } };
  };
  service.fileDiffForPreview = async (id, path, comparison, full) => {
    if (pause()) {
      pause.set(false);
      await new Promise<void>((resolve) => resume.set(resolve));
      resume.set(undefined);
    }
    if (fail()) {
      fail.set(false);
      throw new Error("模拟复核失败");
    }
    return read(id, path, comparison, full);
  };
  const lab: WorkspaceAccessory = (s) => {
    if (s.tab() === "overview") queueMicrotask(() => s.setTab("changes"));
    return (
    <View style={{ ...row, backgroundColor: c().surface, paddingHorizontal: dim.pad, paddingVertical: 3, gap: 8 }}>
      <Text style={{ ...font(typeScale.sm, c().warnInk), fontWeight: 600 }}>模拟仓库 · 不写入磁盘</Text>
      <View style={fill} />
      <If when={!!resume()}>
        <Btn id="resumeReview" label="返回延迟结果" onPress={() => resume()?.()} />
      </If>
      <RowActionMenu id="simulate" accessibilityLabel="模拟响应" items={[
        { id: "slowReview", label: "暂停下一次复核", checked: pause(), onSelect: () => pause.set(!pause()) },
        { id: "failReview", label: "下次复核失败", checked: fail(), onSelect: () => fail.set(!fail()) },
        { id: "partialReview", label: "模拟截断并刷新", checked: truncate(), onSelect: () => {
          truncate.set(!truncate());
          void s.refresh();
        } },
        { id: "externalChange", label: "模拟当前文件被外部修改", disabled: !s.activeOverviewFile(), onSelect: () => {
          const file = s.activeOverviewFile();
          if (file) s.review.invalidate({
            worktreeId: s.settledRepo(), worktreeChanged: true, gitStateChanged: false, gitRefsChanged: false,
            rescan: false, pathsOverflow: false, hasDirEvent: false, touchedPaths: [file.path], degradedReason: null,
          });
        } },
      ]} />
    </View>
    );
  };
  return <Shell service={service} accessory={lab} />;
});
