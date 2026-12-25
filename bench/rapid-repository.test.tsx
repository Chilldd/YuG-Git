import { expect, open, test } from "nsh/test";

test("连续切仓和反向切回时，首份差异已就绪就保持代码区可见", async () => {
  const app = await open("../tests/MockApp.tsx", {
    clock: {}, platform: "windows", width: 1280, height: 800, reducedMotion: false,
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(400);
  for (const tab of ["tabChanges", "tabHistory"]) {
    await app.press("id:" + tab);
    await clock.runFor(250);
    for (const id of ["yug-admin", "yug-git", "yug-admin", "yug-tender"]) {
      await app.press("id:repoTab-" + id);
      for (let frame = 0; frame < 4; frame++) {
        await clock.runFor(10);
        expect(app.shows("id:diffViewport")).toBe(true);
        expect(app.shows("id:diffPreviewPlaceholder")).toBe(false);
        expect(app.shows("id:historyDetailPlaceholder")).toBe(false);
      }
      expect(app.texts()).toContain(id + " · Tender_2");
    }
  }
});
