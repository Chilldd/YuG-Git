import { open, test, expect } from "nsh/test";
test("浅深色和窗口缩放下保留分栏对齐及主要操作", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "windows" });
  await app.waitFor("id:file-TenderSubmissionService.cs");
  for (const [width, height] of [
    [1024, 720],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ]) {
    await app.setViewport(width, height);
    await app.press("切换浅/深色");
    const theme = width < 1400 ? "浅色" : "深色";
    await app.waitFor(theme);
    await app.press(theme);
    await app.waitUntil(
      () => JSON.parse(app.storage().preferences ?? "{}").theme === (width < 1400 ? "light" : "dark"),
    );
    expect(app.layout("id:tabs")!.width).toBe(app.layout("id:sidebar")!.width);
    expect(app.layout("id:repos")!.x + app.layout("id:repos")!.width).toBeLessThan(width - 120);
    expect(app.shows("撤销改动")).toBe(true);
  }
  await app.press("历史");
  await app.waitFor("当前分支");
  expect(app.layout("id:log")!.height).toBe(248);
  expect(app.shows("撤销改动")).toBe(false);
});
