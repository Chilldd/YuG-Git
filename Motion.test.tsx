import { mount, signal, View } from "nsh";
import { open, test, expect } from "nsh/test";
import {
  delayedLoading,
  formatSpringTiming,
  indexDirection,
  interactionTransition,
  motionDuration,
  motionLoading,
  motionScale,
  numericDirection,
  popupTransition,
  tooltipTransition,
} from "./src/ui/motion";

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
    await app.press("id:shortcutsTrigger");
    await clock.runFor(45);
    await app.keyboard.press("Escape");
    await clock.runFor(40);
    await app.press("id:shortcutsTrigger");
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
    expect(app.texts()).toContain("深色");
    await app.press("深色");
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

  // 折叠后文件隐藏且计数反映可见列表（目录排在前，package.json 位于第 3 位）
  await treeApp.press("id:treeDir-src");
  await treeClock.runFor(220);
  expect(treeApp.shows("id:overviewFile-src/app/Shell.tsx")).toBe(false);
  expect(treeApp.texts()).toContain("3/3 · 共 5");

  // 2. 600 文件大列表虚拟滚动 + 选择文件加载 Diff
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
  expect(largeApp.texts()).toContain("1/600");
  await largeApp.press("id:overviewFile-src/dir01/file-001.ts");
  await largeClock.runFor(250);
  expect(largeApp.texts()).toContain("2/600");
  expect(largeApp.texts()).toContain("src/dir01/file-001.ts");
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

  // 连续通过快捷键调整侧栏宽度（直接操控无滞后）
  const initialWidth = app.layout("id:sidebar")!.width;
  for (let i = 0; i < 3; i++) {
    await app.keyboard.press("Alt+Shift+]");
    await clock.runFor(20);
  }
  const widened = app.layout("id:sidebar")!.width;
  expect(widened).toBeGreaterThan(initialWidth);
  expect(app.layout("id:tabs")!.width).toBe(widened);

  // 窗口缩放时顶栏与侧栏保持同步且指示器所在容器不裁切
  await app.setViewport(1024, 720);
  await clock.runFor(100);
  expect(app.layout("id:tabs")!.width).toBe(app.layout("id:sidebar")!.width);
  await app.setViewport(1440, 900);
  await clock.runFor(100);
  expect(app.layout("id:tabs")!.width).toBe(app.layout("id:sidebar")!.width);

  // 连续切换主题后状态正确
  await app.press("id:themeTrigger");
  await clock.runFor(200);
  await app.press("深色");
  await clock.runFor(150);
  await app.press("id:themeTrigger");
  await clock.runFor(200);
  await app.press("浅色");
  await clock.runFor(250);
  expect(JSON.parse(app.storage().preferences ?? "{}").theme).toBe("light");
});

test("Motion V2 原语：参数规范、方向推导、浮层过渡与延迟加载卸载清理", async () => {
  // 参数与格式检查
  expect(motionDuration.press).toBeLessThan(motionDuration.hover);
  expect(motionDuration.popupExit).toBeLessThan(motionDuration.popupEnter);
  expect(motionDuration.dialogExit).toBeLessThan(motionDuration.dialogEnter);
  expect(motionScale.pressIcon).toBeLessThan(motionScale.pressSubtle);
  expect(formatSpringTiming("responsive")).toBe("spring(760, 50)");
  expect(formatSpringTiming("snappy")).toBe("spring(580, 38)");

  // 浮层与 Tooltip 方向语义
  const topPop = popupTransition("top left");
  expect(topPop.startingStyle().transform).toContain("translateY(-");
  expect(topPop.baseStyle().transitionProperty).toBe("opacity, transform");
  const bottomPop = popupTransition("bottom right");
  expect(bottomPop.startingStyle().transform).toContain("translateY(4px)");
  const tip = tooltipTransition("top");
  expect(tip.baseStyle().transitionDuration).toBe(motionDuration.tooltip);
  expect(interactionTransition("press").transitionDuration).toBe(motionDuration.press);

  // 方向推导与组件卸载资源清理
  let shown!: () => boolean;
  const dispose = mount(() => {
    const count = signal(2);
    const dir = numericDirection(count);
    expect(dir()).toBe(0);
    count.set(5);
    expect(dir()).toBe(1);
    count.set(3);
    expect(dir()).toBe(-1);

    const list = signal(["a", "b", "c"]);
    const idx = signal(0);
    const idxDir = indexDirection(list, idx);
    expect(idxDir()).toBe(0);
    idx.set(2);
    expect(idxDir()).toBe(1);
    idx.set(1);
    expect(idxDir()).toBe(-1);
    list.set(["a", "b"]);
    expect(idxDir()).toBe(0);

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
