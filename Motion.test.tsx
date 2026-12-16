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
