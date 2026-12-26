import { open, test } from "nsh/test";

// 录制用。每一步都由目标状态驱动，使用真实控件和模拟 Git 服务。
test("模拟仓库的完整审阅与提交流程", async () => {
  const app = await open("../tests/ReviewLab.tsx", {
    width: 1280, height: 800, platform: "linux", colorScheme: "dark", reducedMotion: false,
  });
  const file = "id:overviewFile-";
  await app.waitFor("已审阅 0/6");
  for (const path of [
    "src/WebApi/Controllers/BidController.cs",
    "src/Infrastructure/Export/BidPdfExporter.cs",
    "src/Application/Services/TenderSubmissionService.cs",
  ]) {
    await app.press(file + path);
    await app.waitUntil(() => !!app.accessibility(file + path)?.selected);
  }
  await app.press("统一");
  await app.press("换行");
  await app.press("id:toggleFullContext");
  await app.waitFor("默认上下文");
  await app.scroll("id:diffViewport", 240);
  await app.press("id:diffNextHunk");
  await app.press("id:diffPrevHunk");
  await app.press("并排");
  await app.press("id:toggleFullContext");
  await app.waitFor("完整上下文");
  await app.press("id:reviewFile");
  await app.waitFor("已审阅 1/6");
  await app.press("id:simulate");
  await app.press("id:externalChange");
  await app.waitFor("待复核");
  for (let n = 1; n <= 6; n++) {
    if (n > 1) await app.press("id:nextUnreviewedFile");
    await app.waitUntil(() => app.shows("id:reviewFile") && !app.accessibility("id:reviewFile")?.disabled);
    await app.press("id:reviewFile");
    await app.waitFor("已审阅 " + n + "/6");
  }
  await app.press("id:全选");
  await app.waitFor("已选 6/6");
  await app.type("id:message", "调整提交校验");
  await app.press("id:submit");
  await app.waitFor("id:confirmCommit");
  await app.press("id:confirmCommit");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已提交") && line.includes("内容一致")));
  await app.press("id:tabHistory");
  await app.waitFor("调整提交校验");
  await app.waitFor("id:historyCommitCard");
}, 90_000); // 整段演示含 6 次逐文件复核、一次重审和提交预览。
