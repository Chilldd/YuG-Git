import { expect, open, test } from "nsh/test";

const launch = async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "windows", reducedMotion: true });
  await app.waitFor("id:overviewPage");
  await app.press("id:tabChanges");
  return app;
};

async function switchIntegrationRepo(app: Awaited<ReturnType<typeof launch>>, id: string) {
  await app.press("id:repos");
  await app.waitFor("id:repoItem-" + id);
  await app.press("id:repoItem-" + id);
}

test("切换关联工作树时隔离勾选与差异，锁占用保留草稿", async () => {
  const app = await launch();
  await app.waitFor("id:overviewFile-A.txt");
  await app.waitFor("预览提交 (1)");
  await app.press("id:overviewFile-B.txt");
  await app.waitFor("修改后 · 工作区");
  await app.waitFor("+1");
  await app.press("id:勾选 A.txt");
  await app.press("id:勾选 B.txt");
  await app.press("id:勾选 中文 [1].txt");
  await app.type("id:message", "主工作树提交");
  await app.press("id:repos");
  await app.press("id:pin-linked");
  await app.waitFor("id:unpin-linked");
  await app.press("id:repoItem-linked");
  await app.waitFor("id:overviewFile-B.txt");
  await app.waitFor("预览提交 (0)");
  await app.waitFor("+2");
  await app.press("全选");
  await app.type("id:message", "关联草稿");
  await switchIntegrationRepo(app, "primary");
  await app.waitFor("预览提交 (2)");
  await app.waitFor("id:overviewFile-A.txt");
  await app.type("id:message", "");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("主工作树提交");
  await app.press("id:confirmCommit");
  await app.waitUntil(() => app.texts().some(t => t.includes("Git 锁文件存在")));
});

test("重开后读取置顶和两份草稿，只提交主工作树勾选的文件", async () => {
  const app = await launch();
  await app.waitFor("id:overviewFile-A.txt");
  await switchIntegrationRepo(app, "linked");
  await app.waitFor("预览提交 (1)");
  await app.press("id:submit");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("关联草稿");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("确认提交"));
  await switchIntegrationRepo(app, "primary");
  await app.waitFor("预览提交 (2)");
  await app.type("id:message", "");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("主工作树提交");
  await app.press("id:confirmCommit");
  await app.waitUntil(() => app.texts().some(t => t.includes("内容一致")));
  await app.press("查看历史");
  await app.waitFor("主工作树提交");
  await app.waitFor("id:file-B.txt");
  await app.waitFor("修改后 · 当前提交");
  expect(app.shows("id:file-A.txt")).toBe(false);
  await app.press("id:file-中文 [1].txt");
  await app.waitFor("新增文件 · 展示完整内容");
  await app.waitFor("特殊路径");
});

test("单文件撤销可还原暂存改动、删除未跟踪文件并清理草稿勾选", async () => {
  const app = await launch();
  await app.waitFor("id:overviewFile-A.txt");
  await app.waitFor("id:overviewFile-temp.txt");

  // 撤销主工作树已暂存的 A.txt
  await app.press("id:overviewFile-A.txt");
  await app.waitFor("staged");
  await app.waitFor("id:discardFile");
  await app.press("id:discardFile");
  await app.waitFor("将丢弃该文件的全部未提交改动（含已暂存部分），此操作无法恢复。");
  await app.press("id:confirmDiscard");
  await app.waitUntil(() => !app.shows("id:overviewFile-A.txt"));
  await app.waitFor("已撤销改动 · A.txt");

  // 撤销主工作树未跟踪的 temp.txt
  await app.press("id:overviewFile-temp.txt");
  await app.waitFor("discard me");
  await app.waitFor("id:discardFile");
  await app.press("id:discardFile");
  await app.waitFor("将永久删除该新增文件，此操作无法恢复。");
  await app.press("id:confirmDiscard");
  await app.waitUntil(() => !app.shows("id:overviewFile-temp.txt"));
  await app.waitFor("工作区干净，暂无未提交改动");

  // 切到关联工作树，撤销原本已勾选在草稿中的 B.txt
  await switchIntegrationRepo(app, "linked");
  await app.waitFor("id:overviewFile-B.txt");
  await app.waitFor("预览提交 (1)");
  await app.waitFor("linked edit");
  await app.waitFor("id:discardFile");
  await app.press("id:discardFile");
  await app.waitFor("id:confirmDiscard");
  await app.press("id:confirmDiscard");
  await app.waitUntil(() => !app.shows("id:overviewFile-B.txt"));
  await app.waitFor("工作区干净，暂无未提交改动");
});

test("远端同步、暂存创建弹出与新建切换分支真实闭环", async () => {
  const app = await launch();
  await switchIntegrationRepo(app, "primary");
  await app.waitFor("id:overviewFile-stash-me.txt");

  // 1. 发布推送 main 到本地裸仓远端并获取
  await app.press("id:push");
  await app.waitFor("id:confirmAction");
  await app.press("id:confirmAction");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已推送") || t.includes("已发布")));
  await app.press("id:fetch");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已获取") || t.includes("最新")));

  // 2. 打开暂存箱主页面（默认勾选包含未跟踪文件），创建暂存并弹出恢复
  await app.press("id:tabStash");
  await app.waitFor("id:stashPage");
  await app.type("id:stashMessageInput", "端到端暂存");
  await app.press("id:createStashBtn");
  await app.waitFor("id:stashItem-0");
  await app.press("id:popStash-0");
  await app.waitFor("id:confirmPopStash");
  await app.press("id:confirmPopStash");
  await app.waitUntil(() => !app.shows("id:stashItem-0"));
  await app.press("id:tabChanges");
  await app.waitFor("id:overviewFile-stash-me.txt");

  // 3. 打开分支弹层新建并切换到 feat-e2e
  await app.press("id:branch");
  await app.waitFor("id:新建分支");
  await app.press("id:新建分支");
  await app.waitFor("id:newBranch");
  await app.type("id:newBranch", "feat-e2e");
  await app.press("id:createBranchSubmit");
  await app.waitUntil(() => app.texts().some((t) => t.includes("feat-e2e")));
});

test("桥接契约覆盖仓库读写、历史、监听与无效请求", async () => {
  const app = await open("./BridgeContracts.tsx", { platform: "windows" });
  await app.waitUntil(() => app.texts().some(text => text === "原生桥接契约通过" || text.startsWith("桥接失败")));
  expect(app.texts()).toContain("原生桥接契约通过");
});
