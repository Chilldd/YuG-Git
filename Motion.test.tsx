import { open, test, expect } from "nsh/test";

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

test("快速连续切换仓库、空工作区与改动历史页签无残影并保持最终状态一致", async () => {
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

    // 有改动与空工作区之间切换，提交面板与空态同步收敛
    await app.press("空工作区");
    await clock.runFor(300);
    expect(app.texts()).toContain("工作区干净，暂无未提交改动");
    expect(app.shows("id:submit")).toBe(false);
    await app.press("空工作区");
    await clock.runFor(300);
    expect(app.shows("id:submit")).toBe(true);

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

    await app.press("id:file-BidController.cs");
    await clock.runFor(60);
    expect(app.layout("换行")).toEqual(wrap);
    expect(app.layout("id:fileCounter")!.y).toBe(counter!.y);
    expect(app.texts()).toContain("2/6");

    await app.press("id:file-BidPdfExporter.cs");
    await clock.runFor(40);
    expect(app.texts()).toContain("3/6");
    expect(app.texts()).toContain("新增文件 · 展示完整内容");

    await app.press("id:file-TenderSubmissionService.cs");
    await clock.runFor(220);
    expect(app.texts()).toContain("1/6");
    expect(app.layout("换行")).toEqual(wrap);
    expect(app.shows("新增文件 · 展示完整内容")).toBe(false);
    expect(app.shows("修改前 · HEAD")).toBe(true);

    // 勾选和换行等无关操作不改变当前文件与序号
    await app.press("id:勾选 BidController.cs");
    await app.press("换行");
    await clock.runFor(220);
    expect(app.texts()).toContain("1/6");
    expect(app.texts()).toContain("已选 3/6");
    expect(app.shows("修改前 · HEAD")).toBe(true);
  }
});
