import { open, test } from "nsh/test";

async function waitReview(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("id:diffViewport");
  await app.waitUntil(() => app.texts().some((line) => line.includes("标段不存在")));
}
async function selectTheme(app: Awaited<ReturnType<typeof open>>, theme: "white" | "warm" | "dark") {
  if (theme === "white") return;
  await app.press("id:themeTrigger");
  await app.waitFor("id:themeOption-" + theme);
  await app.press("id:themeOption-" + theme);
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === theme);
  await app.keyboard.press("Escape");
  await app.waitFor("id:themeOption-" + theme, { state: "gone" });
}

for (const theme of ["white", "warm", "dark"] as const) {
  test("按钮状态总览 " + theme, async () => {
    const app = await open("./ButtonsGalleryApp.tsx", { width: 1120, height: 780, reducedMotion: true });
    await app.waitFor("id:g-primary");
    await app.press("id:g-theme-" + theme);
    await app.waitUntil(() => app.accessibility("id:g-primary") !== null);
    await app.screenshot(".nsh/buttons-states-" + theme + ".png");
  });
}

test("按钮交互状态 white", async () => {
  const app = await open("./ButtonsGalleryApp.tsx", { width: 1120, height: 780, reducedMotion: true });
  await app.waitFor("id:g-primary");
  await app.hover("id:g-hover-primary");
  await app.screenshot(".nsh/buttons-hover-primary.png");
  await app.hover("id:g-hover-secondary");
  await app.screenshot(".nsh/buttons-hover-secondary.png");
  await app.hover("id:g-hover-ghost");
  await app.screenshot(".nsh/buttons-hover-ghost.png");
  await app.hover("id:g-hover-danger");
  await app.screenshot(".nsh/buttons-hover-danger.png");
  await app.hover("id:g-hover-toggle");
  await app.screenshot(".nsh/buttons-hover-toggle.png");
  await app.hover("id:g-toggle-on");
  await app.press("id:g-toggle-on");
  await app.screenshot(".nsh/buttons-active.png");
  await app.press("id:g-toggle-on");
  for (let i = 0; i < 4; i++) await app.keyboard.press("Tab");
  await app.screenshot(".nsh/buttons-focus.png");
});

test("真实工作区按钮与工具栏 " + "white", async () => {
  const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  await app.screenshot(".nsh/buttons-workspace-white.png");
  await app.hover("id:reviewFile");
  await app.screenshot(".nsh/buttons-diff-hover-review.png");
  await app.hover("id:toggleFullContext");
  await app.screenshot(".nsh/buttons-diff-hover-secondary.png");
  await app.wait(700);
  await app.screenshot(".nsh/toolbar-tooltip-full-context.png");
  await app.hover("id:brandLogo");
  await app.waitUntil(() => !app.texts().some((line) => line.includes("显示完整上下文")));
  await app.press("全选");
  await app.type("id:message", "完善审阅交互并对齐工具栏");
  await app.waitUntil(() => app.accessibility("id:submit")?.disabled === false);
  await app.screenshot(".nsh/buttons-commit-active.png");
  await app.press("id:reviewFile");
  await app.waitFor("已审阅 1/6");
  await app.screenshot(".nsh/buttons-review-progress.png");
});

for (const theme of ["warm", "dark"] as const) {
  test("真实工作区主题 " + theme, async () => {
    const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
    await waitReview(app);
    await selectTheme(app, theme);
    await app.screenshot(".nsh/buttons-workspace-" + theme + ".png");
  });
}

test("工具栏分组悬停与窄窗", async () => {
  const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  await app.hover("id:fetch");
  await app.screenshot(".nsh/toolbar-hover-fetch.png");
  await app.hover("id:brandLogo");
  await app.waitUntil(() => !app.texts().some((line) => line.includes("从远端获取分支")));
  await app.setViewport(900, 540);
  await app.waitFor("id:diffHunkNav");
  await app.screenshot(".nsh/toolbar-narrow-white.png");
});

test("长分支动态宽度", async () => {
  const app = await open("./LongBranchApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  const wide = app.layout("id:branch")!;
  if (wide.width <= 148) throw new Error("长分支在宽窗下仍被过早截断: " + wide.width);
  if (app.layout("id:repoTab-expert-extract")?.clipped) throw new Error("分支宽度挤压了仓库标签");
  await app.screenshot(".nsh/toolbar-long-branch-1280.png");
  await app.setViewport(1440, 900);
  await app.waitFor("id:diffHunkNav");
  const wider = app.layout("id:branch")!;
  if (wider.width < 190) throw new Error("宽窗未充分利用空间展示分支名: " + wider.width);
  if (app.layout("id:repoTab-expert-extract")?.clipped) throw new Error("宽窗下仓库标签被挤压");
  await app.screenshot(".nsh/toolbar-long-branch-1440.png");
  await app.setViewport(900, 540);
  await app.waitFor("id:diffHunkNav");
  const narrow = app.layout("id:branch")!;
  if (narrow.width < 116) throw new Error("窄窗分支宽度低于下限: " + narrow.width);
  await app.screenshot(".nsh/toolbar-long-branch-900.png");
});

test("历史与工作树工具栏", async () => {
  const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  await app.press("id:tabHistory");
  await app.waitFor("id:historyScopeSelect");
  await app.screenshot(".nsh/toolbar-history-white.png");
  await app.press("id:tabWorktrees");
  await app.waitFor("id:refreshWorktrees");
  await app.screenshot(".nsh/toolbar-worktrees-white.png");
});

test("Diff 视图开关与计数器稳定", async () => {
  const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  await app.press("id:diffWrapToggle");
  await app.press("id:toggleFullContext");
  await app.waitFor("id:diffViewport");
  await app.screenshot(".nsh/toolbar-diff-toggles-active.png");

  const many = await open("./ManyFilesApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await many.waitFor("id:diffViewport");
  await many.waitFor("id:fileCounter");
  await many.waitUntil(() => many.texts().some((line) => line === "60"));
  const before = many.layout("id:diffFileNav")!.width;
  for (let pos = 2; pos <= 10; pos++) {
    await many.press("id:diffNextFile");
    await many.waitUntil(() => many.texts("id:diffFilePosition").some((text) => text === pos + "/60"));
  }
  const after = many.layout("id:diffFileNav")!.width;
  if (Math.abs(after - before) > 0.5) throw new Error("文件计数器位数变化导致布局移动: " + before + " -> " + after);
  await many.screenshot(".nsh/toolbar-many-files-counter.png");
});
