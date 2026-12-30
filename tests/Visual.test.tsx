import { open, test, expect } from "nsh/test";

test("仓库切换器支持置顶管理与快速切换，名称留足行高不裁切", async () => {
  const app = await open("./MockApp.tsx", {
    platform: "windows",
    storage: { preferences: JSON.stringify({ pins: ["legacy-ignored-pin"] }) },
  });
  await app.setViewport(1920, 1080);
  await app.waitFor("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  expect(app.texts()).not.toContain("legacy-ignored-pin");
  expect(app.layout("id:currentRepoName")!.height).toBeGreaterThanOrEqual(16);
  await app.press("id:repos");
  for (const id of ["bid-report-svc", "auth-gateway", "doc-parser"]) {
    await app.waitFor("id:pin-" + id);
    await app.press("id:pin-" + id);
    await app.waitFor("id:unpin-" + id);
  }
  await app.press("id:repoItem-expert-extract");
  await app.waitFor("expert-extract · Tender_2");
  expect(app.texts()).toContain("expert-extract");
});

test("浅深色和窗口缩放下保留三段顶栏不重叠及主要操作", async () => {
  const app = await open("./MockApp.tsx", { width: 1280, height: 800, platform: "windows" });
  await app.waitFor("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  for (const [width, height] of [
    [1024, 720],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ]) {
    await app.setViewport(width, height);
    await app.press("id:themeTrigger");
    const theme = width < 1400 ? "warm" : "dark";
    await app.waitFor("id:themeOption-" + theme);
    await app.press("id:themeOption-" + theme);
    await app.waitUntil(
      () => JSON.parse(app.storage().preferences ?? "{}").theme === theme,
    );
    await app.keyboard.press("Escape");
    await app.waitFor("id:themeOption-" + theme, { state: "gone" });
    const reposBox = app.layout("id:repos")!;
    const tabsBox = app.layout("id:tabs")!;
    const branchBox = app.layout("id:branch")!;
    const pushBox = app.layout("id:push")!;
    expect(reposBox.x + reposBox.width).toBeLessThanOrEqual(tabsBox.x + 1);
    expect(tabsBox.x + tabsBox.width).toBeLessThanOrEqual(branchBox.x + 1);
    expect(pushBox.x + pushBox.width).toBeLessThan(width - 120);
    expect(app.shows("撤销改动")).toBe(true);
  }
  await app.press("历史");
  await app.waitFor("当前分支");
  expect(app.layout("id:log")!.height).toBe(248);
  expect(app.shows("撤销改动")).toBe(false);
});

test("900x540 窄窗下标题栏与差异标题栏保留关键控件且不裁切路径", async () => {
  const app = await open("./MockApp.tsx", { width: 900, height: 540, platform: "windows" });
  await app.waitFor("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");

  const reposBox = app.layout("id:repos")!;
  const tabsBox = app.layout("id:tabs")!;
  const branchBox = app.layout("id:branch")!;
  const pushBox = app.layout("id:push")!;
  expect(branchBox.width).toBeGreaterThanOrEqual(96);
  expect(reposBox.x + reposBox.width).toBeLessThanOrEqual(tabsBox.x + 1);
  expect(tabsBox.x + tabsBox.width).toBeLessThanOrEqual(branchBox.x + 1);
  expect(pushBox.x + pushBox.width).toBeLessThan(900 - 120);

  const pathBox = app.layout("id:diffPath")!;
  expect(pathBox.width).toBeGreaterThanOrEqual(120);
  expect(pathBox.clipped).toBe(false);

  // 拉宽侧边栏至窄分栏（< 580px），确认次要操作与撤销改动收纳进溢出菜单
  for (let i = 0; i < 4; i++) {
    await app.keyboard.press("Alt+Shift+]");
  }
  await app.waitFor("id:diffHeaderOverflow");
  expect(app.layout("id:diffPath")!.width).toBeGreaterThanOrEqual(120);
  expect(app.layout("id:diffPath")!.clipped).toBe(false);

  await app.press("id:diffHeaderOverflow");
  await app.waitFor("id:toggleWrapMenuItem");
  await app.waitFor("id:discardFileMenuItem");
  await app.keyboard.press("Escape");
});

test("窄窗保留目录和一键换行，文件撤销仍经二次确认", async () => {
  const app = await open("./MockApp.tsx", { width: 1280, height: 800, platform: "windows", reducedMotion: true });
  await app.waitFor("id:diffViewport");
  await app.setViewport(900, 540);
  await app.waitUntil(() => (app.layout("id:diffViewport")?.width ?? Infinity) <= 640);
  const path = "src/Application/Services/TenderSubmissionService.cs";
  await app.waitFor("id:diffWrapToggle");
  await app.waitFor("id:diffHunkNav");
  expect(app.layout("id:diffPath")!.width).toBeGreaterThan(200);
  expect(app.texts().filter((x) => x === "src/Application/Services").length).toBeGreaterThan(1);
  await app.press("id:diffPath");
  await app.waitUntil(() => app.clipboard() === path);
  const position = app.layout("id:reviewFile");
  await app.press("id:diffWrapToggle");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").wrap === true);
  expect(app.layout("id:reviewFile")).toEqual(position);
  expect(app.layout("id:diffWrapToggle")!.clipped).toBe(false);
  await app.press("id:diffHeaderOverflow");
  await app.waitFor("id:discardFileMenuItem");
  expect(app.shows("id:toggleWrapMenuItem")).toBe(false);
  await app.press("id:discardFileMenuItem");
  await app.waitFor("id:confirmDiscard");
  await app.press("id:cancelDiscard");
  await app.waitFor("id:confirmDiscard", { state: "gone" });
  expect(app.shows("id:overviewFile-" + path)).toBe(true);
});

test("长文案悬停提示完整收在气泡边界内且切换控件不跳过延迟", async () => {
  const app = await open("./MockApp.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    storage: {},
  });
  await app.waitFor("id:overviewFile-src/Application/Services/TenderSubmissionService.cs");
  await app.hover("id:repos");
  await app.waitFor("id:tooltipBubble", { timeout: 2500 });
  const bubble = app.layout("id:tooltipBubble")!;
  const label = app.layout("id:tooltipLabel")!;
  expect(bubble.width).toBeLessThanOrEqual(360);
  expect(label.x).toBeGreaterThanOrEqual(bubble.x);
  expect(label.x + label.width).toBeLessThanOrEqual(bubble.x + bubble.width);
  expect(label.y + label.height).toBeLessThanOrEqual(bubble.y + bubble.height);

  // 立即切换到相邻控件时不应跳过延迟秒弹，需重新等满延迟才展示
  await app.hover("id:branch");
  expect(app.shows("id:tooltipBubble")).toBe(false);
  await app.waitFor("id:tooltipBubble", { timeout: 2500 });
});

test("布局弹层支持独立调整代码字号并持久化偏好", async () => {
  const app = await open("./MockApp.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    storage: {},
  });
  await app.waitFor("id:diffViewport");
  await app.press("id:layoutTrigger");
  await app.waitFor("代码字号（13px）");
  await app.press("id:increaseCodeFont");
  await app.waitFor("代码字号（14px）");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").codeFontSize === 14);
  await app.press("id:increaseCodeFont");
  await app.waitFor("代码字号（15px）");
  await app.press("id:decreaseCodeFont");
  await app.waitFor("代码字号（14px）");
  await app.press("id:resetCodeFont");
  await app.waitFor("代码字号（13px）");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").codeFontSize === 13);
});
