import { open, test } from "nsh/test";

// 通过 node scripts/bench/capture-v6.mjs 在真实桌面宿主上运行。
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
  test("主题界面 " + theme, async () => {
    const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
    await waitReview(app);
    await selectTheme(app, theme);
    await app.screenshot(".nsh/v6-theme-" + theme + "-changes-split.png");
    await app.press("统一");
    await app.waitUntil(() => app.shows("修改前 · HEAD") === false);
    await app.screenshot(".nsh/v6-theme-" + theme + "-changes-unified.png");
    await app.press("并排");
    await app.waitFor("修改前 · HEAD");
    await app.press("历史");
    await app.waitFor("id:historyCommitCard");
    await app.waitFor("id:diffViewport");
    await app.screenshot(".nsh/v6-theme-" + theme + "-history.png");
    await app.press("改动");
    await app.waitFor("id:diffViewport");
    await app.press("id:themeTrigger");
    await app.waitFor("id:themeOption-" + theme);
    await app.screenshot(".nsh/v6-theme-" + theme + "-picker.png");
    await app.keyboard.press("Escape");
    await app.waitFor("id:themeOption-" + theme, { state: "gone" });
  });
}

test("窄窗界面", async () => {
  const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  await app.setViewport(900, 540);
  await app.waitFor("id:diffHunkNav");
  await app.screenshot(".nsh/v6-detail-white-900x540-changes.png");
  await app.press("历史");
  await app.waitFor("id:historyCommitCard");
  await app.waitFor("id:diffViewport");
  await app.screenshot(".nsh/v6-detail-white-900x540-history.png");
});

test("窄窗主题", async () => {
  for (const theme of ["warm", "dark"] as const) {
    const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
    await waitReview(app);
    await selectTheme(app, theme);
    await app.setViewport(900, 540);
    await app.waitFor("id:diffHunkNav");
    await app.screenshot(".nsh/v6-detail-" + theme + "-900x540-changes.png");
  }
});

test("审阅进度与当前 Hunk", async () => {
  const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await waitReview(app);
  await app.press("id:diffNextHunk");
  await app.waitFor("id:diffActiveHunkHighlight");
  await app.screenshot(".nsh/v6-theme-white-hunk-focus.png");
  await app.press("id:reviewFile");
  await app.waitFor("已审阅 1/6");
  await app.press("id:nextUnreviewedFile");
  await app.waitUntil(() => app.shows("id:diffPath") && app.accessibility("id:nextUnreviewedFile")?.disabled === false);
  await app.screenshot(".nsh/v6-theme-white-review-progress.png");
});

test("大量文件审阅", async () => {
  const app = await open("./ManyFilesApp.tsx", { width: 1280, height: 800, reducedMotion: true });
  await app.waitFor("id:diffViewport");
  await app.waitFor("id:fileCounter");
  await app.waitUntil(() => app.texts().some((line) => line === "60"));
  await app.screenshot(".nsh/v6-many-files-white-1280x800.png");
  await app.press("id:reviewFile");
  await app.waitFor("已审阅 1/60");
  await app.press("id:nextUnreviewedFile");
  await app.waitUntil(() => app.accessibility("id:nextUnreviewedFile")?.disabled === false);
  await app.screenshot(".nsh/v6-many-files-white-review.png");
  await app.setViewport(900, 540);
  await app.waitFor("id:diffHunkNav");
  await app.screenshot(".nsh/v6-many-files-white-900x540.png");
});
