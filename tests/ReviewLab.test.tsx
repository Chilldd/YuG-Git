import { expect, open, test } from "nsh/test";
import { patchRanges } from "../src/ui/patchRanges";

const service = "id:overviewFile-src/Application/Services/TenderSubmissionService.cs";
const controller = "id:overviewFile-src/WebApi/Controllers/BidController.cs";

test("显式复核后更新进度，失败与外部变化保留待复核，选择文件不等于审阅", async () => {
  const app = await open("./ReviewLab.tsx", { platform: "windows", width: 1280, height: 800, reducedMotion: true });
  await app.waitFor("已审阅 0/6");
  await app.press("id:simulate");
  await app.press("id:failReview");
  await app.press("id:reviewFile");
  await app.waitFor("无法复核当前差异");
  await app.waitFor("待复核");
  await app.press("id:reviewFile");
  await app.waitFor("已审阅 1/6");
  await app.press("id:simulate");
  await app.press("id:externalChange");
  await app.waitFor("已审阅 0/6");
  await app.waitFor("待复核");
  for (let n = 1; n <= 6; n++) {
    if (n > 1) await app.press("id:nextUnreviewedFile");
    await app.waitUntil(() => !app.accessibility("id:reviewFile")?.disabled && app.shows("id:reviewFile"));
    await app.press("id:reviewFile");
    await app.waitFor("已审阅 " + n + "/6");
  }
  expect(app.accessibility("id:nextUnreviewedFile")?.disabled).toBe(true);
  expect(app.texts()).toContain("已选 0/6");
});

test("切文件后丢弃迟到的复核结果，模拟截断后需扩大预览才能确认", async () => {
  const app = await open("./ReviewLab.tsx", { platform: "windows", width: 1280, height: 800, reducedMotion: true });
  await app.waitFor("已审阅 0/6");
  await app.press("id:simulate");
  await app.press("id:slowReview");
  await app.press("id:reviewFile");
  await app.waitFor("id:resumeReview");
  await app.press(controller);
  await app.press("id:resumeReview");
  await app.waitUntil(() => app.accessibility("id:reviewFile")?.disabled === false);
  await app.press(service);
  await app.waitFor("已审阅 0/6");
  await app.press("id:simulate");
  await app.press("id:partialReview");
  await app.waitFor("无法完整确认");
  expect(app.shows("id:reviewFile")).toBe(false);
  await app.press("id:toggleLargeDiff");
  await app.waitFor("已加载扩大后的差异预览");
  await app.waitFor("id:reviewFile");
  await app.press("id:reviewFile");
  await app.waitFor("已审阅 1/6");
});

test("复制当前文件的单个差异块，不带下一块或其他文件的内容", async () => {
  const app = await open("./MockApp.tsx", { platform: "windows", width: 1280, height: 800 });
  await app.waitFor("id:overviewPage");
  await app.press("id:tabChanges");
  await app.waitFor("id:copyHunk-0");
  await app.press("id:copyHunk-0");
  await app.waitUntil(() => !!app.clipboard()?.startsWith("@@ "));
  const block = app.clipboard()!;
  expect(block.match(/^@@ /gm)?.length).toBe(1);
  await app.press(controller);
  await app.waitFor("id:copyHunk-0");
  await app.press("id:copyHunk-0");
  await app.waitUntil(() => app.clipboard() !== block);
  expect(app.clipboard()!.match(/^@@ /gm)?.length).toBe(1);
});

test("Git 范围按补丁分隔行计数，一个范围内可有多处修改", () => {
  const patch = "diff --git a/a b/a\n@@ -2,3 +2,3 @@ f\n-a\n+b\n x\n-c\n+d\n@@ -20 +20 @@\n-old\n+new\n";
  const ranges = patchRanges(patch);
  expect(ranges.length).toBe(2);
  expect(ranges.map((r) => r.line)).toEqual([2, 20]);
  expect(patch.slice(ranges[0]!.index, ranges[1]!.index)).toBe("@@ -2,3 +2,3 @@ f\n-a\n+b\n x\n-c\n+d\n");
  expect(patchRanges("@@ -0,0 +1 @@\n+value\r@@ text\n").length).toBe(1);
  expect(patchRanges("Binary files differ")).toEqual([]);
});

test("窄窗键盘复核与下一未审阅共享按钮状态，等待结果时不误跳", async () => {
  const app = await open("./ReviewLab.tsx", { platform: "windows", width: 1280, height: 800, reducedMotion: true });
  await app.waitFor("id:diffViewport");
  await app.setViewport(900, 540);
  await app.waitUntil(() => (app.layout("id:diffViewport")?.width ?? Infinity) <= 640);
  await app.waitFor("id:reviewFile");
  await app.press("id:simulate");
  await app.press("id:slowReview");
  await app.keyboard.press("Alt+r");
  await app.waitFor("id:resumeReview");
  await app.keyboard.press("Alt+n");
  await app.keyboard.press("Alt+r");
  expect(app.accessibility(service)?.selected).toBe(true);
  expect(app.shows("已审阅 0/6")).toBe(true);
  await app.press("id:resumeReview");
  await app.waitFor("已审阅 1/6");
  await app.keyboard.press("Alt+n");
  await app.waitUntil(() => app.accessibility(controller)?.selected === true);
  await app.waitUntil(() => app.accessibility("id:reviewFile")?.disabled === false);
  await app.keyboard.press("Alt+r");
  await app.waitFor("已审阅 2/6");
  await app.keyboard.press("Alt+r");
  await app.waitFor("已审阅 1/6");
  expect(app.shows("已选 0/6")).toBe(true);
});

test("复核快捷键不穿透帮助、菜单及文本输入，跳转遵守过滤", async () => {
  const app = await open("./MockApp.tsx", { platform: "windows", width: 1280, height: 800 });
  await app.waitFor("id:overviewPage");
  await app.press("id:tabChanges");
  await app.waitFor("id:reviewFile");
  async function checkBlocked() {
    await app.keyboard.press("Alt+r");
    await app.keyboard.press("Alt+n");
    expect(app.accessibility(service)?.selected).toBe(true);
    expect(app.shows("已审阅 0/6")).toBe(true);
  }
  await app.press("id:layoutTrigger");
  await app.waitFor("id:shortcutsTrigger");
  await app.press("id:shortcutsTrigger");
  await app.waitFor("跳到下一可见未审阅文件");
  await checkBlocked();
  await app.keyboard.press("Escape");
  await app.waitFor("id:shortcutsDialog", { state: "gone" });
  await app.press("id:diffHeaderOverflow");
  await app.waitFor("id:copyDiffMenuItem");
  await checkBlocked();
  await app.keyboard.press("Escape");
  await app.waitFor("id:copyDiffMenuItem", { state: "gone" });
  await app.type("id:message", "草稿");
  await checkBlocked();
  await app.press("id:按文件名过滤");
  await app.type("id:filter", "TenderSubmission");
  await app.waitFor(controller, { state: "gone" });
  await app.press(service);
  await app.keyboard.press("Alt+n");
  await app.waitUntil(() => app.accessibility("id:overviewFile-tests/Application.Tests/TenderSubmissionTests.cs")?.selected === true);
  expect(app.shows("已审阅 0/6")).toBe(true);
});
