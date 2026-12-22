import { open, test, expect } from "nsh/test";

test("慢速切换文件时保留上一份代码和表头，迟到的差异不会覆盖当前选择", async () => {
  const app = await open("./WorkspaceHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
    storage: { __workspace_scenario: "nestedTree" },
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(450);
  expect(app.texts()).toContain("new package.json");
  const toolbar = app.layout("换行");
  await app.press("id:overviewFile-src/features/Files.tsx");
  await clock.runFor(100);
  expect(app.texts()).not.toContain("正在读取差异…");
  await clock.runFor(60);
  expect(app.texts()).toContain("new package.json");
  expect(app.texts()).toContain("正在读取差异…");
  expect(app.layout("换行")).toEqual(toolbar);
  await expect(app.press("id:discardFile")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await clock.runFor(160);
  expect(app.texts()).toContain("new src/features/Files.tsx");
  expect(app.texts()).not.toContain("正在读取差异…");
  expect(app.layout("换行")).toEqual(toolbar);

  await app.press("id:overviewFile-package.json");
  await clock.runFor(40);
  await app.press("id:overviewFile-src/features/Files.tsx");
  await clock.runFor(160);
  await app.press("id:overviewFile-src/app/Shell.tsx");
  await clock.runFor(400);
  expect(app.texts()).toContain("new src/app/Shell.tsx");
  expect(app.texts()).not.toContain("new src/features/Files.tsx");
  expect(app.texts()).not.toContain("正在读取差异…");

  await app.press("id:tabHistory");
  await clock.runFor(400);
  await app.press("id:file-Files.tsx");
  await clock.runFor(160);
  expect(app.texts()).toContain("new package.json");
  expect(app.texts()).toContain("正在读取差异…");
  await clock.runFor(180);
  expect(app.texts()).toContain("new src/features/Files.tsx");
  expect(app.texts()).not.toContain("正在读取差异…");
});

test("展开上下文后连续切换文件，分隔行跟随当前补丁", async () => {
  const app = await open("./MockApp.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(400);
  const collapsed = "@@ -84,4 +86,5 @@ public sealed class TenderSubmissionService";
  const expanded = "@@ -80,8 +82,9 @@ public sealed class TenderSubmissionService";
  const controller = "@@ -22,6 +22,11 @@ public class BidController : ControllerBase";
  expect(app.texts()).toContain(collapsed);
  await app.press("id:toggleFullContext");
  await clock.runFor(40);
  expect(app.texts()).toContain(expanded);
  expect(app.texts()).not.toContain(collapsed);
  await app.press("id:overviewFile-src/WebApi/Controllers/BidController.cs");
  await clock.runFor(40);
  expect(app.texts()).toContain(controller);
  expect(app.texts()).not.toContain(expanded);
  await app.press("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  await clock.runFor(200);
  expect(app.texts()).toContain(expanded);
  expect(app.texts()).not.toContain(collapsed);
  expect(app.texts()).not.toContain(controller);
});

test("过渡期间连续切换布局和提交，只展示最后选择的内容", async () => {
  const app = await open("./MockApp.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(400);
  async function switchTo(label: string) {
    await app.press(label);
    await clock.runFor(60);
  }
  await switchTo("统一");
  expect(app.shows("修改前 · HEAD")).toBe(false);
  await switchTo("并排");
  expect(app.shows("修改前 · HEAD")).toBe(true);
  await switchTo("历史");
  await clock.runFor(500);
  const sql = "初始化 Tender_2 阶段迭代配置与数据库迁移脚本";
  const pdf = "合并 feat/export-pdf：新增标段汇总 PDF 导出能力";
  await switchTo(sql);
  await switchTo(pdf);
  await switchTo(sql);
  expect(app.shows("id:file-PdfTemplateBuilder.cs")).toBe(false);
  expect(app.shows("id:file-20261211_InitTender2.sql")).toBe(true);
  await switchTo(pdf);
  for (const ms of [30, 300]) {
    await clock.runFor(ms);
    expect(app.shows("id:file-20261211_InitTender2.sql")).toBe(false);
    expect(app.shows("id:file-PdfTemplateBuilder.cs")).toBe(true);
    expect(app.texts()).toContain("src/Infrastructure/Export/PdfTemplateBuilder.cs");
  }
});

test("快速连续切换仓库与改动历史页签无残影并保持最终状态一致", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./MockApp.tsx", {
      clock: {},
      platform: "windows",
      width: 1280,
      height: 800,
      reducedMotion,
    });
    const clock = app.clock!;
    clock.pause();
    await clock.runFor(400);
    expect(app.texts()).toContain("yug-tender · Tender_2");

    // 连续切换仓库期间，旧工作区内容保持完整不提前闪空
    await app.press("id:repoTab-yug-admin");
    await clock.runFor(40);
    await app.press("id:repoTab-yug-git");
    await clock.runFor(40);
    await app.press("id:repoTab-yug-admin");
    await clock.runFor(500);
    expect(app.texts()).toContain("yug-admin · Tender_2");
    expect(app.texts()).not.toContain("yug-git · Tender_2");

    // 改动与历史页签快速往返切换后最终停留页签正确
    await app.press("id:tabHistory");
    await clock.runFor(60);
    await app.press("id:tabChanges");
    await clock.runFor(60);
    await app.press("id:tabHistory");
    await clock.runFor(350);
    expect(app.shows("id:log")).toBe(true);
    expect(app.shows("id:submit")).toBe(false);
    await app.press("id:tabChanges");
    await clock.runFor(350);
    expect(app.shows("id:log")).toBe(false);
    expect(app.shows("id:submit")).toBe(true);
  }
});

test("上下切文件时表头保持固定，遵循 reduceMotion 且无关操作不影响当前视图", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./MockApp.tsx", {
      clock: {},
      platform: "windows",
      width: 1280,
      height: 800,
      reducedMotion,
    });
    const clock = app.clock!;
    clock.pause();
    await clock.runFor(400);
    expect(app.texts()).toContain("1/6");
    const wrap = app.layout("换行");
    const counter = app.layout("id:fileCounter");
    expect(wrap).not.toBeNull();
    expect(counter).not.toBeNull();

    await app.press("id:overviewFile-src/WebApi/Controllers/BidController.cs");
    await clock.runFor(60);
    expect(app.layout("换行")).toEqual(wrap);
    expect(app.layout("id:fileCounter")!.y).toBe(counter!.y);
    expect(app.texts()).toContain("2/6");

    await app.press("id:overviewFile-src/Infrastructure/Export/BidPdfExporter.cs");
    await clock.runFor(40);
    expect(app.texts()).toContain("3/6");
    expect(app.texts()).toContain("新增文件 · 展示完整内容");

    await app.press("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
    await clock.runFor(220);
    expect(app.texts()).toContain("1/6");
    expect(app.layout("换行")).toEqual(wrap);
    expect(app.shows("新增文件 · 展示完整内容")).toBe(false);
    expect(app.shows("修改前 · HEAD")).toBe(true);

    // 勾选和换行等无关操作不改变当前文件与序号
    await app.press("勾选 src/WebApi/Controllers/BidController.cs");
    await app.press("换行");
    await clock.runFor(220);
    expect(app.texts()).toContain("1/6");
    expect(app.texts()).toContain("已选 1/6");
    expect(app.shows("修改前 · HEAD")).toBe(true);
  }
});

test("折叠区域、弹层与确认对话框在开关动画期间快速往返保持状态一致", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./MockApp.tsx", {
      clock: {},
      platform: "windows",
      width: 1280,
      height: 800,
      reducedMotion,
    });
    const clock = app.clock!;
    clock.pause();
    await clock.runFor(400);

    // 搜索栏连续展开/收起/再展开后可正常输入过滤
    await app.press("id:按文件名过滤");
    await clock.runFor(50);
    await app.press("id:按文件名过滤");
    await clock.runFor(50);
    await app.press("id:按文件名过滤");
    await clock.runFor(300);
    expect(app.shows("id:filter")).toBe(true);
    await app.press("id:按文件名过滤");
    await clock.runFor(350);
    expect(app.shows("id:filter")).toBe(false);

    // 撤销二次确认折叠横幅展开与取消，切空工作区不抛异常
    await app.press("id:discardFile");
    await clock.runFor(250);
    expect(app.shows("id:confirmDiscard")).toBe(true);
    await app.press("取消");
    await clock.runFor(350);
    expect(app.shows("id:confirmDiscard")).toBe(false);

    // 分支弹层与新建分支折叠表单快速开关
    await app.press("id:branch");
    await clock.runFor(250);
    await app.press("id:新建分支");
    await clock.runFor(250);
    expect(app.shows("id:newBranch")).toBe(true);
    await app.press("id:branch");
    await clock.runFor(300);
    expect(app.shows("id:newBranch")).toBe(false);

    // 提交预览弹层开关无残影
    await app.press("id:更多提交方式");
    await clock.runFor(250);
    await app.press("追加到上次提交 (Amend)");
    await clock.runFor(200);
    await app.type("id:message", "追加说明");
    await app.press("id:submit");
    await clock.runFor(250);
    expect(app.shows("id:commitPreview")).toBe(true);
    await app.press("取消");
    await clock.runFor(250);
    expect(app.shows("id:commitPreview")).toBe(false);

    // 文件行操作菜单与历史范围下拉框开合动画期间保持可操作与最终状态一致
    await app.press("id:overviewFileMenu-src/Application/Services/TenderSubmissionService.cs");
    await clock.runFor(220);
    expect(app.shows("复制路径")).toBe(true);
    await app.press("复制路径");
    await clock.runFor(200);
    expect(app.shows("复制路径")).toBe(false);

    await app.press("id:tabHistory");
    await clock.runFor(350);
    await app.press("id:historyScopeSelect");
    await clock.runFor(220);
    await app.press("全部分支");
    await clock.runFor(250);
    expect(app.texts()).toContain("全部分支");
  }
});
