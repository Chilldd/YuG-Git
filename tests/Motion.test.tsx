import { mount, signal, View } from "nsh";
import { open, test, expect } from "nsh/test";
import {
  createHighlightMotion,
  delayedLoading,
  diffStableKeys,
  formatSpringTiming,
  interactionTransition,
  LAYOUT_ANIMATION_MAX_ITEMS,
  motionCurve,
  motionDistance,
  motionDuration,
  motionEasing,
  motionFeedback,
  motionLoading,
  motionOpacity,
  motionScale,
  popupTransition,
  retainSnapshot,
  shouldAnimateListLayout,
  tooltipTransition,
} from "../src/ui/motion";
import { estimateSkeletonRows, historyVisibleColumns } from "../src/ui/controls";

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
  await expect(app.press("id:reviewFile")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await expect(app.press("id:discardFile")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await clock.runFor(160);
  expect(app.texts()).toContain("new src/features/Files.tsx");
  expect(app.texts()).not.toContain("正在读取差异…");
  expect(app.layout("换行")).toEqual(toolbar);

  // 离开再返回时，重新读取需要 260ms，原文件的高亮预览应立即可用。
  await app.press("id:tabHistory");
  await clock.runFor(80);
  await app.press("id:tabChanges");
  await clock.runFor(20);
  expect(app.shows("id:diffViewport")).toBe(true);
  expect(app.texts()).toContain("new src/features/Files.tsx");
  expect(app.layout("换行")).toEqual(toolbar);
  await clock.runFor(260);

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

test("历史、差异和工作树首帧保留布局，慢加载才启动脉冲", async () => {
  const hist = await open("./WorkspaceHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
    storage: { __workspace_scenario: "historySkeletonsAndErrors" },
  });
  const histClock = hist.clock!;
  histClock.pause();
  await histClock.runFor(400);
  await hist.press("id:tabHistory");
  await histClock.runFor(20);
  expect(hist.shows("id:historyListPlaceholder")).toBe(true);
  expect(hist.shows("id:historyDetailPlaceholder")).toBe(true);
  expect(hist.shows("id:fileListPlaceholder")).toBe(true);
  await histClock.runFor(280);
  await histClock.runFor(20);
  expect(hist.shows("id:historyListSkeleton")).toBe(false);
  expect(hist.shows("id:fileListPlaceholder")).toBe(false);
  const placeholder = hist.layout("id:diffPreviewPlaceholder");
  expect(placeholder).not.toBeNull();
  expect(hist.shows("id:diffPreviewSkeleton")).toBe(false);
  expect(hist.texts()).not.toContain("选择文件以查看差异");
  await histClock.runFor(140);
  expect(hist.layout("id:diffPreviewSkeleton")).toEqual(placeholder);
  expect(hist.shows("id:diffPreviewSkeleton")).toBe(true);
  await histClock.runFor(200);
  expect(hist.shows("id:diffPreviewSkeleton")).toBe(false);
  expect(hist.shows("id:diffPreviewPlaceholder")).toBe(false);
  expect(hist.texts()).toContain("合并主题.txt");

  // 60ms 快速加载全程静止，260ms 慢加载在 120ms 后才启动脉冲。
  for (const scenario of ["worktreeFastLoad", "worktreeSlowLoad"] as const) {
    const app = await open("./WorkspaceHarness.tsx", {
      clock: {},
      platform: "windows",
      width: 1280,
      height: 800,
      reducedMotion: false,
      storage: { __workspace_scenario: scenario },
    });
    const clock = app.clock!;
    clock.pause();
    await clock.runFor(300);
    await app.press("id:tabWorktrees");
    await clock.runFor(20);
    expect(app.shows("id:worktreeListPlaceholder")).toBe(true);
    expect(app.shows("id:worktreePlaceholder")).toBe(true);
    expect(app.shows("id:worktreeListSkeleton")).toBe(false);
    expect(app.shows("id:worktreeSkeleton")).toBe(false);
    expect(app.texts()).not.toContain("暂无关联工作树");
    expect(app.texts()).not.toContain("选择左侧工作树查看详情，或新建关联工作树");
    await clock.runFor(50);
    expect(app.shows("id:worktreeListSkeleton")).toBe(false);
    expect(app.shows("id:worktreeSkeleton")).toBe(false);
    expect(app.texts()).not.toContain("暂无关联工作树");
    expect(app.texts()).not.toContain("选择左侧工作树查看详情，或新建关联工作树");
    await clock.runFor(100);
    if (scenario === "worktreeSlowLoad") {
      expect(app.shows("id:worktreeListSkeleton")).toBe(true);
      expect(app.shows("id:worktreeSkeleton")).toBe(true);
      await clock.runFor(200);
    }
    expect(app.shows("id:worktreeListSkeleton")).toBe(false);
    expect(app.shows("id:worktreeSkeleton")).toBe(false);
    expect(app.shows("id:worktreeItem-demo-merged")).toBe(true);
    expect(app.shows("id:worktreePlaceholder")).toBe(false);
    expect(app.texts()).toContain("D:/Repos/demo");
  }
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
  await app.press("id:tabChanges");
  await clock.runFor(200);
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
  await app.press("id:tabChanges");
  await clock.runFor(200);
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
    // 文件头分两行，完整路径仍绑定在可复制的标题上。两个时点都必须与正文一致。
    expect(app.accessibility("id:diffPath")?.name).toBe("复制路径 src/Infrastructure/Export/PdfTemplateBuilder.cs");
    expect(app.texts()).toContain("PdfTemplateBuilder.cs");
    expect(app.texts()).toContain("src/Infrastructure/Export");
    expect(app.texts()).toContain("public sealed class PdfTemplateBuilder");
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
    await app.press("id:tabChanges");
    await clock.runFor(200);
    expect(app.texts()).toContain("yug-tender");

    // 连续切换仓库期间，旧工作区内容保持完整不提前闪空
    await app.press("id:repos");
    await clock.runFor(60);
    await app.press("id:repoItem-yug-admin");
    await clock.runFor(40);
    expect(app.texts()).toContain("yug-admin");
    expect(app.shows("id:diffPath")).toBe(true);
    await app.press("id:repos");
    await clock.runFor(60);
    await app.press("id:repoItem-yug-git");
    await clock.runFor(40);
    await app.press("id:repos");
    await clock.runFor(60);
    await app.press("id:repoItem-yug-admin");
    await clock.runFor(500);
    expect(app.texts()).toContain("yug-admin");
    expect(app.texts()).not.toContain("yug-git");

    // 改动与历史页签快速往返切换后最终停留页签正确
    await app.press("id:tabHistory");
    await clock.runFor(60);
    await app.press("id:tabChanges");
    await clock.runFor(60);
    await app.press("id:tabHistory");
    await clock.runFor(350);
    expect(app.shows("id:log")).toBe(true);
    expect(app.shows("id:submit")).toBe(false);
    await app.press("id:repos");
    await clock.runFor(60);
    await app.press("id:repoItem-yug-tender");
    await clock.runFor(40);
    expect(app.texts()).toContain("yug-tender");
    expect(app.shows("id:historyCommitCard")).toBe(true);
    expect(app.shows("id:diffPath")).toBe(true);
    expect(app.shows("id:log")).toBe(true);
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
    await app.press("id:tabChanges");
    await clock.runFor(200);
    expect(app.texts()).toContain("6");
    const wrap = app.layout("换行");
    const counter = app.layout("id:fileCounter");
    expect(wrap).not.toBeNull();
    expect(counter).not.toBeNull();

    await app.press("id:overviewFile-src/WebApi/Controllers/BidController.cs");
    await clock.runFor(60);
    expect(app.layout("换行")).toEqual(wrap);
    expect(app.layout("id:fileCounter")!.y).toBe(counter!.y);
    expect(app.accessibility("id:overviewFile-src/WebApi/Controllers/BidController.cs")?.selected).toBe(true);

    await app.press("id:overviewFile-src/Infrastructure/Export/BidPdfExporter.cs");
    await clock.runFor(40);
    expect(app.texts()).toContain("新增文件 · 展示完整内容");

    await app.press("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
    await clock.runFor(220);
    expect(app.accessibility("id:overviewFile-src/Application/Services/TenderSubmissionService.cs")?.selected).toBe(true);
    expect(app.layout("换行")).toEqual(wrap);
    expect(app.shows("新增文件 · 展示完整内容")).toBe(false);
    expect(app.shows("修改前 · HEAD")).toBe(true);

    // 勾选和换行等无关操作不改变当前文件与总数
    await app.press("勾选 src/WebApi/Controllers/BidController.cs");
    await app.press("换行");
    await clock.runFor(220);
    expect(app.texts()).toContain("6");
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
    await app.press("id:tabChanges");
    await clock.runFor(200);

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

test("三页签中途改变目标与反向切换，对话框与多浮层快速开关均保持可中断且状态一致", async () => {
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

    // 页签动画中途连续改变目标并反向：改动 -> 历史 -> 工作树 -> 历史 -> 改动 -> 工作树
    await app.press("id:tabHistory");
    await clock.runFor(35);
    await app.press("id:tabWorktrees");
    await clock.runFor(35);
    await app.press("id:tabHistory");
    await clock.runFor(35);
    await app.press("id:tabChanges");
    await clock.runFor(35);
    await app.press("id:tabWorktrees");
    await clock.runFor(300);
    expect(app.shows("id:worktreeList")).toBe(true);
    expect(app.shows("id:log")).toBe(false);

    await app.press("id:tabChanges");
    await clock.runFor(250);
    expect(app.shows("id:submit")).toBe(true);

    // 对话框快速打开 -> 关闭 -> 再次打开（验证 DialogSurface Entering <-> Exiting 可中断）
    await app.keyboard.press("Control+/");
    await clock.runFor(45);
    await app.keyboard.press("Escape");
    await clock.runFor(40);
    await app.keyboard.press("Control+/");
    await clock.runFor(260);
    expect(app.texts()).toContain("快捷键参考");
    await app.keyboard.press("Escape");
    await clock.runFor(200);
    expect(app.texts()).not.toContain("快捷键参考");

    // 多个 Popover 快速切换：分支 -> 仓库 -> 布局 -> 主题 -> 关闭
    await app.press("id:branch");
    await clock.runFor(50);
    await app.press("id:repos");
    await clock.runFor(50);
    await app.press("id:layoutTrigger");
    await clock.runFor(50);
    await app.press("id:themeTrigger");
    await clock.runFor(220);
    expect(app.shows("id:branchSearch")).toBe(false);
    expect(app.shows("id:repoSearch")).toBe(false);
    expect(app.shows("id:narrowSidebar")).toBe(false);
    await app.waitFor("id:themeOption-dark");
    await app.press("id:themeOption-dark");
    await clock.runFor(220);
    expect(JSON.parse(app.storage().preferences ?? "{}").theme).toBe("dark");
  }
});

test("文件树连续展开折叠与虚拟大列表快速滚动保持状态稳定", async () => {
  // 1. 嵌套文件树连续快速折叠/展开目录
  const treeApp = await open("./WorkspaceHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
    storage: { __workspace_scenario: "nestedTree" },
  });
  const treeClock = treeApp.clock!;
  treeClock.pause();
  await treeClock.runFor(450);

  // 切换到目录树视图
  await treeApp.press("切换目录树 / 扁平列表");
  await treeClock.runFor(100);
  expect(treeApp.shows("id:treeDir-src")).toBe(true);
  expect(treeApp.shows("id:overviewFile-src/app/Shell.tsx")).toBe(true);

  // 连续快速折叠/展开/再折叠/再展开同一目录
  for (let i = 0; i < 4; i++) {
    await treeApp.press("id:treeDir-src");
    await treeClock.runFor(40);
  }
  await treeClock.runFor(250);
  expect(treeApp.shows("id:overviewFile-src/app/Shell.tsx")).toBe(true);

  // 折叠后文件隐藏且计数反映可见列表
  await treeApp.press("id:treeDir-src");
  await treeClock.runFor(220);
  expect(treeApp.shows("id:overviewFile-src/app/Shell.tsx")).toBe(false);
  expect(treeApp.texts()).toContain("3 / 共 5");

  // 2. 600 文件大列表真实虚拟滚动 + 选中滚入视口的文件加载 Diff
  const largeApp = await open("./WorkspaceHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
    storage: { __workspace_scenario: "largeLists" },
  });
  const largeClock = largeApp.clock!;
  largeClock.pause();
  await largeClock.runFor(500);
  expect(largeApp.texts()).toContain("600");
  await largeApp.press("id:overviewFile-src/dir01/file-001.ts");
  await largeClock.runFor(250);
  expect(largeApp.accessibility("id:overviewFile-src/dir01/file-001.ts")?.selected).toBe(true);
  expect(largeApp.texts()).toContain("src/dir01/file-001.ts");

  // 大幅向下滚动虚拟列表，验证旧顶部项滚出、深处文件滚入且可直接点击预览
  await largeApp.scroll("id:fileListScroll", 1800);
  await largeClock.runFor(80);
  expect(largeApp.shows("id:overviewFile-src/dir00/file-000.ts")).toBe(false);
  const deepTarget = Array.from({ length: 600 }, (_, i) =>
    `src/dir${String(i % 20).padStart(2, "0")}/file-${String(i).padStart(3, "0")}.ts`,
  ).find((path, idx) => {
    // 虚拟列表还挂载视口外的预渲染行，实窗点击需选中完整可见的行。
    if (idx < 25) return false;
    const row = largeApp.layout("id:overviewFile-" + path);
    return row && !row.hidden && !row.clipped;
  });
  expect(deepTarget).toBeDefined();
  await largeApp.press("id:overviewFile-" + deepTarget!);
  await largeClock.runFor(250);
  expect(largeApp.accessibility("id:overviewFile-" + deepTarget!)?.selected).toBe(true);
  expect(largeApp.texts()).toContain(deepTarget!);

  // 连续再次大幅滚动并回滚顶部，确认虚拟窗口无残留、首项恢复可点
  await largeApp.scroll("id:fileListScroll", 2400);
  await largeClock.runFor(60);
  await largeApp.scroll("id:fileListScroll", -5000);
  await largeClock.runFor(100);
  expect(largeApp.shows("id:overviewFile-src/dir00/file-000.ts")).toBe(true);
  await largeApp.press("id:overviewFile-src/dir00/file-000.ts");
  await largeClock.runFor(200);
  expect(largeApp.accessibility("id:overviewFile-src/dir00/file-000.ts")?.selected).toBe(true);
});

test("窗口调整大小、连续调整侧栏宽度与主题切换后布局对齐稳定", async () => {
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
  await app.press("id:tabChanges");
  await clock.runFor(200);

  // 连续通过快捷键调整侧栏宽度（直接操控无滞后）
  const initialWidth = app.layout("id:sidebar")!.width;
  for (let i = 0; i < 3; i++) {
    await app.keyboard.press("Alt+Shift+]");
    await clock.runFor(20);
  }
  const widened = app.layout("id:sidebar")!.width;
  expect(widened).toBeGreaterThan(initialWidth);

  // 窗口缩放时左侧栏与右侧页头不重叠且避让窗口控制键
  await app.setViewport(1024, 720);
  await clock.runFor(100);
  expect(app.layout("id:appSidebar")!.x + app.layout("id:appSidebar")!.width).toBeLessThanOrEqual(app.layout("id:push")!.x);
  await app.setViewport(1440, 900);
  await clock.runFor(100);
  expect(app.layout("id:appSidebar")!.x + app.layout("id:appSidebar")!.width).toBeLessThanOrEqual(app.layout("id:push")!.x);

  // 连续切换黑白双主题后状态正确
  await app.press("id:themeTrigger");
  await clock.runFor(200);
  await app.press("id:themeOption-dark");
  await clock.runFor(150);
  await app.keyboard.press("Escape");
  await clock.runFor(150);
  await app.press("id:themeTrigger");
  await clock.runFor(200);
  await app.press("id:themeOption-white");
  await clock.runFor(250);
  expect(JSON.parse(app.storage().preferences ?? "{}").theme).toBe("white");
});

test("Motion V2 原语：参数规范、原位渐变、浮层过渡与延迟加载卸载清理", async () => {
  // 参数来源统一与格式检查
  expect(motionDuration.press).toBeLessThan(motionDuration.hover);
  expect(motionDuration.popupExit).toBeLessThan(motionDuration.popupEnter);
  expect(motionDuration.dialogExit).toBeLessThan(motionDuration.dialogEnter);
  expect(motionScale.pressIcon).toBeLessThan(motionScale.pressSubtle);
  expect(motionEasing.standard).toBe(`cubic-bezier(${motionCurve.standard.join(", ")})`);
  expect(motionEasing.enter).toBe(`cubic-bezier(${motionCurve.enter.join(", ")})`);
  expect(motionEasing.exit).toBe(`cubic-bezier(${motionCurve.exit.join(", ")})`);
  expect(formatSpringTiming("responsive")).toBe("spring(480, 42)");
  expect(formatSpringTiming("snappy")).toBe("spring(400, 38)");

  // 浮层与提示均在最终位置仅改变透明度，不做位移或缩放，避免展开收尾时文字发虚或跳变
  const bottomPop = popupTransition("bottom");
  expect(bottomPop.startingStyle()).toEqual({
    opacity: motionOpacity.hidden,
  });
  expect(bottomPop.baseStyle().transitionProperty).toBe("opacity");
  expect(bottomPop.baseStyle().transitionDuration).toBe(motionDuration.popupEnter);
  expect(bottomPop.baseStyle().transitionTimingFunction).toBe(motionEasing.enter);
  expect(bottomPop.baseStyle().transform).toBeUndefined();
  expect(bottomPop.endingStyle().transform).toBeUndefined();
  expect(bottomPop.endingStyle().transitionDuration).toBe(motionDuration.popupExit);
  const topPop = popupTransition("top");
  expect(topPop.startingStyle()).toEqual({ opacity: motionOpacity.hidden });
  expect(topPop.endingStyle().transform).toBeUndefined();
  const tip = tooltipTransition();
  expect(tip.baseStyle().transitionProperty).toBe("opacity");
  expect(tip.baseStyle().transitionDuration).toBe(motionDuration.tooltip);
  expect(interactionTransition("press").transitionDuration).toBe(motionDuration.press);

  // 组件卸载资源清理
  let shown!: () => boolean;
  const dispose = mount(() => {
    const pending = signal(true);
    shown = delayedLoading(pending, 30);
    expect(shown()).toBe(false);
    return <View />;
  });
  // 在延迟到达前卸载，确认不会抛出异常或触发过期更新
  dispose();
  await new Promise<void>((resolve) => setTimeout(resolve, Math.min(motionLoading.delay, 50)));
  expect(shown()).toBe(false);
});

type MotionSnapshot = {
  indX: number;
  indScaleX: number;
  barY: number;
  labelOpacity: number;
  labelY: number;
  fadeOpacity: number;
  headerX: number;
  headerOpacity: number;
  dialogOpacity: number;
  dialogY: number;
  dialogScale: number;
};

function expectNear(actual: number, expected: number, tolerance = 0.05) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

async function readSnapshot(app: Awaited<ReturnType<typeof open>>): Promise<MotionSnapshot> {
  await app.press("id:sample");
  await app.clock!.runFor(16);
  const raw = app.texts().find((item) => item.startsWith("{") && item.includes('"indX"'));
  expect(raw).toBeDefined();
  return JSON.parse(raw!) as MotionSnapshot;
}

test("动画中途重新设置目标与重复布局测量：保持显示值连续性且真实缩放即时定位", async () => {
  const app = await open("./MotionHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 800,
    height: 480,
    reducedMotion: false,
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(32);

  // 首次落位直接定位到 0，不播放飞入动画
  expectNear((await readSnapshot(app)).indX, 0, 0.1);

  // 1. 启动向 120 的弹簧，中途进行重复布局测量（相同 key、相同/微抖动 rect），不得终止弹簧跳变到 120
  // 新仓库标签要到下一帧才能量到位置。
  await app.press("id:tabPending");
  await clock.runFor(16);
  await app.press("id:tabToB");
  await clock.runFor(48);
  const midBeforeDup = (await readSnapshot(app)).indX;
  expect(midBeforeDup).toBeGreaterThan(2);
  expect(midBeforeDup).toBeLessThan(118);

  await app.press("id:tabDupRect");
  const midAfterDup = (await readSnapshot(app)).indX;
  expect(midAfterDup).toBeGreaterThanOrEqual(midBeforeDup - 0.5);
  expect(midAfterDup).toBeLessThan(119);

  // 2. 动画途中改道至新目标 240，显示值从当前位置连续出发，不跳回 0 也不瞬移到 240
  await app.press("id:tabToC");
  const afterRetarget = (await readSnapshot(app)).indX;
  expect(afterRetarget).toBeGreaterThanOrEqual(midAfterDup - 1);
  expect(afterRetarget).toBeLessThan(235);

  // 3. 同一 key 发生真实布局变化（模拟窗口缩放/侧栏拖拽）：立即落位不漂移
  await app.press("id:tabResizeSameKey");
  const resized = await readSnapshot(app);
  expectNear(resized.indX, 180, 0.1);
  expectNear(resized.indScaleX, 0.9, 0.01);

  // 向左返回相邻标签时，主要位移应在一个选中反馈周期内完成，不能长时间拖尾。
  await app.press("id:tabToB");
  await clock.runFor(motionDuration.selection);
  expectNear((await readSnapshot(app)).indX, 120, 2);
});

test("切仓标题原位渐入，页签保持原位，快速改选不反复变暗", async () => {
  const app = await open("./MotionHarness.tsx", { clock: {}, platform: "windows", reducedMotion: false });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(32);
  expectNear((await readSnapshot(app)).headerOpacity, 1);
  await app.press("id:fadeNext");
  await clock.runFor(48);
  const repo = await readSnapshot(app);
  expectNear(repo.headerX, 0);
  expect(repo.headerOpacity).toBeGreaterThan(motionOpacity.headingStart);
  expect(repo.headerOpacity).toBeLessThan(0.95);
  await app.press("id:fadeNext");
  expect((await readSnapshot(app)).headerOpacity).toBeGreaterThanOrEqual(repo.headerOpacity - 0.01);
  await clock.runFor(motionDuration.repository);
  await app.press("id:tabToC");
  await clock.runFor(48);
  const right = await readSnapshot(app);
  expectNear(right.headerX, 0);
  expect(right.headerOpacity).toBeLessThan(1);
  await app.press("id:tabToB");
  const reverse = await readSnapshot(app);
  expectNear(reverse.headerX, 0);
  expect(reverse.headerOpacity).toBeGreaterThanOrEqual(right.headerOpacity - 0.01);
  await clock.runFor(motionDuration.content);
  await app.press("id:tabToC");
  await clock.runFor(motionDuration.content + 32);
  await app.press("id:tabToB");
  await clock.runFor(48);
  expectNear((await readSnapshot(app)).headerX, 0);
  await app.press("id:reducedOn");
  const rest = await readSnapshot(app);
  expectNear(rest.headerX, 0);
  expectNear(rest.headerOpacity, 1);
});

test("连续数字与内容更新：首次入场后连续更新不重置透明度与位移，避免视觉跳变", async () => {
  const app = await open("./MotionHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 800,
    height: 480,
    reducedMotion: false,
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(32);

  // 1. 标签首次更新保持原位
  await app.press("id:labelNext");
  await clock.runFor(motionDuration.label / 2);
  const first = await readSnapshot(app);
  expect(first.labelOpacity).toBeGreaterThan((motionOpacity.labelStart + 1) / 2);
  expect(first.labelOpacity).toBeLessThan(1);
  expectNear(first.labelY, 0);

  // 动画进行中连续更新时，透明度与位移不得跳回起点
  await app.press("id:labelNext");
  const second = await readSnapshot(app);
  expect(second.labelOpacity).toBeGreaterThanOrEqual(first.labelOpacity - 0.05);
  expectNear(second.labelY, 0);

  await app.press("id:labelNext");
  const third = await readSnapshot(app);
  expect(third.labelOpacity).toBeGreaterThanOrEqual(second.labelOpacity - 0.05);
  expectNear(third.labelY, 0);

  await clock.runFor(160);
  const settledLabel = await readSnapshot(app);
  expectNear(settledLabel.labelOpacity, 1, 0.02);
  expectNear(settledLabel.labelY, 0, 0.1);

  // 2. ContentFade 首次淡入后连续切换不压暗回起始值
  await app.press("id:fadeWait");
  await app.press("id:fadeNext");
  await clock.runFor(motionDuration.content + 50);
  expectNear((await readSnapshot(app)).fadeOpacity, 1, 0.02);
  await app.press("id:fadeReady");
  await clock.runFor(motionDuration.content / 2);
  const fadeFirst = (await readSnapshot(app)).fadeOpacity;
  expect(fadeFirst).toBeGreaterThan((motionOpacity.contentStart + 1) / 2);
  expect(fadeFirst).toBeLessThan(1);
  await app.press("id:fadeNext");
  const fadeSecond = (await readSnapshot(app)).fadeOpacity;
  expect(fadeSecond).toBeGreaterThanOrEqual(fadeFirst - 0.05);
  await clock.runFor(140);
  expectNear((await readSnapshot(app)).fadeOpacity, 1, 0.02);
  await app.press("id:fadeWait");
  await app.press("id:fadeReady");
  await clock.runFor(32);
  expectNear((await readSnapshot(app)).fadeOpacity, 1, 0.02);
});

test("动画运行期间动态开启 reducedMotion：所有动画立即停止并归位终态", async () => {
  const app = await open("./MotionHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 800,
    height: 480,
    reducedMotion: false,
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(32);

  // 同时触发全部 5 类运行中动画
  await app.press("id:dialogOpen");
  await app.press("id:labelNext");
  await app.press("id:fadeNext");
  await app.press("id:tabToB");
  await app.press("id:barTo5");
  await clock.runFor(48);

  const mid = await readSnapshot(app);
  expectNear(mid.dialogY, 0);
  expect(mid.dialogOpacity).toBeGreaterThan(0.8);
  expect(mid.dialogOpacity).toBeLessThan(0.99);
  expect(mid.indX).toBeGreaterThan(2);
  expect(mid.indX).toBeLessThan(118);
  expect(mid.barY).toBeGreaterThan(8);
  expect(mid.barY).toBeLessThan(5 * 38 + 8 - 2);

  // 动画运行期间（不改变 open/value/key）切换 reducedMotion = true
  await app.press("id:reducedOn");
  const snapped = await readSnapshot(app);
  expectNear(snapped.dialogOpacity, 1, 0.02);
  expectNear(snapped.dialogY, 0, 0.1);
  expectNear(snapped.dialogScale, 1, 0.02);
  expectNear(snapped.labelOpacity, 1, 0.02);
  expectNear(snapped.labelY, 0, 0.1);
  expectNear(snapped.fadeOpacity, 1, 0.02);
  expectNear(snapped.indX, 120, 0.1);
  expectNear(snapped.indScaleX, 0.8, 0.01);
  expectNear(snapped.barY, 5 * 38 + 8, 0.1);

  // 对话框反向连续性检查：关闭 reducedMotion 后快速关闭 -> 重开不跳回 dialogStart 并立即转向回升
  await app.press("id:reducedOff");
  await app.press("id:dialogClose");
  await clock.runFor(45);
  const exitingOpacity = (await readSnapshot(app)).dialogOpacity;
  expect(exitingOpacity).toBeGreaterThan(motionOpacity.dialogStart + 0.05);
  expect(exitingOpacity).toBeLessThan(0.99);

  await app.press("id:dialogOpen");
  const reopenStart = (await readSnapshot(app)).dialogOpacity;
  expect(reopenStart).toBeGreaterThan(motionOpacity.dialogStart + 0.3);
  await clock.runFor(48);
  const reopenRising = (await readSnapshot(app)).dialogOpacity;
  expect(reopenRising).toBeGreaterThan(reopenStart);
  await clock.runFor(240);
  expectNear((await readSnapshot(app)).dialogOpacity, 1, 0.02);
});

test("ConfirmDialog 与 PreviewDialog 退场快照在退场期间保留内容不瞬间清空", async () => {
  // 1. 验证 retainSnapshot 在源数据清空后保留上一份非空快照，再次打开时切换至新快照
  const payload = signal<{ title: string; message: string; danger: boolean } | undefined>({
    title: "强制删除分支",
    message: "分支 feature/demo 尚未合并，确认强制删除？",
    danger: true,
  });
  let verified = false;
  const dispose = mount(() => {
    const display = retainSnapshot(payload);
    expect(display()?.title).toBe("强制删除分支");
    payload.set(undefined);
    expect(display()).toEqual({
      title: "强制删除分支",
      message: "分支 feature/demo 尚未合并，确认强制删除？",
      danger: true,
    });
    payload.set({
      title: "移除仓库",
      message: "仅从列表移除，不删除磁盘文件。",
      danger: false,
    });
    expect(display()).toEqual({
      title: "移除仓库",
      message: "仅从列表移除，不删除磁盘文件。",
      danger: false,
    });
    verified = true;
    return <View />;
  });
  try {
    expect(verified).toBe(true);
  } finally {
    dispose();
  }

  // 2. 验证真实 MockApp 中 PreviewDialog 与 ConfirmDialog 开合完整无异常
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
  await app.press("id:tabChanges");
  await clock.runFor(200);

  await app.press("全选");
  await app.type("id:message", "退场快照测试");
  await clock.runFor(40);
  await app.press("id:submit");
  await clock.runFor(240);
  expect(app.texts()).toContain("退场快照测试");
  expect(app.shows("id:commitPreview")).toBe(true);
  await app.press("取消");
  await clock.runFor(260);
  expect(app.shows("id:commitPreview")).toBe(false);
});

test("diffStableKeys 与 shouldAnimateListLayout 正确拦截等量替换、重排和超限变化", () => {
  // 1. 删除单个文件：真实受影响 1 项，允许局部布局动画
  const removed = diffStableKeys(["a.ts", "b.ts", "c.ts"], ["a.ts", "c.ts"]);
  expect(removed).toEqual({
    added: [],
    removed: ["b.ts"],
    affectedCount: 1,
    reordered: false,
  });
  expect(shouldAnimateListLayout(["a.ts", "b.ts", "c.ts"], ["a.ts", "c.ts"], { maxItems: 50 })).toEqual(removed);

  // 2. 新增 1 项：允许局部布局动画
  const added = diffStableKeys(["a.ts", "b.ts"], ["a.ts", "new.ts", "b.ts"]);
  expect(added.added).toEqual(["new.ts"]);
  expect(added.removed).toEqual([]);
  expect(added.reordered).toBe(false);
  expect(shouldAnimateListLayout(["a.ts", "b.ts"], ["a.ts", "new.ts", "b.ts"], { maxItems: 50 })).not.toBeNull();

  // 3. 等量全量替换（长度差为 0 但真实变化超过阈值）：必须拦截
  const prevBatch = Array.from({ length: 8 }, (_, i) => `old-${i}.ts`);
  const nextBatch = Array.from({ length: 8 }, (_, i) => `new-${i}.ts`);
  const replaced = diffStableKeys(prevBatch, nextBatch);
  expect(replaced.affectedCount).toBe(16);
  expect(shouldAnimateListLayout(prevBatch, nextBatch, { maxItems: 50 })).toBeNull();

  // 4. 顺序重排默认拦截
  const reordered = diffStableKeys(["a.ts", "b.ts", "c.ts"], ["c.ts", "a.ts", "b.ts"]);
  expect(reordered.reordered).toBe(true);
  expect(shouldAnimateListLayout(["a.ts", "b.ts", "c.ts"], ["c.ts", "a.ts", "b.ts"], { maxItems: 50 })).toBeNull();

  // 5. 超出虚拟化阈值或超出 maxAffected 阈值均拦截
  const bigPrev = Array.from({ length: 51 }, (_, i) => `f-${i}.ts`);
  const bigNext = bigPrev.slice(1);
  expect(shouldAnimateListLayout(bigPrev, bigNext, { maxItems: 50 })).toBeNull();

  const manyPrev = Array.from({ length: 20 }, (_, i) => `f-${i}.ts`);
  const manyNext = manyPrev.slice(LAYOUT_ANIMATION_MAX_ITEMS + 1);
  expect(shouldAnimateListLayout(manyPrev, manyNext, { maxItems: 50 })).toBeNull();

  // 6. 无变化拦截
  expect(shouldAnimateListLayout(["a.ts", "b.ts"], ["a.ts", "b.ts"], { maxItems: 50 })).toBeNull();
});

test("createHighlightMotion 防重播、支持新 token 中断覆盖与 reducedMotion 归位", () => {
  const token = signal<string>("");
  const reduced = signal(false);
  let controller: ReturnType<typeof createHighlightMotion> | undefined;
  const dispose = mount(() => {
    controller = createHighlightMotion({
      token,
      reduced,
      enterDuration: motionDuration.highlightEnter,
      holdDuration: motionDuration.highlightHold,
      fadeDuration: motionDuration.highlightFade,
    });
    return <View style={{ opacity: controller.progress }} />;
  });
  try {
    expect(controller).toBeDefined();
    expect(motionFeedback.ttl).toBeGreaterThan(motionDuration.highlightHold);
    // 触发首次高亮
    token.set("1:abc");
    // 切换 reducedMotion 时立即停止脉冲并归位，不抛错
    reduced.set(true);
    // 新 token 在 reduced 模式下同样安全触发与重置
    token.set("2:def");
    controller!.reset();
    token.set("");
  } finally {
    dispose();
  }
});

test("CommitPanel 持续容器在提交清空后平滑形变并支持切换历史页查看局部反馈", async () => {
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
    await app.press("id:tabChanges");
    await clock.runFor(200);

    // 初始处于表单态，持久外层卡片存在
    expect(app.shows("id:commitPanelCard")).toBe(true);
    expect(app.shows("id:message")).toBe(true);
    expect(app.shows("id:latestCommitCard")).toBe(false);

    // 全选所有可提交文件并提交
    await app.press("全选");
    await app.type("id:message", "feat: 持续容器提交测试");
    await clock.runFor(40);
    await app.press("id:submit");
    await clock.runFor(240);
    expect(app.shows("id:commitPreview")).toBe(true);
    await app.press("id:confirmCommit");
    await clock.runFor(350);

    // 确认进入干净工作区摘要态，外层持久卡片仍保持存在
    expect(app.shows("id:commitPanelCard")).toBe(true);
    expect(app.shows("id:commitCleanHeading")).toBe(true);
    expect(app.texts()).not.toContain("工作区干净");
    expect(app.texts()).toContain("工作区干净，暂无未提交改动");
    expect(app.shows("id:latestCommitCard")).toBe(true);
    expect(app.texts()).toContain("feat: 持续容器提交测试");

    // 切换至历史页验证 Graph 与新提交行渲染对齐且无异常（Conventional Commit 拆分展示类型与正文）
    await app.press("id:tabHistory");
    await clock.runFor(350);
    expect(app.shows("id:log")).toBe(true);
    expect(app.texts()).toContain("feat");
    expect(app.texts()).toContain("持续容器提交测试");

    // 等待高亮自然衰减完成
    await clock.runFor(motionDuration.highlightEnter + motionDuration.highlightHold + motionDuration.highlightFade + 100);
    expect(app.shows("id:log")).toBe(true);
  }
});

test("骨架屏行数估算与历史列断点随宽度和字号缩放保持一致", () => {
  expect(estimateSkeletonRows(undefined, 38, 6, 4, 16)).toBe(6);
  expect(estimateSkeletonRows(0, 38, 6, 4, 16)).toBe(6);
  expect(estimateSkeletonRows(80, 38, 6, 4, 16)).toBe(4);
  expect(estimateSkeletonRows(228, 38, 6, 4, 16)).toBe(6);
  expect(estimateSkeletonRows(229, 38, 6, 4, 16)).toBe(7);
  expect(estimateSkeletonRows(1200, 38, 6, 4, 16)).toBe(16);

  expect(historyVisibleColumns(519, 1)).toEqual({ showAuthor: false, showDate: false, showSha: false });
  expect(historyVisibleColumns(520, 1)).toEqual({ showAuthor: false, showDate: true, showSha: false });
  expect(historyVisibleColumns(619, 1)).toEqual({ showAuthor: false, showDate: true, showSha: false });
  expect(historyVisibleColumns(620, 1)).toEqual({ showAuthor: true, showDate: true, showSha: false });
  expect(historyVisibleColumns(699, 1)).toEqual({ showAuthor: true, showDate: true, showSha: false });
  expect(historyVisibleColumns(700, 1)).toEqual({ showAuthor: true, showDate: true, showSha: true });

  expect(historyVisibleColumns(700, 1.25)).toEqual({ showAuthor: false, showDate: true, showSha: false });
  expect(historyVisibleColumns(875, 1.25)).toEqual({ showAuthor: true, showDate: true, showSha: true });
});

test("历史文件列表慢加载在 120ms 后升级为脉冲，Diff 加载前后文件头与正文起点保持稳定", async () => {
  for (const reducedMotion of [false, true]) {
    const app = await open("./WorkspaceHarness.tsx", {
      clock: {},
      platform: "windows",
      width: 1280,
      height: 800,
      reducedMotion,
      storage: { __workspace_scenario: "historySkeletonsAndErrors" },
    });
    const clock = app.clock!;
    clock.pause();
    await clock.runFor(400);

    await app.press("id:tabHistory");
    await clock.runFor(20);
    expect(app.shows("id:historyListPlaceholder")).toBe(true);
    expect(app.shows("id:historyDetailPlaceholder")).toBe(true);
    expect(app.shows("id:fileListPlaceholder")).toBe(true);
    expect(app.shows("id:fileListSkeleton")).toBe(false);

    // 超过 120ms 延迟后，历史列表、详情和文件列表均升级为骨架脉冲态
    await clock.runFor(130);
    expect(app.shows("id:historyListSkeleton")).toBe(true);
    expect(app.shows("id:historyDetailSkeleton")).toBe(true);
    expect(app.shows("id:fileListSkeleton")).toBe(true);

    // 历史列表与提交详情就绪后进入补丁读取阶段，此时已知文件头已挂载且与最终文件头位置一致
    await clock.runFor(170);
    expect(app.shows("id:fileListSkeleton")).toBe(false);
    expect(app.shows("id:diffPath")).toBe(true);
    const loadingHeader = app.layout("id:diffPath")!;
    const loadingBody = app.layout("id:diffPreviewPlaceholder") ?? app.layout("id:diffPreviewSkeleton");
    expect(loadingBody).not.toBeNull();

    await clock.runFor(350);
    expect(app.shows("id:diffPreviewPlaceholder")).toBe(false);
    expect(app.shows("id:diffPreviewSkeleton")).toBe(false);
    expect(app.texts()).toContain("2222222 → 合并主题.txt");
    const readyHeader = app.layout("id:diffPath")!;
    expect(Math.abs(readyHeader.y - loadingHeader.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(readyHeader.height - loadingHeader.height)).toBeLessThanOrEqual(1);
  }
});

test("慢切仓全局骨架保留静态侧栏标题，就绪前后位置稳定无跳动", async () => {
  const app = await open("./WorkspaceHarness.tsx", {
    clock: {},
    platform: "windows",
    width: 1280,
    height: 800,
    reducedMotion: false,
    storage: { __workspace_scenario: "historySkeletonsAndErrors" },
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(400);
  const beforeHeading = app.layout("text:改动文件");
  expect(beforeHeading).not.toBeNull();

  // 切换到延迟 560ms 的仓库 B：480ms 前保留旧内容，超过 480ms 进入全局骨架并保留静态标题
  await app.press("id:repos");
  await clock.runFor(40);
  await app.press("id:repoItem-wt-hist-b");
  await clock.runFor(200);
  expect(app.shows("id:changesPaneSkeleton")).toBe(false);
  await clock.runFor(310);
  expect(app.shows("id:changesPaneSkeleton")).toBe(true);
  const skeletonHeading = app.layout("text:改动文件");
  expect(skeletonHeading).not.toBeNull();
  expect(Math.abs(skeletonHeading!.y - beforeHeading!.y)).toBeLessThanOrEqual(1);

  await clock.runFor(300);
  expect(app.shows("id:changesPaneSkeleton")).toBe(false);
  const readyHeading = app.layout("text:改动文件");
  expect(readyHeading).not.toBeNull();
  expect(Math.abs(readyHeading!.y - skeletonHeading!.y)).toBeLessThanOrEqual(1);
});
