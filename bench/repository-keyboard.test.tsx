import { open, test } from "nsh/test";

// 用 Windows 实窗验证点击后的原生焦点及方向键分发。
test("刷新仓库清单后焦点保留在标签栏，方向键可连续切换项目", async () => {
  const app = await open("../tests/MockApp.tsx", { platform: "windows", width: 1440, height: 800 });
  await app.waitFor("id:repoTab-yug-admin");
  await app.press("id:repoTab-yug-admin");
  await app.waitFor("yug-admin · Tender_2");
  await app.keyboard.press("ArrowRight");
  await app.waitFor("yug-git · Tender_2");
  await app.keyboard.press("ArrowLeft");
  await app.waitFor("yug-admin · Tender_2");
});
