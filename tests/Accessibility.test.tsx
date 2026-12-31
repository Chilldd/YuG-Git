import { expect, open, test, type AccessibilityNode } from "nsh/test";

const TENDER = "src/Application/Services/TenderSubmissionService.cs";
const CONTROLLER = "src/WebApi/Controllers/BidController.cs";

function collectNodes(node: AccessibilityNode | null, out: AccessibilityNode[] = []): AccessibilityNode[] {
  if (!node) return out;
  out.push(node);
  for (const child of node.children) collectNodes(child, out);
  return out;
}

async function start(options?: { fontScale?: number; colorScheme?: "light" | "dark" }) {
  const app = await open("./MockApp.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    ...options,
  });
  await app.waitFor("id:overviewPage");
  await app.press("id:tabChanges");
  await app.waitFor("id:overviewFile-" + TENDER);
  return app;
}

test("按钮无障碍名称与可见标签一致，不因提示文案被覆盖", async () => {
  const app = await start();

  const submitNode = app.accessibility("id:submit");
  expect(submitNode?.role).toBe("button");
  expect(submitNode?.name).toContain("预览提交 (0)");
  expect(submitNode?.name).not.toContain("先预览选中的文件");

  const pullNode = app.accessibility("id:pull");
  const pushNode = app.accessibility("id:push");
  expect(pullNode?.name).toContain("拉取");
  expect(pushNode?.name).toContain("推送 1");
  expect(pullNode?.name).not.toBe(pushNode?.name);

  await app.press("id:tabHistory");
  await app.waitFor("id:copyCommitSha");
  const shaNode = app.accessibility("id:copyCommitSha");
  expect(shaNode?.name).toMatch(/^复制提交 [0-9a-f]{7}$/i);
});

test("交互控件与复选框满足 24px 最小点击热区", async () => {
  const app = await start();

  const targets = [
    "id:全选",
    "id:勾选 " + CONTROLLER,
    "id:overviewFileMenu-" + TENDER,
    "id:diffPath",
    "id:layoutTrigger",
    "id:themeTrigger",
    "role:radio[并排]",
    "role:radio[统一]",
  ];
  for (const selector of targets) {
    const box = app.layout(selector);
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
  }

  await app.press("id:tabHistory");
  await app.waitFor("id:copyCommitSha");
  const shaBox = app.layout("id:copyCommitSha");
  expect(shaBox).not.toBeNull();
  expect(shaBox!.width).toBeGreaterThanOrEqual(24);
  expect(shaBox!.height).toBeGreaterThanOrEqual(24);
});

test("输入框、对话框、章节标题与状态码具备完整语义与实时区域", async () => {
  const app = await start();

  // 输入框与搜索框均具备无障碍名称
  expect(app.accessibility("id:message")?.name).toBe("提交说明");
  await app.press("id:按文件名过滤");
  await app.waitFor("id:filter");
  expect(app.accessibility("id:filter")?.name).toBe("按文件名过滤");
  await app.press("id:按文件名过滤");

  // 章节标题使用 header 角色，DiffStat 与 StatusCodeMark 输出中文描述
  const tree = collectNodes(app.accessibility());
  expect(tree.some((n) => n.role === "header" && n.name === "改动文件")).toBe(true);
  expect(tree.some((n) => n.name.includes("新增 ") && n.name.includes("删除 "))).toBe(true);

  // 新建分支非法输入时触发带 alert 角色的错误提示
  await app.press("id:branch");
  await app.waitFor("id:新建分支");
  await app.press("id:新建分支");
  await app.waitFor("id:newBranch");
  expect(app.accessibility("id:newBranch")?.name).toBe("新分支名称");
  await app.type("id:newBranch", "bad name");
  await app.press("id:createBranchSubmit");
  await app.waitFor("id:createBranchError");
  expect(app.accessibility("id:createBranchError")?.role).toBe("alert");
  await app.keyboard.press("Escape");

  // 提交预览对话框具备 alertdialog 角色、标题名称、描述与内部 header 标题
  await app.press("id:勾选 " + CONTROLLER);
  await app.type("id:message", "语义核验");
  await app.press("id:submit");
  await app.waitFor("id:confirmCommit");
  const previewDialog = app.accessibility("id:commitPreview");
  expect(previewDialog?.role).toBe("alertdialog");
  expect(previewDialog?.name).toContain("提交到 Tender_2");
  expect(previewDialog?.description).toContain("共 1 个文件");
  expect(collectNodes(previewDialog).some((n) => n.role === "header" && n.name.includes("提交到 Tender_2"))).toBe(
    true,
  );
  await app.press("取消");
});

test("页签、目录树、分段开关与可选行暴露完整语义状态且隐藏纯装饰画布", async () => {
  const app = await start();

  expect(app.accessibility("id:tabOverview")?.role).toBe("tab");
  expect(app.accessibility("id:tabOverview")?.selected).toBe(false);
  expect(app.accessibility("id:tabChanges")?.role).toBe("tab");
  expect(app.accessibility("id:tabChanges")?.selected).toBe(true);
  expect(app.accessibility("id:tabHistory")?.role).toBe("tab");
  expect(app.accessibility("id:tabHistory")?.selected).toBe(false);
  expect(app.accessibility("id:tabStash")?.role).toBe("tab");
  expect(app.accessibility("id:tabStash")?.selected).toBe(false);

  // 可选文件行暴露 selected 状态
  expect(app.accessibility("id:overviewFile-" + TENDER)?.selected).toBe(true);
  expect(app.accessibility("id:overviewFile-" + CONTROLLER)?.selected).toBe(false);

  // 切换到目录树后目录行暴露 treeitem 与 expanded 状态
  await app.press("id:切换目录树 / 扁平列表");
  await app.waitFor("id:treeDir-src");
  const dirNode = app.accessibility("id:treeDir-src");
  expect(dirNode?.role).toBe("treeitem");
  expect(dirNode?.expanded).toBe(true);
  expect(dirNode?.name).toContain("src");
  await app.press("id:treeDir-src");
  expect(app.accessibility("id:treeDir-src")?.expanded).toBe(false);
  await app.press("id:treeDir-src");
  expect(app.accessibility("id:treeDir-src")?.expanded).toBe(true);

  // 历史提交行包含分支与父提交拓扑描述，且提交图画布对读屏器隐藏
  await app.press("id:tabHistory");
  await app.waitFor("id:copyCommitSha");
  const historyNodes = collectNodes(app.accessibility());
  expect(
    historyNodes.some((n) => n.role === "button" && n.selected && n.name.includes("轨道 1") && n.name.includes("父提交")),
  ).toBe(true);
  // 装饰图标与提交图画布不应作为无名 image 节点出现
  expect(historyNodes.filter((n) => n.role === "image" && !n.name)).toEqual([]);
});

test("文件行操作菜单与分栏尺寸调整均支持非拖拽、非右键可达操作", async () => {
  const app = await start();

  // 文件行操作菜单：无需右键即可复制路径或撤销改动
  await app.press("id:overviewFileMenu-" + TENDER);
  await app.waitFor("复制路径");
  await app.press("复制路径");
  await app.waitFor("已复制 · " + TENDER);

  // 底部布局弹层支持单点调整与重置侧栏宽度
  const initialWidth = app.layout("id:sidebar")!.width;
  await app.press("id:layoutTrigger");
  await app.waitFor("id:widenSidebar");
  await app.press("id:widenSidebar");
  expect(app.layout("id:sidebar")!.width).toBeGreaterThan(initialWidth);
  await app.press("id:resetSidebar");
  expect(app.layout("id:sidebar")!.width).toBe(260);
  await app.keyboard.press("Escape");

  // 键盘快捷键同样可调整并重置侧栏宽度
  await app.keyboard.press("Alt+Shift+]");
  expect(app.layout("id:sidebar")!.width).toBeGreaterThan(260);
  await app.keyboard.press("Alt+Shift+0");
  expect(app.layout("id:sidebar")!.width).toBe(260);
});

test("推送与合并需经二次确认，且提交快捷键仅在提交区聚焦时生效", async () => {
  const app = await start();

  // 顶部推送按钮需经二次确认：取消不推送，确认才推送
  expect(app.accessibility("id:push")?.name).toContain("推送 1");
  await app.press("id:push");
  await app.waitFor("id:confirmDialog");
  expect(app.accessibility("id:confirmDialog")?.role).toBe("alertdialog");
  await app.press("取消");
  expect(app.shows("id:confirmDialog")).toBe(false);
  expect(app.accessibility("id:push")?.name).toContain("推送 1");
  await app.press("id:push");
  await app.waitFor("id:confirmAction");
  await app.press("id:confirmAction");
  await app.waitUntil(() => app.texts().some((line) => line.includes("推送成功")));

  // 焦点不在 CommitPanel 时，Ctrl+Enter 不应误触发提交预览
  await app.press("id:勾选 " + CONTROLLER);
  await app.type("id:message", "作用域验证");
  await app.press("id:overviewFile-" + CONTROLLER);
  await app.keyboard.press("Control+Enter");
  expect(app.shows("id:commitPreview")).toBe(false);

  // 焦点回到 CommitPanel 内输入框后，Ctrl+Enter 正常打开预览
  await app.type("id:message", "");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("id:confirmCommit");
  await app.press("取消");
});

test("200% 文本缩放下历史元数据可自适应行高并可通过详情浮层查看完整信息", async () => {
  const app = await start({ fontScale: 2 });
  await app.press("id:tabHistory");
  await app.waitFor("id:commitMetaDetail");

  await app.press("id:commitMetaDetail");
  await app.waitFor("提交元数据");
  expect(app.texts().some((line) => line.startsWith("SHA："))).toBe(true);
  await app.keyboard.press("Escape");
});

test("底部快捷键参考与主题触发器显示当前状态并支持键盘打开关闭", async () => {
  const app = await start();

  await app.press("id:themeTrigger");
  await app.waitFor("id:themeOption-dark");
  await app.press("id:themeOption-dark");
  await app.waitUntil(() => app.accessibility("id:themeTrigger")?.name.includes("深色") === true);
  await app.keyboard.press("Escape");
  await app.waitFor("id:themeOption-dark", { state: "gone" });

  await app.press("id:layoutTrigger");
  await app.waitFor("id:shortcutsTrigger");
  await app.press("id:shortcutsTrigger");
  await app.waitFor("id:shortcutsDialog");
  expect(app.texts()).toContain("快捷键参考");
  await app.keyboard.press("Escape");
  await app.waitFor("id:shortcutsDialog", { state: "gone" });
});

test("字符快捷键 ? 不再全局触发快捷键参考，Ctrl+/ 仍可打开", async () => {
  const app = await start();

  await app.keyboard.press("Shift+/");
  expect(app.shows("id:shortcutsDialog")).toBe(false);

  await app.keyboard.press("Control+/");
  await app.waitFor("id:shortcutsDialog");
  expect(app.texts()).toContain("快捷键参考");
  await app.keyboard.press("Escape");
  await app.waitFor("id:shortcutsDialog", { state: "gone" });
});

test("侧栏分支操作菜单非悬停可达、目录树支持左右键折叠展开、模态框拦截全局快捷键", async () => {
  const app = await start();

  // 1. 侧栏非当前分支操作菜单始终挂载在焦点树中，无需悬停即可打开
  await app.waitFor("id:sideBranchMenu-master");
  await app.press("id:sideBranchMenu-master");
  await app.waitFor("id:sideMergeBranch-master");
  await app.keyboard.press("Escape");

  // 2. 目录树模式支持 ArrowLeft / ArrowRight 折叠与展开目录
  await app.press("id:切换目录树 / 扁平列表");
  await app.waitFor("id:treeDir-src");
  await app.press("id:treeDir-src");
  expect(app.accessibility("id:treeDir-src")?.expanded).toBe(false);
  await app.keyboard.press("ArrowRight");
  await app.waitUntil(() => app.accessibility("id:treeDir-src")?.expanded === true);
  await app.keyboard.press("ArrowLeft");
  await app.waitUntil(() => app.accessibility("id:treeDir-src")?.expanded === false);

  // 3. 模态确认对话框打开期间，全局切页快捷键不应穿透操作背后页面
  await app.press("id:push");
  await app.waitFor("id:confirmDialog");
  await app.keyboard.press("Control+3");
  expect(app.shows("id:confirmDialog")).toBe(true);
  expect(app.shows("id:historyHeader")).toBe(false);
  await app.press("取消");
  await app.waitFor("id:confirmDialog", { state: "gone" });

  // 4. 概览页在工作区存在未提交改动时准确提示待审阅，不谎报工作区干净
  await app.press("id:tabOverview");
  await app.waitFor("id:overviewAttention-dirty");
  expect(app.shows("id:overviewAllReady")).toBe(false);
});
