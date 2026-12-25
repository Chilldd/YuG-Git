import { open, test } from "nsh/test";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Windows 实窗动画性能基准场景（通过 scripts/bench/run-motion-bench.mjs 执行）。
// 放置于 bench/ 目录，不纳入日常 headless verify 套件，保证可复现对比 A/B/C。

test("bench-1: 高频切文件与统一并排 Diff 布局切换", async () => {
  const app = await open("../tests/MockApp.tsx", {
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
  });
  await app.waitFor("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  await wait(200);

  const files = [
    "id:overviewFile-src/WebApi/Controllers/BidController.cs",
    "id:overviewFile-src/Infrastructure/Export/BidPdfExporter.cs",
    "id:overviewFile-src/Application/Services/TenderSubmissionService.cs",
    "id:overviewFile-src/WebApi/Controllers/BidController.cs",
  ];
  for (let round = 0; round < 2; round++) {
    for (const target of files) {
      await app.press(target);
      await wait(120);
    }
  }
  await app.press("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  await wait(120);
  for (let i = 0; i < 2; i++) {
    await app.press("统一");
    await wait(120);
    await app.press("并排");
    await wait(120);
  }
  await wait(300);
});

test("bench-2: 高频切页签、历史提交、仓库与弹层开关", async () => {
  const app = await open("../tests/MockApp.tsx", {
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
  });
  await app.waitFor("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  await wait(200);

  await app.press("id:tabHistory");
  await wait(180);
  await app.press("id:tabWorktrees");
  await wait(180);
  await app.press("id:tabChanges");
  await wait(180);

  await app.press("id:tabHistory");
  await app.waitFor("id:log");
  await wait(180);
  await app.press("初始化 Tender_2 阶段迭代配置与数据库迁移脚本");
  await wait(160);
  await app.press("合并 feat/export-pdf：新增标段汇总 PDF 导出能力");
  await wait(160);
  await app.press("初始化 Tender_2 阶段迭代配置与数据库迁移脚本");
  await wait(160);

  await app.press("id:tabChanges");
  await wait(180);
  for (const repoId of ["id:repoTab-yug-admin", "id:repoTab-yug-git", "id:repoTab-yug-tender"]) {
    await app.press(repoId);
    await wait(200);
  }

  await app.press("id:branch");
  await wait(200);
  await app.press("id:branch");
  await wait(160);
  await app.press("id:shortcutsTrigger");
  await wait(220);
  await app.keyboard.press("Escape");
  await wait(250);
});

test("bench-3: 改动和历史视图连续切换仓库", async () => {
  const app = await open("../tests/MockApp.tsx", {
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
  });
  await app.waitFor("id:repoTab-yug-tender");
  for (const tab of ["tabChanges", "tabHistory"]) {
    await app.press("id:" + tab);
    await app.waitFor(tab === "tabHistory" ? "id:historyCommitCard" : "id:submit");
    for (const id of ["yug-admin", "expert-extract", "yug-git", "yug-tender"]) {
      await app.press("id:repoTab-" + id);
      await wait(300);
    }
  }
  await app.waitFor("id:historyCommitCard");
});
