import { open, test } from "nsh/test";

// Standalone native captures. Run only with --target and keep artifacts outside the bundle.
for (const colorScheme of ["light", "dark"] as const) {
  test("审阅界面 " + colorScheme, async () => {
    const app = await open("../tests/MockApp.tsx", { width: 1280, height: 800, colorScheme, reducedMotion: true });
    await app.waitFor("id:diffViewport");
    await app.waitUntil(() => app.texts().some((line) => line.includes("标段不存在")));
    for (const [width, height] of [[1280, 800], [1440, 900], [900, 540], [1024, 720]]) {
      if (width !== 1280) await app.setViewport(width, height);
      await app.waitFor("id:diffHunkNav");
      console.log("Viewport", width, colorScheme, JSON.stringify(app.layout("id:diffViewport")));
      await app.screenshot(".nsh/" + colorScheme + "-" + width + ".png");
    }
    await app.setViewport(1280, 800);
    await app.press("id:tabHistory");
    await app.waitFor("id:historyCommitCard");
    await app.waitFor("id:diffViewport");
    await app.screenshot(".nsh/" + colorScheme + "-history.png");
  });
}
