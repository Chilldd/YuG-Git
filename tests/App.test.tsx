import { expect, open, test } from "nsh/test";

const TENDER = "src/Application/Services/TenderSubmissionService.cs";
const CONTROLLER = "src/WebApi/Controllers/BidController.cs";
const PDF_EXPORTER = "src/Infrastructure/Export/BidPdfExporter.cs";

async function start() {
  const app = await open("./MockApp.tsx", { width: 1280, height: 800, platform: "windows", reducedMotion: true });
  await app.waitFor("id:overviewPage");
  await app.press("id:tabChanges");
  await app.waitFor("id:overviewFile-" + TENDER);
  return app;
}

test("默认打开概览页，支持待处理事项展开、最近提交直跳历史与暂存箱独立页面", async () => {
  const app = await open("./MockApp.tsx", { width: 1280, height: 800, platform: "windows", reducedMotion: true });
  await app.waitFor("id:overviewPage");
  expect(app.accessibility("id:tabOverview")?.selected).toBe(true);
  await app.waitFor("id:overviewAttentionPanel");
  await app.waitFor("id:overviewRecentCommits");
  // 点击概览页「前往审阅与提交」直跳改动页
  await app.press("id:overviewQuickChanges");
  await app.waitFor("id:overviewFile-" + TENDER);
  // 通过侧栏进入暂存箱第 5 主页面
  await app.press("id:tabStash");
  await app.waitFor("id:stashPage");
  expect(app.accessibility("id:tabStash")?.selected).toBe(true);
  // 回到概览页点击「全部历史」直跳历史页
  await app.press("id:tabOverview");
  await app.waitFor("id:overviewGoHistory");
  await app.press("id:overviewGoHistory");
  await app.waitFor("id:historyHeader");
});

test("调整左栏宽度时持久保存并可重置默认值", async () => {
  const app = await start();
  expect(app.layout("id:sidebar")!.width).toBe(260);
  await app.keyboard.press("Alt+Shift+]");
  await app.keyboard.press("Alt+Shift+]");
  expect(app.layout("id:sidebar")!.width).toBeGreaterThan(295);
  await app.keyboard.press("Alt+Shift+0");
  expect(app.layout("id:sidebar")!.width).toBe(260);
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").left === 260);
});

test("连续切换同语言文件后字符串仍保留语法高亮", async () => {
  const app = await start();
  const color = (text: string) => app.spanStyle("text:" + text).color;
  await app.waitUntil(() => app.texts().some((line) => line.includes("标段不存在")));
  await app.waitUntil(() => color("标段不存在") !== color("InvalidOperationException"));
  const stringColor = color("标段不存在");
  await app.press("id:overviewFile-" + PDF_EXPORTER);
  await app.waitUntil(() => app.texts().some((line) => line.includes("投标摘要")));
  await app.waitUntil(() => color("投标摘要") === stringColor);
  await app.press("id:overviewFile-" + TENDER);
  await app.waitUntil(() => app.texts().some((line) => line.includes("标段不存在")));
  await app.waitUntil(() => color("标段不存在") === stringColor);
});

test("差异布局用方向键切换后焦点跟随选项，回车不会切回旧布局", async () => {
  const app = await start();
  await app.press("统一");
  await app.keyboard.press("ArrowLeft");
  await app.waitFor("修改前 · HEAD");
  await app.keyboard.press("Enter");
  expect(app.shows("修改前 · HEAD")).toBe(true);
  await app.keyboard.press("ArrowRight");
  await app.waitFor("修改前 · HEAD", { state: "gone" });
});

test("改动、并排与统一、撤销二次确认", async () => {
  const app = await start();
  await app.press("统一");
  await app.press("换行");
  await app.press("并排");
  await app.press("id:toggleFullContext");
  await app.waitUntil(() => app.accessibility("id:toggleFullContext")?.name === "恢复默认上下文");
  await app.press("id:overviewFile-" + PDF_EXPORTER);
  await app.waitFor("新增文件 · 展示完整内容");
  await app.press("id:discardFile");
  await app.waitFor("id:confirmDiscard");
  await app.keyboard.press("Enter");
  await app.waitFor("id:confirmDiscard", { state: "gone" });
  await app.keyboard.press("Enter");
  await app.waitFor("id:confirmDiscard");
  await app.press("id:confirmDiscard");
  await app.waitFor("已撤销改动 · " + PDF_EXPORTER);
  expect(app.texts()).not.toContain("BidPdfExporter.cs");
});

test("过滤不改变勾选，提交后历史和领先数同步", async () => {
  const app = await start();
  await app.press("勾选 " + CONTROLLER);
  expect(app.texts()).toContain("已选 1/6");
  await app.press("id:按文件名过滤");
  await app.type("id:filter", "Legacy");
  await app.waitFor("1 / 共 6");
  expect(app.texts()).toContain("1 / 共 6");
  expect(app.texts()).toContain("已选 1/6");
  await app.type("id:filter", "");
  await app.type("id:message", "调整提交校验");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("提交到 Tender_2");
  await app.press("id:confirmCommit");
  await app.waitUntil(() =>
    app.texts().some((line) => line.includes("已提交") && line.includes("内容一致")),
  );
  expect(app.accessibility("id:push")?.name).toContain("推送 2");
  await app.press("id:tabHistory");
  await app.waitFor("当前分支");
  await app.waitFor("调整提交校验");
  await app.press("id:historyScopeSelect");
  await app.press("全部分支");
  await app.type("id:historySearch", "林远");
  await app.waitFor("优化评标专家抽取超时重试逻辑");
});

test("仓库切换保留草稿并可用于提交预览", async () => {
  const app = await start();
  await app.type("id:message", "草稿");
  await app.press("id:repos");
  await app.waitFor("id:repoItem-yug-admin");
  await app.press("id:repoItem-yug-admin");
  await app.waitUntil(() => app.texts().includes("yug-admin"));
  await app.press("id:repos");
  await app.waitFor("id:repoItem-yug-tender");
  await app.press("id:repoItem-yug-tender");
  await app.waitUntil(() => app.texts().includes("yug-tender"));
  await app.waitFor("勾选 " + CONTROLLER);
  await app.press("勾选 " + CONTROLLER);
  await app.press("id:submit");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("草稿");
  await app.press("取消");
  expect(app.shows("id:commitPreview")).toBe(false);
});

test("快速切换以最后选择为准，远程失败保留状态", async () => {
  const app = await start();
  await app.press("id:repos");
  await app.waitFor("id:repoItem-yug-admin");
  await app.press("id:repoItem-yug-admin");
  await app.press("id:repos");
  await app.waitFor("id:repoItem-yug-git");
  await app.press("id:repoItem-yug-git");
  await app.waitUntil(() => app.texts().includes("yug-git"));
  await app.press("id:repos");
  await app.waitFor("id:repoSearch");
  await app.type("id:repoSearch", "lgcy");
  await app.press("legacy-sync");
  await app.waitUntil(() => app.texts().includes("legacy-sync"));
  await app.press("id:pull");
  await app.waitFor("远程连接超时，模拟仓库 legacy-sync 当前离线");
  expect(app.accessibility("id:pull")?.name).toContain("拉取 2");
});

test("持久化主题，未选文件禁止提交", async () => {
  const app = await start();
  await app.press("id:themeTrigger");
  await app.waitFor("id:themeOption-dark");
  await app.press("id:themeOption-dark");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "dark");
  await app.keyboard.press("Escape");
  expect(app.texts()).toContain("已选 0/6");
  expect(app.texts()).not.toContain("请先勾选要提交的文件并填写提交说明");
  await app.hover("id:submit");
  await app.waitFor("id:tooltipBubble");
  expect(app.texts()).toContain("请先勾选要提交的文件并填写提交说明");
  await expect(app.press("id:submit")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
});

test("黑白主题预设支持实时切换、跟随系统并兼容旧浅色/暖色偏好", async () => {
  const app = await open("./MockApp.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    storage: { preferences: JSON.stringify({ theme: "warm" }) },
  });
  await app.waitFor("id:overviewPage");
  expect(app.accessibility("id:themeTrigger")?.name).toContain("白色");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "white");
  await app.press("id:themeTrigger");
  await app.waitFor("id:themeOption-white");
  expect(app.layout("id:themeOption-white")!.width).toBeGreaterThan(80);
  expect(app.accessibility("id:themeOption-white")?.selected).toBe(true);
  expect(app.accessibility("id:themeFollowSystem")?.selected).toBe(false);

  await app.press("id:themeOption-dark");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "dark");
  expect(app.accessibility("id:themeOption-dark")?.selected).toBe(true);
  expect(app.accessibility("id:themeTrigger")?.name).toContain("深色");

  await app.press("id:themeFollowSystem");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "system");
  expect(app.accessibility("id:themeFollowSystem")?.selected).toBe(true);
  expect(app.accessibility("id:themeOption-white")?.selected).toBe(false);
  expect(app.accessibility("id:themeOption-dark")?.selected).toBe(false);
  expect(app.accessibility("id:themeTrigger")?.name).toContain("跟随系统");

  await app.press("id:themeOption-white");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "white");
  expect(app.accessibility("id:themeOption-white")?.selected).toBe(true);
  await app.press("id:themeFollowSystem");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "system");
  expect(app.accessibility("id:themeTrigger")?.name).toContain("跟随系统");
});

test("跟随系统在深色外观下解析为深色主题，并仍可切回浅色预设", async () => {
  const app = await open("./MockApp.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    colorScheme: "dark",
  });
  await app.waitFor("id:overviewPage");
  expect(app.accessibility("id:themeTrigger")?.name).toContain("跟随系统");
  expect(app.accessibility("id:themeTrigger")?.name).toContain("深色");
  await app.press("id:themeTrigger");
  await app.waitFor("id:themeOption-dark");
  expect(app.accessibility("id:themeFollowSystem")?.selected).toBe(true);
  expect(app.accessibility("id:themeOption-dark")?.selected).toBe(false);
  await app.press("id:themeOption-white");
  await app.waitUntil(() => JSON.parse(app.storage().preferences ?? "{}").theme === "white");
  expect(app.accessibility("id:themeOption-white")?.selected).toBe(true);
  expect(app.accessibility("id:themeFollowSystem")?.selected).toBe(false);
});

test("追加提交需要确认，提交并推送清空领先数", async () => {
  const app = await start();
  await app.press("id:更多提交方式");
  await app.waitFor("追加到上次提交 (Amend)");
  await app.press("追加到上次提交 (Amend)");
  await app.type("id:message", "追加校验");
  await app.press("id:submit");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("追加到上次提交 (Amend) · Tender_2");
  await app.press("取消");
  expect(app.shows("id:commitPreview")).toBe(false);
  expect(app.texts()).toContain("预览追加提交 (0)");
  await app.press("勾选 src/WebApi/Controllers/BidController.cs");
  await app.type("id:message", "");
  await app.keyboard.press("Control+Shift+Enter");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("提交并推送到 Tender_2");
  await app.press("id:confirmCommit");
  await app.waitUntil(() => app.texts().some((line) => line.includes("并推送至 origin/Tender_2")));
  expect(app.accessibility("id:push")?.name).not.toContain("推送 1");
});

test("分支创建与删除确认，弹层关闭", async () => {
  const app = await start();
  await app.press("id:branch");
  await app.waitFor("id:新建分支");
  await app.press("id:新建分支");
  await app.waitFor("id:newBranch");
  await app.type("id:newBranch", "feature/demo");
  await app.press("创建");
  await app.waitFor("已新建并切换到分支 feature/demo");
  await app.press("id:branch");
  await app.waitFor("master");
  await app.waitFor("id:branch-master");
  await app.hover("id:branch-master");
  await app.waitFor("id:删除分支 master");
  await app.press("id:删除分支 master");
  await app.press("取消");
  await app.press("id:branch");
  await app.waitFor("master");
  expect(app.texts()).toContain("master");
  await app.keyboard.press("Escape");
});

test("全选切换与仓库置顶星标实时响应", async () => {
  const app = await start();
  expect(app.texts()).toContain("已选 0/6");
  await app.press("id:全选");
  expect(app.texts()).toContain("已选 6/6");
  expect(app.texts()).toContain("预览提交 (6)");
  await app.press("id:全选");
  expect(app.texts()).toContain("已选 0/6");
  await app.press("id:全选");
  expect(app.texts()).toContain("已选 6/6");
  await app.press("id:repos");
  await app.waitFor("id:pin-bid-report-svc");
  await app.press("id:pin-bid-report-svc");
  await app.waitFor("id:unpin-bid-report-svc");
  expect(JSON.parse(app.storage().preferences ?? "{}").pins).toBeUndefined();
  await app.press("id:unpin-bid-report-svc");
  await app.waitFor("id:pin-bid-report-svc");
});

test("文件列表总数与提交区已选计数口径清晰，过滤与空状态准确，历史可复制 SHA", async () => {
  const app = await start();
  expect(app.texts()).toContain("6");
  expect(app.texts()).toContain("已选 0/6");
  await app.press("id:overviewFile-" + CONTROLLER);
  expect(app.texts()).toContain("6");
  await app.press("勾选 " + CONTROLLER);
  expect(app.texts()).toContain("已选 1/6");
  await app.press("id:按文件名过滤");
  await app.type("id:filter", "Legacy");
  await app.waitFor("1 / 共 6");
  expect(app.texts()).toContain("1 / 共 6");
  expect(app.texts()).toContain("已选 1/6");
  await app.press("id:overviewFile-src/Application/Obsolete/LegacyBidHelper.cs");
  expect(app.texts()).toContain("1 / 共 6");
  await app.type("id:filter", "NoSuchFile");
  await app.waitFor("0 / 共 6");
  expect(app.texts()).toContain("0 / 共 6");
  await app.press("id:按文件名过滤");
  await app.press("id:tabHistory");
  await app.waitFor("id:copyCommitSha");
  await app.press("id:copyCommitSha");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("已复制 · ")));
});

test("文件筛选输入防抖，清空输入立即恢复完整列表", async () => {
  const app = await open("./MockApp.tsx", {
    clock: {},
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    storage: { preferences: JSON.stringify({ tree: true }) },
  });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(400);
  await app.press("id:tabChanges");
  await clock.runFor(200);
  expect(app.texts()).toContain("6");
  await app.press("id:按文件名过滤");
  await clock.runFor(200);
  await app.type("id:filter", "Legacy");
  expect(app.texts()).toContain("6");
  expect(app.texts()).not.toContain("1 / 共 6");
  await clock.runFor(100);
  expect(app.texts()).toContain("6");
  await clock.runFor(100);
  expect(app.texts()).toContain("1 / 共 6");
  await app.press("id:清空搜索");
  await clock.runFor(0);
  expect(app.texts()).toContain("6");
  expect(app.texts()).not.toContain("1 / 共 6");
});

test("新增与删除文件使用全宽差异布局，路径按钮可复制完整路径", async () => {
  const app = await start();
  const added = "src/Infrastructure/Export/BidPdfExporter.cs";
  await app.press("id:overviewFile-" + added);
  await app.waitFor("新增文件 · 展示完整内容");
  expect(app.shows("并排")).toBe(false);
  expect(app.shows("统一")).toBe(false);
  expect(app.accessibility("id:diffPath")?.name).toBe("复制路径 " + added);
  await app.press("id:diffPath");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已复制 · " + added)));

  await app.press("id:overviewFile-src/Application/Obsolete/LegacyBidHelper.cs");
  await app.waitFor("已删除文件 · 展示删除前内容");
  expect(app.shows("并排")).toBe(false);
  expect(app.shows("统一")).toBe(false);
});

test("文件、分支、仓库与历史搜索支持清空和空结果重置", async () => {
  const app = await start();

  // 文件过滤：清空按钮恢复列表，空结果可重置筛选
  await app.press("id:按文件名过滤");
  await app.type("id:filter", "Legacy");
  await app.waitFor("1 / 共 6");
  expect(app.texts()).toContain("1 / 共 6");
  await app.waitFor("id:清空搜索");
  await app.press("id:清空搜索");
  await app.waitUntil(() => app.value("id:filter") === "");
  await app.type("id:filter", "NoSuchFile");
  await app.waitFor("未匹配到相关文件");
  await app.press("重置筛选");
  await app.waitUntil(() => app.shows("id:overviewFile-" + TENDER));
  await app.press("id:按文件名过滤");

  // 分支搜索：支持清空与无匹配重置
  await app.press("id:branch");
  await app.waitFor("id:branchSearch");
  await app.type("id:branchSearch", "no-such-branch");
  await app.waitFor("没有匹配的分支");
  await app.press("重置筛选");
  await app.waitFor("id:branch-master");
  await app.type("id:branchSearch", "master");
  await app.waitFor("id:清空搜索");
  await app.press("id:清空搜索");
  await app.waitUntil(() => app.value("id:branchSearch") === "");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:branchSearch"));

  // 仓库搜索：支持清空与无匹配重置
  await app.press("id:repos");
  await app.waitFor("id:repoSearch");
  await app.type("id:repoSearch", "no-such-repo");
  await app.waitFor("未匹配到仓库");
  await app.press("重置筛选");
  await app.waitFor("id:repoItem-yug-tender");
  await app.type("id:repoSearch", "yug-tender");
  await app.waitFor("id:清空搜索");
  await app.press("id:清空搜索");
  await app.waitUntil(() => app.value("id:repoSearch") === "");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:repoSearch"));

  // 历史搜索：支持清空与无匹配重置
  await app.press("id:tabHistory");
  await app.waitFor("id:copyCommitSha");
  await app.type("id:historySearch", "NoSuchCommit");
  await app.waitFor("没有匹配的提交");
  await app.press("重置筛选");
  await app.waitFor("优化评标专家抽取超时重试逻辑");
  await app.type("id:historySearch", "林远");
  await app.waitFor("id:清空搜索");
  await app.press("id:清空搜索");
  await app.waitUntil(() => app.value("id:historySearch") === "");
});

test("当前差异可从更多操作复制，状态栏不展示整份补丁", async () => {
  const app = await start();
  await app.press("id:overviewFile-" + TENDER);
  await app.waitFor("id:diffHeaderOverflow");
  await app.press("id:diffHeaderOverflow");
  await app.waitFor("id:copyDiffMenuItem");
  await app.press("id:copyDiffMenuItem");
  await app.waitUntil(() => app.texts().some((line) => line === "已复制 · 差异 · " + TENDER));
});

test("差异视图支持上一处与下一处更改导航及快捷键", async () => {
  const app = await start();
  const counter = () => app.accessibility("id:diffHunkCounter")?.name;
  await app.waitFor("id:diffHunkNav");
  await app.waitFor("id:diffHunkCounter");
  await app.press("id:diffNextHunk");
  await app.waitUntil(() => /^\d+\/\d+$/.test(counter() ?? ""));
  await app.waitFor("id:diffActiveHunkHighlight");
  await app.waitFor("id:diffHunkBadge-0");
  const afterFirstNext = counter()!;
  const [firstIdx, total] = afterFirstNext.split("/").map(Number);
  expect(total).toBeGreaterThan(1);

  await app.press("id:diffNextHunk");
  const expectedNext = `${(firstIdx % total) + 1}/${total}`;
  await app.waitUntil(() => counter() === expectedNext);

  await app.press("id:diffPrevHunk");
  await app.waitUntil(() => counter() === afterFirstNext);

  await app.keyboard.press("Alt+ArrowDown");
  await app.waitUntil(() => counter() === expectedNext);

  await app.keyboard.press("Alt+ArrowUp");
  await app.waitUntil(() => counter() === afterFirstNext);
});

test("差异视图支持区域感知 Ctrl+F、浮窗搜索与常用匹配选项", async () => {
  const app = await start();
  const searchCounter = () => app.accessibility("id:diffSearchCounter")?.name;

  // 聚焦差异区域后按 Ctrl+F，应打开差异浮窗搜索而非左侧文件过滤
  await app.press("id:diffNextHunk");
  await app.keyboard.press("Control+f");
  await app.waitFor("id:diffSearchInput");

  // 验证命中文本高亮及大小写、全字与正则选项
  const beforeHighlight = app.spanStyle("text:SubmitAsync").backgroundColor;
  await app.type("id:diffSearchInput", "submit");
  await app.waitUntil(() => /^\d+\/\d+$/.test(searchCounter() ?? ""));
  await app.waitUntil(() => app.spanStyle("text:SubmitAsync").backgroundColor !== beforeHighlight);
  const insensitiveTotal = Number(searchCounter()!.split("/")[1]);
  expect(insensitiveTotal).toBeGreaterThan(1);

  // 输入关键词后直接按 Enter 跳到下一个匹配，Shift+Enter 跳回上一个匹配
  await app.keyboard.press("Enter");
  await app.waitUntil(() => searchCounter() === `2/${insensitiveTotal}`);
  await app.keyboard.press("Shift+Enter");
  await app.waitUntil(() => searchCounter() === `1/${insensitiveTotal}`);

  await app.press("id:diffSearchNext");
  await app.waitUntil(() => searchCounter() === `2/${insensitiveTotal}`);
  await app.press("id:diffSearchPrev");
  await app.waitUntil(() => searchCounter() === `1/${insensitiveTotal}`);

  // 开启区分大小写："submit" 全小写应少于不区分大小写结果
  await app.press("id:diffSearchCase");
  await app.waitUntil(() => {
    const text = searchCounter() ?? "";
    if (text === "0/0") return true;
    const m = /^1\/(\d+)$/.exec(text);
    return !!m && Number(m[1]) < insensitiveTotal;
  });
  await app.press("id:diffSearchCase");
  await app.waitUntil(() => searchCounter() === `1/${insensitiveTotal}`);

  // 开启全字匹配："submit" 不应匹配 SubmitAsync / BidSubmitted
  await app.press("id:diffSearchWord");
  await app.waitUntil(() => {
    const text = searchCounter() ?? "";
    if (text === "0/0") return true;
    const m = /^1\/(\d+)$/.exec(text);
    return !!m && Number(m[1]) < insensitiveTotal;
  });
  await app.press("id:diffSearchWord");

  // 开启正则并输入非法表达式，应安全提示而非崩溃
  await app.press("id:diffSearchRegex");
  await app.type("id:diffSearchInput", "[");
  await app.waitUntil(() => searchCounter() === "正则错误");

  // 按 Esc 无论焦点在按钮还是输入框都应关闭浮窗搜索
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("id:diffSearchInput"));
});
