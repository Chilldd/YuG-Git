import { expect, open, test } from "nsh/test";

function openScenario(scenario: string, extraStorage?: Record<string, string>) {
  return open("./WorkspaceHarness.tsx", {
    width: 1280,
    height: 800,
    platform: "windows",
    reducedMotion: true,
    clock: {},
    storage: { __workspace_scenario: scenario, ...extraStorage },
  });
}

test("首次启动空列表、打开子目录去重、尚无提交、主动刷新及禁用未支持操作", async () => {
  const app = await openScenario("firstLaunch");
  await app.waitFor("尚未打开本地 Git 仓库");
  expect(app.texts()).not.toContain("模拟受阻");
  expect(app.texts()).not.toContain("模拟冲突");
  expect(app.texts()).not.toContain("空工作区");

  await app.press("id:emptyOpenRepo");
  await app.waitFor("main · 尚无提交");
  expect(app.texts()).toContain("工作区干净，暂无未提交改动");

  // 再次从同一仓库另一个子目录打开时去重
  await app.press("id:repos");
  await app.waitFor("id:openRepo");
  await app.press("id:openRepo");
  await app.waitUntil(() => !!app.accessibility("id:repos")?.name.includes("共 1 个仓库"));

  // 主动刷新后展示真实文件原始路径、两列状态与提交资格
  await app.press("id:refresh");
  await app.waitFor("id:overviewFile-src/new name.ts");
  await app.waitFor("差异过长，仅显示前 128 KiB，统计仅包含预览部分");
  await app.waitFor("修改前 · HEAD");
  expect(app.texts()).toContain("2");
  expect(app.texts()).toContain("已选 0/1 · 共 2");
  expect(app.texts()).toContain("R");
  expect(app.texts()).toContain("MM");
  // 新差异尚未返回时，表头和正文仍应属于同一个文件。
  await app.press("id:overviewFile-two-layer.txt");
  // 标题和目录现分行显示，直接检查文件头的完整路径，避免命中同名列表行。
  await app.waitUntil(() => app.accessibility("id:diffPath")?.name === "复制路径 src/new name.ts");
  expect(app.texts()).toContain("src");
  expect(app.texts()).toContain("old");
  await app.waitFor("暂存区和工作区都有变化，请先在外部整理暂存内容");
  expect(app.accessibility("id:diffPath")?.name).toBe("复制路径 two-layer.txt");
  expect(app.accessibility("id:overviewFile-two-layer.txt")?.selected).toBe(true);
  expect(app.texts()).toContain("2");
  expect(app.texts()).toContain("暂不可按文件提交");

  await app.press("已暂存");
  await app.press("未暂存");
  await app.waitFor("工作区版本");
  await app.wait(210);
  expect(app.texts()).not.toContain("暂存版本");
  await app.press("全选");
  await app.waitFor("预览提交 (1)");
  expect(app.texts()).toContain("已选 1/1 · 共 2");
  await app.press("全选");
  await app.press("id:refresh");
  await app.waitFor("预览提交 (0)");

  // 未选文件时提交按钮与快捷键均不触发预览
  await expect(app.press("id:submit")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.keyboard.press("Control+Enter");
  await app.keyboard.press("Control+Shift+Enter");
  expect(app.shows("id:confirmCommit")).toBe(false);
  expect(app.texts()).toContain("two-layer.txt");
});

test("Git 不可用与配置读取失败可展示原因并重试恢复", async () => {
  const missingGit = await openScenario("gitUnavailable");
  await missingGit.waitUntil(() =>
    missingGit.texts().some((t) => t.includes("未找到本机 Git 可执行文件")),
  );
  await missingGit.press("id:retryGit");
  await missingGit.waitUntil(() => !missingGit.texts().some((t) => t.includes("未找到本机 Git")));

  const badSettings = await openScenario("settingsFailed");
  await badSettings.waitFor("设置文件 JSON 损坏");
  expect(badSettings.texts()).not.toContain("工作区干净，暂无未提交改动");
  await badSettings.press("id:retryAction");
  await badSettings.waitFor("工作区干净，暂无未提交改动");
});

async function switchRepo(app: Awaited<ReturnType<typeof open>>, id: string) {
  await app.press("id:repos");
  await app.waitFor("id:repoItem-" + id);
  await app.press("id:repoItem-" + id);
}

test("分离 HEAD 与上游数量未知、已知为零、领先落后分别清晰展示", async () => {
  const app = await openScenario("detachedAndUpstream");
  await app.waitFor("分离 HEAD · a1b2c3d");
  expect(app.texts()).toContain("当前处于分离 HEAD 状态（a1b2c3d），提交功能只读");
  expect(app.texts()).not.toContain("暂不可按文件提交");

  await switchRepo(app, "wt-unknown");
  await app.waitFor("dev");
  await app.press("id:branch");
  await app.waitFor("origin/dev · ?");
  await app.press("id:branch");

  await switchRepo(app, "wt-zero");
  await app.waitFor("main");
  await app.press("id:branch");
  await app.waitFor("origin/main ↑0 ↓0");
  await app.press("id:branch");

  await switchRepo(app, "wt-tracked");
  await app.waitFor("release");
  await app.press("id:branch");
  await app.waitFor("origin/release ↑2 ↓1");
});

test("失效目录不伪造干净、旧偏好不覆盖置顶、支持重新定位与移除确认", async () => {
  const app = await openScenario("invalidAndRelocate", {
    preferences: JSON.stringify({ pins: ["wt-keep"], mode: "amend", theme: "dark" }),
  });
  await app.waitFor("目录不存在或不再是 Git 工作树");
  expect(app.texts()).not.toContain("工作区干净，暂无未提交改动");

  // 重新定位后恢复并保留原置顶状态
  await app.press("id:relocateCurrent");
  await app.waitFor("relocated-main");
  await app.waitFor("id:overviewFile-relocated.txt");

  // 置顶走 Rust 服务而不写入 Storage（旧 Storage 中的 pins 不覆盖 Rust 置顶）
  await app.press("id:repos");
  await app.waitFor("id:pin-wt-keep");
  await app.press("id:pin-wt-keep");
  await app.waitFor("id:unpin-wt-keep");
  expect(JSON.parse(app.storage().preferences ?? "{}").pins).toEqual(["wt-keep"]);

  // 移除确认：先取消，再确认移除
  await app.press("id:remove-wt-broken");
  await app.waitUntil(() => app.texts().some((t) => t.includes("不会删除磁盘文件")));
  await app.press("取消");
  await app.press("id:repos");
  await app.waitFor("id:remove-wt-broken");
  await app.press("id:remove-wt-broken");
  await app.waitUntil(() => app.texts().some((t) => t.includes("不会删除磁盘文件")));
  await app.press("id:confirmAction");
  await app.waitFor("keep-branch");
  await app.press("id:repos");
  expect(app.shows("id:repoItem-wt-broken")).toBe(false);
});

test("打开目录期间切换工作树，迟到的打开结果只更新仓库列表", async () => {
  const app = await openScenario("rapidSwitchAndRelocateRace");
  await app.waitFor("stale-branch-a");
  await app.press("id:repos");
  await app.press("id:openRepo");
  await switchRepo(app, "wt-b");
  await app.waitFor("branch-b");
  await app.waitUntil(() => !!app.accessibility("id:repos")?.name.includes("共 3 个仓库"));
  await app.waitFor("branch-b");
});

test("两个关联工作树快速切换与重新定位后旧响应被隔离", async () => {
  const app = await openScenario("rapidSwitchAndRelocateRace");
  // 启动后 wt-a 正在慢速读取（160ms），立即切换到 wt-b（15ms）
  await switchRepo(app, "wt-b");
  await app.waitFor("branch-b");
  await app.wait(220);
  // wt-a 迟到的旧响应不得覆盖 wt-b
  expect(app.texts()).toContain("branch-b");
  expect(app.texts()).toContain("only-in-b.txt");
  expect(app.texts()).not.toContain("only-in-a.txt");

  // 切回 wt-a（再次触发 160ms 慢读取），在旧响应返回前立刻重新定位 wt-a
  await switchRepo(app, "wt-a");
  await app.press("id:repos");
  await app.waitFor("id:relocate-wt-a");
  await app.press("id:relocate-wt-a");
  await app.waitFor("relocated-main");
  await app.wait(220);
  // 重定位前发出的慢响应不得覆盖重定位后的新概览
  expect(app.texts()).toContain("relocated-main");
  expect(app.texts()).toContain("relocated.txt");
  expect(app.texts()).not.toContain("stale-branch-a");
});

test("历史翻页失败保留已有记录，切换提交丢弃迟到的详情和补丁", async () => {
  const app = await openScenario("detachedAndUpstream");
  await app.waitFor("分离 HEAD · a1b2c3d");
  await app.press("id:tabHistory");
  await app.waitFor("id:file-合并主题.txt");
  await app.press("加载更多提交");
  await app.waitFor("分页读取失败");
  expect(app.texts()).toContain("合并主题");
  await app.press("重试加载历史");
  await app.waitFor("首次提交");
  expect(app.texts()).toContain("1");
  await app.press("修改说明");
  // 切换提交异步读取期间保留原文件计数，不闪跳 0
  expect(app.texts()).not.toContain("0");
  await app.press("首次提交");
  await app.waitFor("空目录 → 首次提交.txt");
  await app.waitFor("空目录 → 首次提交.txt");
  expect(app.shows("id:file-修改说明.txt")).toBe(false);
  await app.press("合并主题");
  await app.waitFor("2222222 → 合并主题.txt");
  await app.type("id:historySearch", "v1");
  await app.waitFor("空目录 → 首次提交.txt");
  expect(app.shows("id:submit")).toBe(false);
  expect(app.texts()).not.toContain("合并主题");
});

test("尚无提交时历史为空", async () => {
  const app = await openScenario("firstLaunch");
  await app.waitFor("id:emptyOpenRepo");
  await app.press("id:emptyOpenRepo");
  await app.waitFor("main · 尚无提交");
  await app.press("id:tabHistory");
  await app.waitFor("暂无提交");
});

async function draftScenario(message: string) {
  const app = await openScenario("rapidSwitchAndRelocateRace");
  await app.waitFor("id:overviewFile-only-in-a.txt");
  await app.press("全选");
  await app.type("id:message", message);
  await app.press("id:submit");
  return app;
}

test("提交预览取消并切换工作树后仅恢复原工作树的草稿", async () => {
  const app = await draftScenario("草稿");
  await app.waitFor("确认提交");
  const dialog = app.layout("id:commitPreview")!;
  expect(dialog.x * 2 + dialog.width).toBe(1280);
  await app.press("取消");
  await switchRepo(app, "wt-b");
  await app.waitFor("id:overviewFile-only-in-b.txt");
  await app.waitFor("预览提交 (0)");
  await switchRepo(app, "wt-a");
  await app.waitFor("预览提交 (1)");
  await app.press("id:submit");
  await app.waitFor("确认提交");
  await app.waitFor("草稿");
});

test("编辑与切换工作树均丢弃迟到的预览", async () => {
  const app = await draftScenario("慢预览");
  await app.press("全选");
  await app.wait(260);
  expect(app.shows("确认提交")).toBe(false);
  await app.press("全选");
  await app.press("id:submit");
  await switchRepo(app, "wt-b");
  await app.waitFor("id:overviewFile-only-in-b.txt");
  await app.wait(260);
  expect(app.shows("确认提交")).toBe(false);
});

test("草稿写入失败保留输入，重新定位丢弃旧预览", async () => {
  const failed = await draftScenario("无法保存");
  await failed.waitFor("确认提交");
  await failed.press("取消");
  await failed.waitFor("保存草稿失败 · 目录只读");
  await failed.press("id:submit");
  await failed.waitFor("无法保存");

  const app = await draftScenario("慢预览");
  await app.press("id:repos");
  await app.press("id:relocate-wt-a");
  await app.waitFor("relocated-main");
  await app.wait(250);
  expect(app.shows("确认提交")).toBe(false);
});

async function confirmScenario(message: string) {
  const app = await draftScenario(message);
  await app.waitFor("id:confirmCommit");
  await app.keyboard.press("Control+Enter");
  await app.press("id:confirmCommit");
  return app;
}

test("执行期间禁止切换、重复快捷键，完成后显示实际提交并刷新列表", async () => {
  const app = await confirmScenario("普通提交");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("进行中");
  expect(app.texts()).toContain("正在提交…");
  await app.press("id:repos");
  await app.waitFor("id:repoItem-wt-b");
  await expect(app.press("id:repoItem-wt-b")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.keyboard.press("Escape");
  await expect(app.press("id:branch")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await expect(app.press("id:submit")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.waitFor("已提交 abcdef0 · 内容一致");
  expect(app.texts()).toContain("成功");
  await app.waitFor("工作区干净，暂无未提交改动");
  expect(app.shows("确认提交")).toBe(false);
  await app.press("查看历史");
  await app.waitFor("合并主题");
});

test("已创建提交但刷新失败时只能重新读取，保留提交编号", async () => {
  const app = await confirmScenario("刷新失败");
  await app.waitFor("已提交 abcdef0 · 内容一致 · 刷新失败");
  await app.keyboard.press("Control+Enter");
  expect(app.shows("确认提交")).toBe(false);
  await app.press("重新读取");
  await app.waitFor("已提交 abcdef0 · 内容一致 · 已刷新");
  await app.waitFor("工作区干净，暂无未提交改动");
});

test("已创建但实际内容不同或无法核对时展示详情并等待人工核对", async () => {
  const mismatch = await confirmScenario("不一致");
  await mismatch.waitFor("已提交 abcdef0 · 与预览不一致");
  await mismatch.waitFor("已人工核对");
  expect(mismatch.texts().join(" ")).toContain("extra.txt");
  const unavailable = await confirmScenario("核对失败");
  await unavailable.waitFor("已提交 abcdef0 · 无法核对内容");
  expect(unavailable.texts().join(" ")).toContain("检查输出");
});

test("结果未知时跨工作树保留原目标与说明，核对前不允许再次提交", async () => {
  const app = await confirmScenario("通信中断");
  await app.waitFor("提交结果未知，请核对历史、暂存区和工作区");
  expect(app.texts().join(" ")).not.toContain("桥接可用后重试");
  await switchRepo(app, "wt-b");
  await app.waitFor("branch-b");
  expect(app.shows("已人工核对")).toBe(false);
  await switchRepo(app, "wt-a");
  await app.waitFor("id:overviewFile-only-in-a.txt");
  await app.keyboard.press("Control+Enter");
  expect(app.shows("确认提交")).toBe(false);
  expect(app.texts().join(" ")).toContain("D:/Repos/worktree-a");
  await app.press("已人工核对");
  await app.type("id:message", "");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("确认提交");
  await app.waitFor("通信中断");
});

test("版本变化后刷新、锁占用时提示下一步，两者都保留原草稿", async () => {
  for (const message of ["版本变化", "锁定"]) {
    const app = await confirmScenario(message);
    await app.waitFor(message === "版本变化" ? "版本已变化，请重新预览" : "提交失败");
    expect(app.texts().join(" ")).toContain("检查仓库");
    await app.wait(230);
    expect(app.shows("确认提交")).toBe(false);
    await app.press("id:submit");
    await app.waitFor("确认提交");
    await app.waitFor(message);
  }
});

test("清除草稿失败时仍显示已创建的提交", async () => {
  const app = await confirmScenario("清除失败");
  await app.waitFor("清除草稿失败 · 写入受限");
  expect(app.texts()).toContain("已提交 abcdef0 · 内容一致");
  expect(app.shows("确认提交")).toBe(false);
  // 单一状态槽收敛多条 Banner，支持溢出切换查看提交报告
  expect(app.texts()).toContain("1/2");
  await app.press("id:bannerOverflowNext");
  await app.waitFor("2/2");
  expect(app.texts()).toContain("成功");
});

test("工作区横幅切换与关闭提示后保持键盘焦点", async () => {
  const app = await confirmScenario("清除失败");
  await app.waitFor("清除草稿失败 · 写入受限");
  expect(app.texts()).toContain("1/2");

  // 用键盘切换横幅：重建后的“下一条”按钮仍保持焦点，可连续按回车浏览
  for (let i = 0; i < 11; i++) await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await app.waitFor("2/2");
  expect(app.texts()).toContain("成功");
  await app.keyboard.press("Enter");
  await app.waitFor("1/2");
  expect(app.texts()).toContain("清除草稿失败 · 写入受限");
  await app.keyboard.press("Enter");
  await app.waitFor("2/2");
  await app.keyboard.press("Enter");
  await app.waitFor("1/2");

  // 键盘聚焦关闭按钮并触发，焦点应移到剩余提交报告的首个操作按钮
  await app.keyboard.press("Shift+Tab");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => !app.shows("id:dismissNotice"));
  expect(app.texts()).not.toContain("1/2");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已复制 · abcdef0")));

  // 关闭最后一条横幅后焦点回到顶部视图标签，可继续用 Tab/Enter 切换视图
  await app.keyboard.press("Tab");
  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => !app.shows("id:copyCommitReportSha"));
  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await app.waitFor("id:historySearch");
});

test("旧工作树迟到的草稿不覆盖新输入", async () => {
  const app = await openScenario("lateDraft");
  await app.waitFor("id:repos");
  await app.wait(45);
  await switchRepo(app, "wt-b");
  await app.waitFor("id:overviewFile-only-in-b.txt");
  await app.press("全选");
  await app.type("id:message", "B 的新草稿");
  await app.wait(410);
  await app.keyboard.press("Control+Enter");
  await app.waitFor("确认提交");
  await app.waitFor("B 的新草稿");
  expect(app.texts().join(" ")).not.toContain("A 的旧草稿");
});

test("仓库切换防闪烁窗口期编辑不会覆盖目标仓库草稿与勾选", async () => {
  const app = await openScenario("draftSwitchIsolation");
  await app.waitFor("id:overviewFile-a.txt");
  await app.press("全选");
  await app.type("id:message", "A 的草稿");
  await app.waitFor("预览提交 (1)");

  // 切向慢速加载的 wt-b（220ms，处于 480ms 防闪烁窗口内，界面仍展示 wt-a 内容）
  await switchRepo(app, "wt-b");
  await app.wait(20);
  await app.press("全选");
  await app.type("id:message", "切换窗口期误输入");

  // 等待 wt-b 落定，验证 wt-b 原始草稿和勾选未被污染
  await app.waitFor("id:overviewFile-b.txt");
  expect(app.value("id:message")).toBe("B 的原始草稿");
  expect(app.texts()).toContain("预览提交 (1)");

  // 切回 wt-a，验证 wt-a 自身草稿和勾选完好保留
  await switchRepo(app, "wt-a");
  await app.waitFor("id:overviewFile-a.txt");
  expect(app.value("id:message")).toBe("A 的草稿");
  expect(app.texts()).toContain("预览提交 (1)");
});

test("快速连续切仓不会把旧仓库草稿与勾选串写到未落定的中间仓库", async () => {
  const app = await openScenario("draftSwitchIsolation");
  await app.waitFor("id:overviewFile-a.txt");

  // 先访问一次 wt-b，使其进入已缓存选择状态
  await switchRepo(app, "wt-b");
  await app.waitFor("id:overviewFile-b.txt");
  expect(app.value("id:message")).toBe("B 的原始草稿");
  expect(app.texts()).toContain("预览提交 (1)");

  // 回到 wt-a 编辑草稿与勾选
  await switchRepo(app, "wt-a");
  await app.waitFor("id:overviewFile-a.txt");
  await app.press("全选");
  await app.type("id:message", "A 独有草稿");
  await app.waitFor("预览提交 (1)");

  // 快速切向 wt-b（220ms 慢加载），在 wt-b 尚未落定时立即切向 wt-c
  await switchRepo(app, "wt-b");
  await app.wait(25);
  await switchRepo(app, "wt-c");
  await app.waitFor("id:overviewFile-c.txt");
  expect(app.value("id:message")).toBe("C 的原始草稿");
  expect(app.texts()).toContain("预览提交 (0)");

  // 再切回 wt-b，确认 wt-b 原始草稿与勾选未被 wt-a 覆盖
  await switchRepo(app, "wt-b");
  await app.waitFor("id:overviewFile-b.txt");
  expect(app.value("id:message")).toBe("B 的原始草稿");
  expect(app.texts()).toContain("预览提交 (1)");
});

test("窄窗口下预览居中，中文输入和键盘焦点在取消后恢复", async () => {
  const app = await openScenario("rapidSwitchAndRelocateRace");
  await app.waitFor("id:overviewFile-only-in-a.txt");
  await app.keyboard.press("Alt+Shift+]");
  await app.keyboard.press("Alt+Shift+]");
  await app.setViewport(920, 590);
  expect(app.layout("id:repos")!.x + app.layout("id:repos")!.width).toBeLessThanOrEqual(app.layout("id:tabs")!.x + 1);
  await app.press("全选");
  await app.type("id:message", "勾选提交验证 gy");
  await app.keyboard.press("Control+Enter");
  await app.waitFor("id:confirmCommit");
  expect(app.texts()).toContain("勾选提交验证 gy");
  const dialog = app.layout("id:commitPreview")!;
  expect(dialog.x * 2 + dialog.width).toBe(920);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("确认提交"));
  await app.keyboard.press("Control+Enter");
  await app.waitFor("id:confirmCommit");
  await app.keyboard.press("Tab");
  await app.keyboard.press("Shift+Tab");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => !app.shows("确认提交"));
  await app.wait(200);
  expect(app.shows("id:overviewFile-only-in-a.txt")).toBe(true);
});

test("目录树支持单子目录折叠、多级嵌套与整棵子树收起", async () => {
  const app = await openScenario("nestedTree", {
    preferences: JSON.stringify({ tree: true }),
  });
  await app.waitFor("id:treeDir-ext/yug-git-native/src");
  expect(app.texts()).not.toContain("根目录");
  expect(app.shows("id:overviewFile-package.json")).toBe(true);
  expect(app.shows("id:treeDir-ext/yug-git-native/src/model")).toBe(true);
  expect(app.shows("id:treeDir-src")).toBe(true);
  expect(app.shows("id:treeDir-src/app")).toBe(true);
  expect(app.shows("id:treeDir-src/features")).toBe(true);

  await app.press("id:treeDir-ext/yug-git-native/src");
  await app.waitUntil(() => !app.shows("id:treeDir-ext/yug-git-native/src/model"));
  expect(app.shows("id:overviewFile-ext/yug-git-native/src/bridge.rs")).toBe(false);
  expect(app.shows("id:overviewFile-ext/yug-git-native/src/model/commit.rs")).toBe(false);

  await app.press("id:treeDir-ext/yug-git-native/src");
  await app.waitFor("id:treeDir-ext/yug-git-native/src/model");
  expect(app.shows("id:overviewFile-ext/yug-git-native/src/model/commit.rs")).toBe(true);
});

test("单文件撤销支持文本差异、空新文件及冲突文件禁用，并同步清理已选草稿", async () => {
  const app = await openScenario("discardFlow");
  await app.waitFor("id:overviewFile-src/app.ts");
  await app.waitFor("before");

  // 勾选文本修改文件，打开撤销确认条并取消
  await app.press("id:勾选 src/app.ts");
  await app.waitFor("预览提交 (1)");
  await app.press("id:discardFile");
  await app.waitFor("将丢弃该文件的全部未提交改动（含已暂存部分），此操作无法恢复。");
  await app.press("取消");
  await app.waitUntil(() => !app.shows("id:confirmDiscard"));

  // 再次撤销并确认：列表移除文件，草稿勾选清零
  await app.press("id:discardFile");
  await app.waitFor("id:confirmDiscard");
  await app.press("id:confirmDiscard");
  await app.waitUntil(() => !app.shows("id:overviewFile-src/app.ts"));
  await app.waitFor("预览提交 (0)");
  await app.waitFor("已撤销改动 · src/app.ts");

  // 空未跟踪文件无文本 diff 时也提供头部撤销入口，且确认文案明确提示永久删除
  await app.waitFor("新增的空文件");
  await app.press("id:discardFile");
  await app.waitFor("将永久删除该新增文件，此操作无法恢复。");
  await app.press("id:confirmDiscard");
  await app.waitUntil(() => !app.shows("id:overviewFile-empty-new.txt"));
  await app.waitFor("已撤销改动 · empty-new.txt");

  // 冲突文件禁用单文件撤销按钮
  await app.waitFor("id:overviewFile-conflict.txt");
  await expect(app.press("id:discardFile")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
});

test("拉取与推送同步领先落后计数，分叉失败展示原因与可折叠原始输出", async () => {
  const app = await openScenario("remoteAndModes");
  await app.waitFor("id:overviewFile-src/sync.ts");
  expect(app.texts().join(" ")).toContain("拉取 2");
  expect(app.texts().join(" ")).toContain("推送 1");

  await app.press("id:pull");
  await app.waitUntil(() => app.texts().some((t) => t.includes("拉取成功")));
  expect(app.texts().join(" ")).not.toContain("拉取 2");

  await app.press("id:push");
  await app.waitFor("id:confirmAction");
  await app.press("id:confirmAction");
  await app.waitUntil(() => app.texts().some((t) => t.includes("推送成功")));
  expect(app.texts().join(" ")).not.toContain("推送 1");

  const diverged = await openScenario("remoteDiverged");
  await diverged.waitFor("id:overviewFile-src/feature.ts");
  await diverged.press("id:pull");
  await diverged.waitUntil(() =>
    diverged.texts().some((t) => t.includes("本地分支与远端已分叉，无法仅快进拉取")),
  );
  await diverged.press("id:toggleNoticeDiagnostics");
  await diverged.waitFor("text:fatal: Not possible to fast-forward, aborting.");
  await diverged.press("id:dismissNotice");
  await diverged.waitUntil(() => !diverged.shows("id:dismissNotice"));
});

test("提交并推送部分失败时保留已创建提交报告与重试推送入口且不重复提交", async () => {
  const app = await openScenario("remoteDiverged");
  await app.waitFor("id:overviewFile-src/feature.ts");
  await app.press("全选");
  await app.type("id:message", "提交并推送测试");
  await app.keyboard.press("Control+Shift+Enter");
  await app.waitFor("提交并推送到 main");
  await app.waitFor("确认提交并推送");
  await app.press("id:confirmCommit");
  await app.waitFor("本地提交已创建 (abcdef0)，但推送失败");
  await app.waitFor("id:retryPush");
  expect(app.texts().join(" ")).toContain("远端已有新提交，请先拉取更新后再推送");
  await app.press("id:copyCommitReportSha");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已复制 · abcdef0")));
  await app.waitFor("工作区干净，暂无未提交改动");
});

test("追加提交自动预填上次提交说明，支持无文件仅改说明并提示已推送历史改写", async () => {
  const app = await openScenario("amendClean");
  await app.waitFor("工作区干净，暂无未提交改动");
  await app.press("id:更多提交方式");
  await app.waitFor("追加到上次提交 (Amend)");
  await app.press("追加到上次提交 (Amend)");
  await app.waitFor("预览追加提交 (0)");
  // 自动预填最近一次提交说明（commitDetail 200ms 延迟后回填）
  await app.wait(260);
  await app.press("id:submit");
  await app.waitFor("追加到上次提交 (Amend) · main");
  await app.waitFor("上次提交可能已推送至远端，追加将改写提交历史");
  await app.waitFor("仅修改提交说明（不改动文件）");
  expect(app.texts()).toContain("修改说明");
  await app.press("id:confirmCommit");
  await app.waitFor("已追加提交 abcdef0 · 内容一致");
});

test("分支切换、新建与受阻提示展示受影响文件和可折叠原始输出", async () => {
  const app = await openScenario("branchOps");
  await app.waitFor("feature");

  // 切换到受阻分支：展示受影响文件列表和可折叠 Git 原始输出
  await app.press("id:branch");
  await app.waitFor("id:branch-blocked-branch");
  await app.press("id:branch-blocked-branch");
  await app.waitUntil(() =>
    app.texts().some((t) => t.includes("本地未提交改动或未跟踪文件会被切换操作覆盖")),
  );
  await app.waitFor("受影响文件（2）");
  expect(app.texts().join(" ")).toContain("src/dirty.ts");
  await app.press("id:toggleNoticeDiagnostics");
  await app.waitUntil(() =>
    app.texts().some((t) => t.includes("would be overwritten by checkout")),
  );
  await app.press("id:dismissNotice");
  await app.waitUntil(() => !app.shows("id:dismissNotice"));

  // 新建分支：非法名称给出错误提示，合法名称创建并切换
  await app.press("id:branch");
  await app.press("新建");
  await app.waitFor("id:newBranch");
  await app.type("id:newBranch", "bad name");
  await app.press("id:createBranchSubmit");
  await app.waitUntil(() => app.texts().some((t) => t.includes("不符合 Git 命名规则")));
  await app.press("id:dismissNotice");

  await app.press("id:branch");
  await app.waitFor("id:newBranch");
  await app.clear("id:newBranch");
  await app.type("id:newBranch", "feat/release");
  await app.press("id:createBranchSubmit");
  await app.waitFor("已新建并切换到分支 feat/release");
  expect(app.texts()).toContain("feat/release");

  // 切回 feature 分支
  await app.press("id:branch");
  await app.waitFor("id:branch-feature");
  await app.press("id:branch-feature");
  await app.waitFor("已切换到分支 feature");
});

test("更新并合入、合并冲突横幅复制路径与未合并分支显式强制删除二次确认", async () => {
  const app = await openScenario("branchOps");
  await app.waitFor("feature");

  // 打开分支弹层，悬停 main 行并执行“更新并合入”（需二次确认），当前分支保持 feature
  await app.press("id:branch");
  await app.waitFor("id:branch-main");
  await app.hover("id:branch-main");
  await app.waitFor("id:updateBranch-main");
  await app.press("id:updateBranch-main");
  await app.waitFor("id:confirmAction");
  await app.press("id:confirmAction");
  await app.waitFor("已更新 main 并合入 feature");

  // 删除未合并分支：先弹出普通删除确认，被拒绝后弹出显式强制删除二次确认并删除成功
  await app.press("id:branch");
  await app.waitFor("id:branch-unmerged");
  await app.hover("id:branch-unmerged");
  await app.waitFor("id:删除分支 unmerged");
  await app.press("id:删除分支 unmerged");
  await app.waitFor("确定删除本地分支 unmerged 吗？");
  await app.press("id:confirmAction");
  await app.waitFor("分支 unmerged 包含尚未合并的提交，确定要强制删除吗？");
  await app.waitFor("强制删除");
  await app.press("id:confirmAction");
  await app.waitFor("已强制删除分支 unmerged");

  // 合并产生冲突（需二次确认）：展示工作区冲突横幅与差异区冲突横幅，支持复制路径与确认后中止合并
  await app.press("id:branch");
  await app.waitFor("id:branch-conflict-branch");
  await app.hover("id:branch-conflict-branch");
  await app.waitFor("id:mergeBranch-conflict-branch");
  await app.press("id:mergeBranch-conflict-branch");
  await app.waitFor("id:confirmAction");
  await app.press("id:confirmAction");
  await app.waitUntil(() =>
    app.texts().some((t) => t.includes("合并 (Merge)产生冲突 · 第 1/1 个冲突")),
  );
  await app.waitFor("冲突");
  expect(app.texts()).not.toContain("此文件存在合并冲突，请在编辑器中解决。");
  await app.press("id:diffPath");
  await app.waitFor("已复制 · src/conflict.ts");
  await app.waitFor("id:abortMerge");
  await app.press("id:abortMerge");
  await app.waitFor("确定中止当前正在进行的合并操作吗？");
  await app.press("id:confirmAction");
  await app.waitFor("已中止合并并恢复到合并前状态");
});

test("窗口获焦静默刷新同步当前文件差异与文件列表，保留草稿且遵守冷却、防打扰与失败降级", async () => {
  const app = await openScenario("focusAutoRefresh");
  await app.waitFor("id:overviewFile-src/app.ts");
  await app.waitFor("after-v1");

  // 勾选文件并输入未保存的提交草稿
  await app.press("id:勾选 src/app.ts");
  await app.waitFor("预览提交 (1)");
  await app.type("id:message", "保留未提交草稿");

  // 1. 超过冷却期后切回前台：文件状态码未变但内容被外部修改，Diff 同步更新且等待期间不白屏闪烁，草稿和勾选保留
  await app.clock!.fastForward(1600);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.waitFor("after-v1");
  expect(app.texts()).not.toContain("正在读取差异…");
  await app.waitFor("after-v2");
  expect(app.value("id:message")).toBe("保留未提交草稿");
  expect(app.texts()).toContain("预览提交 (1)");

  // 2. 冷却期内再次切回前台不重复触发刷新（不拉取第 3 次概览）
  await app.clock!.fastForward(400);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.wait(60);
  expect(app.shows("id:overviewFile-src/extra.ts")).toBe(false);

  // 3. 打开提交预览弹窗期间切回前台不打断当前操作
  await app.press("id:submit");
  await app.waitFor("id:confirmCommit");
  await app.clock!.fastForward(1600);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.wait(60);
  expect(app.shows("id:confirmCommit")).toBe(true);
  expect(app.shows("id:overviewFile-src/extra.ts")).toBe(false);
  await app.press("取消");
  await app.waitUntil(() => !app.shows("id:confirmCommit"));

  // 关闭弹窗后再次切回前台，触发第 3 次概览：新文件与 HEAD 变更均同步，草稿与已勾选文件仍保留
  await app.clock!.fastForward(1600);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.waitFor("id:overviewFile-src/extra.ts");
  expect(app.value("id:message")).toBe("保留未提交草稿");
  expect(app.texts()).toContain("预览提交 (1)");

  // 切换到历史视图可看到外部新提交
  await app.press("id:tabHistory");
  await app.waitFor("外部终端新提交");
  await app.press("id:tabChanges");
  await app.waitFor("id:overviewFile-src/app.ts");

  // 4. 静默刷新遇到临时锁文件错误时静默降级，不覆盖当前工作区也不弹出打断式错误页
  await app.clock!.fastForward(1600);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.wait(80);
  expect(app.shows("id:overviewFile-src/app.ts")).toBe(true);
  expect(app.shows("id:overviewFile-src/extra.ts")).toBe(true);
  expect(app.texts()).toContain("after-v2");
  expect(app.texts()).not.toContain("工作树读取失败");
  expect(app.texts()).not.toContain("Git 锁文件存在");
});

test("文件系统实时监听：保守 Diff 跳过、弹层挂起补刷、历史 refs 温和刷新与切仓库防串台", async () => {
  const app = await openScenario("fileWatch");
  await app.waitFor("id:overviewFile-src/app.ts");
  await app.waitFor("watch-v1 (calls=1)");
  await app.type("id:message", "实时监听期间草稿");

  // 1. t=100ms 无关文件单文件事件：overview 未变且不命中当前文件，保守跳过 Diff 重读
  await app.clock!.fastForward(120);
  await app.wait(40);
  expect(app.texts().join("\n")).toContain("watch-v1 (calls=1)");

  // 2. t=300ms 当前文件修改事件：无需切窗自动重读 Diff 并保留草稿
  await app.clock!.fastForward(220);
  await app.waitFor("watch-v2 (calls=2)");
  expect(app.value("id:message")).toBe("实时监听期间草稿");

  // 3. 打开提交预览弹层，期间 t=700ms 新文件事件应挂起不打断，关闭弹层后自动补刷
  await app.press("全选");
  await app.waitFor("预览提交 (1)");
  await app.press("预览提交 (1)");
  await app.waitFor("id:confirmCommit");
  await app.clock!.fastForward(420);
  await app.wait(40);
  expect(app.shows("id:confirmCommit")).toBe(true);
  expect(app.shows("id:overviewFile-src/live.ts")).toBe(false);
  await app.press("取消");
  await app.waitUntil(() => !app.shows("id:confirmCommit"));
  await app.waitFor("id:overviewFile-src/live.ts");
  expect(app.value("id:message")).toBe("实时监听期间草稿");

  // 4. 历史视图输入筛选词，t=1200ms 收到 gitRefsChanged（HEAD 未变）温和刷新并保留筛选词
  await app.press("id:tabHistory");
  await app.waitFor("合并主题");
  await app.type("id:historySearch", "修改");
  await app.waitFor("修改说明");
  await app.clock!.fastForward(500);
  await app.waitFor("feature-live");
  expect(app.value("id:historySearch")).toBe("修改");
  expect(app.texts()).toContain("修改说明");

  // 5. 切回改动并切换到仓库 B，t=1600ms 旧仓库 A 延迟事件不得污染仓库 B
  await app.press("id:tabChanges");
  await app.press("id:repos");
  await app.waitFor("watch-b");
  await app.press("watch-b");
  await app.waitFor("工作区干净，暂无未提交改动");
  await app.clock!.fastForward(450);
  await app.waitFor("工作区干净，暂无未提交改动");
  expect(app.shows("id:overviewFile-src/live.ts")).toBe(false);
});

test("文件系统实时监听：Git 锁失败后短退避自动重试，后台休眠期间不执行静默刷新并在恢复后补刷", async () => {
  const app = await openScenario("fileWatchResilience");
  await app.waitFor("id:overviewFile-src/app.ts");

  // 1. t=150ms 事件撞上 gitLocked：首次失败后不显示新文件，650ms 自动重试后同步出现
  await app.clock!.fastForward(200);
  await app.wait(40);
  expect(app.shows("id:overviewFile-src/after-lock.ts")).toBe(false);
  await app.clock!.fastForward(700);
  await app.waitFor("id:overviewFile-src/after-lock.ts");

  // 2. 切入 background 后，2.5s 延迟停监听窗口内（t=1200ms）收到事件不执行静默刷新
  await app.setLifecycle("background");
  await app.wait(20);
  await app.clock!.fastForward(400);
  await app.wait(60);
  expect(app.shows("id:overviewFile-src/from-bg.ts")).toBe(false);

  // 3. 恢复前台后立刻自动排空并显示后台期间产生的新文件
  await app.setLifecycle("active");
  await app.waitFor("id:overviewFile-src/from-bg.ts");
});

test("长耗时拉取锁定冲突控件、失败支持安全重试、成功展示持久化状态条且 Diff/History 失败展示建议与诊断", async () => {
  const app = await openScenario("busyAndBannerUX");
  await app.waitFor("id:overviewFile-src/fail-diff.ts");

  // 1. Diff 失败视图展示 nextStep、可折叠诊断信息，并支持重试恢复
  await app.waitFor("差异读取失败");
  expect(app.texts()).toContain("请确认文件未被占用后重新读取差异");
  await app.press("id:toggleDiffDiagnostics");
  await app.waitFor("text:error: unable to read sha1 file of src/fail-diff.ts");
  await app.press("id:retryDiff");
  await app.waitFor("recovered-diff");

  // 2. 长耗时拉取期间显示进行中状态条并禁用冲突的仓库切换、分支菜单与提交按钮
  await app.press("id:pull");
  await app.waitFor("进行中");
  expect(app.texts()).toContain("正在拉取更新…");
  await app.press("id:repos");
  await app.waitFor("id:repoItem-wt-ux-b");
  await expect(app.press("id:repoItem-wt-ux-b")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.keyboard.press("Escape");
  await expect(app.press("id:branch")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });

  // 3. 首次拉取失败展示错误语义 NoticeBanner 与安全重试按钮，点击重试后成功并展示持久化成功横幅
  await app.waitFor("拉取更新失败 · 远端连接临时超时");
  expect(app.texts()).toContain("错误");
  await app.waitFor("id:retryNotice");
  await app.press("id:retryNotice");
  await app.waitFor("进行中");
  await app.waitUntil(() => app.texts().some((t) => t.includes("拉取成功")));
  expect(app.texts()).toContain("成功");
  await app.press("id:dismissOperationReport");
  await app.waitUntil(() => !app.shows("id:dismissOperationReport"));

  // 4. History 提交详情与分页失败视图展示 nextStep 与可折叠诊断信息，并支持重试恢复
  await app.press("id:tabHistory");
  await app.waitFor("提交对象读取失败");
  expect(app.texts()).toContain("请核对对象库完整性后重试读取详情");
  await app.press("id:toggleHistoryDetailDiagnostics");
  await app.waitFor("text:fatal: loose object corrupted");
  await app.press("id:retryHistoryDetail");
  await app.waitFor("id:file-合并主题.txt");

  await app.press("加载更多提交");
  await app.waitFor("分页读取失败");
  expect(app.texts()).toContain("请检查仓库索引后重试加载历史");
  await app.press("id:toggleHistoryDiagnostics");
  await app.waitFor("text:fatal: bad object HEAD~2");
  await app.press("id:retryHistory");
  await app.waitFor("首次提交");
});

test("首绘不被慢差异预取阻塞，跳过启动重复刷新与推送后重拉差异，切离历史保留分页并缓存提交详情与补丁", async () => {
  const app = await openScenario("startupAndHistoryCache");
  // 1. 慢速 fileDiff（220ms）不阻塞工作区文件列表首绘，且启动不重复拉取仓库列表
  await app.waitFor("id:overviewFile-src/slow.ts");
  expect(app.texts().join("\n")).not.toContain("slow-ok");
  await app.waitFor("slow-ok repos=1 diffs=1");

  // 2. Push 成功后不重复触发 fileDiff 拉取
  await app.press("id:push");
  await app.waitFor("id:confirmAction");
  await app.press("id:confirmAction");
  await app.waitUntil(() => app.texts().some((t) => t.includes("推送成功")));
  await app.wait(260);
  expect(app.texts().join("\n")).toContain("slow-ok repos=1 diffs=1");

  // 3. 历史视图加载分页后，切离再切回保留已加载分页与选中状态且不重跑 IPC；重复访问提交命中 LRU 缓存
  await app.press("id:tabHistory");
  // 启动时已与概览并行预取当前 HEAD（h=1），进入历史页只发一次分页读取。
  await app.waitFor("h=2 d=1 cd=1 → 合并主题.txt");
  await app.press("加载更多提交");
  await app.waitFor("首次提交");
  await app.press("修改说明");
  await app.waitFor("h=3 d=2 cd=2 → 修改说明.txt");
  await app.press("首次提交");
  await app.waitFor("h=3 d=3 cd=3 → 首次提交.txt");
  // 切回已访问提交直接命中 LRU 缓存，不增加 detail / commitFileDiff 调用次数
  await app.press("修改说明");
  await app.waitFor("h=3 d=2 cd=2 → 修改说明.txt");

  // 切离到改动视图再切回历史（HEAD 未变）：保留第 2 页与当前选中，不重跑 3 跳 IPC
  await app.press("id:tabChanges");
  await app.waitFor("id:overviewFile-src/slow.ts");
  await app.press("id:tabHistory");
  await app.waitFor("h=3 d=2 cd=2 → 修改说明.txt");
  expect(app.texts()).toContain("首次提交");
});

test("历史视图加载骨架屏、视图感知切仓骨架屏、提交卡片不闪塌、详情失败侧边栏展示重试且第 0 页失败重试替换陈旧行", async () => {
  const app = await openScenario("historySkeletonsAndErrors");
  await app.waitFor("main");

  // 1. 首次进入历史视图加载日志时渲染列表骨架屏
  await app.press("id:tabHistory");
  await app.wait(50);
  expect(app.shows("id:historyListSkeleton")).toBe(false);
  await app.waitFor("id:historyListSkeleton");
  await app.waitFor("合并主题");
  await app.waitFor("id:historyCommitCard");
  expect(app.shows("id:historyRef-head")).toBe(true);
  expect(app.shows("id:historyRef-branch-main")).toBe(true);
  expect(app.shows("id:historyRef-tag-v1")).toBe(true);
  expect(app.accessibility("id:historyRow-" + "1".repeat(40))?.name).toContain("分支 main");
  expect(app.accessibility("id:historyRow-" + "3".repeat(40))?.name).toContain("标签 v1");

  // 搜索清空旧列表期间继续显示列表骨架屏，结果返回后恢复列表
  await app.type("id:historySearch", "合并");
  await app.waitFor("id:historyListSkeleton");
  await app.waitFor("合并主题");
  await app.type("id:historySearch", "");
  await app.waitFor("首次提交");

  // 2. 切换提交详情耗时 > 120ms 时，侧边栏提交卡片基于 summary 保持挂载不闪塌
  await app.press("修改说明");
  await app.wait(160);
  expect(app.shows("id:historyCommitCard")).toBe(true);
  expect(app.texts()).toContain("修改说明");
  await app.waitFor("id:file-修改说明.txt");

  // 3. 提交详情加载失败时，侧边栏展示错误与重试入口（不伪装为空文件列表）且提交卡片保持挂载
  await app.press("首次提交");
  await app.waitFor("id:sidebarHistoryDetailError");
  expect(app.texts()).toContain("提交文件读取失败");
  expect(app.texts()).not.toContain("暂无文件");
  expect(app.texts()).not.toContain("0/0");
  expect(app.shows("id:historyCommitCard")).toBe(true);
  await app.press("id:retrySidebarHistoryDetail");
  await app.waitFor("id:file-首次提交.txt");

  // 4. 在历史视图切仓慢加载时展示匹配历史布局的视图感知骨架屏，且第 0 页失败重试后替换而非合并陈旧行
  await switchRepo(app, "wt-hist-b");
  await app.wait(500);
  expect(app.shows("id:historyPaneSkeleton")).toBe(true);
  expect(app.shows("id:changesPaneSkeleton")).toBe(false);
  await app.waitFor("仓库 B 历史读取失败");
  expect(app.texts()).not.toContain("合并主题");
  await app.press("id:retryHistory");
  await app.waitFor("仓库B提交");
  expect(app.texts()).not.toContain("合并主题");
});

test("Worktree 管理：列表状态、锁定禁用、一键清理与脏工作树强制清理、新建关联工作树", async () => {
  const app = await openScenario("worktreeManage");
  await app.waitFor("main");

  // 1. 切换到工作树页签并查看列表
  await app.press("id:tabWorktrees");
  await app.waitFor("id:worktreeList");
  await app.waitFor("id:worktreeItem-demo-merged");
  expect(app.texts()).toContain("已合并 · 可清理");

  // 2. 选中锁定工作树时展示锁定说明，清理按钮保持禁用
  await app.press("id:worktreeItem-demo-locked");
  await app.waitFor("正在构建发布包");

  // 3. 选中已合并工作树，执行一键清理并安全删除分支
  await app.press("id:worktreeItem-demo-merged");
  await app.waitFor("D:/Repos/demo-merged");
  await app.press("id:removeWorktreeBtn");
  await app.waitFor("id:confirmRemoveWorktree");
  await app.keyboard.press("Enter");
  await app.waitFor("id:confirmRemoveWorktree", { state: "gone" });
  await app.keyboard.press("Enter");
  await app.waitFor("id:confirmRemoveWorktree");
  await app.press("id:confirmRemoveWorktree");
  await app.waitFor("已清理工作树；已安全删除分支 feat/done");
  expect(app.shows("id:worktreeItem-demo-merged")).toBe(false);

  // 4. 选中脏工作树，首次清理返回 worktreeDirty 后触发二次确认强制清理
  await app.press("id:worktreeItem-demo-dirty");
  await app.waitFor("D:/Repos/demo-dirty");
  await app.press("id:removeWorktreeBtn");
  await app.waitFor("id:confirmRemoveWorktree");
  await app.press("id:confirmRemoveWorktree");
  await app.waitFor("id:forceRemoveWorktree");
  await app.press("id:forceRemoveWorktree");
  await app.waitFor("已清理工作树；已安全删除分支 feat/wip");
  expect(app.shows("id:worktreeItem-demo-dirty")).toBe(false);

  // 5. 新建工作树：通过 Select 选基分支、填写分支名后创建并打开
  await app.press("id:newWorktreeBtn");
  await app.waitFor("id:createWorktreeForm");
  await app.press("id:worktreeBaseSelect");
  await app.press("develop");
  await app.type("id:worktreeBranchInput", "feat/new-wt");
  await app.waitFor("id:createWorktreeSubmit");
  await app.press("id:createWorktreeSubmit");
  await app.waitFor("feat/new-wt");
});

test("暂存箱与受阻引导：切分支触发 localChangesBlocked 打开暂存箱、创建、预览、应用与内联确认删除", async () => {
  const app = await openScenario("stashAndBlocked");
  await app.waitFor("id:overviewFile-src/app.ts");
  await app.waitFor("id:stashTrigger");

  // 1. 切换分支触发 localChangesBlocked，NoticeBanner 展示「打开暂存箱」快捷入口
  await app.press("id:branch");
  await app.waitFor("id:branch-blocked-branch");
  await app.press("id:branch-blocked-branch");
  await app.waitFor("id:openStashFromNotice");

  // 2. 点击「打开暂存箱」进入 StashDialog 并预览既有 Stash 的文件与未跟踪标记
  await app.press("id:openStashFromNotice");
  await app.waitFor("id:stashDialog");
  await app.waitFor("既有暂存记录");
  await app.waitFor("id:stashFile-stashed.ts");
  await app.waitFor("id:stashFile-notes.txt");
  expect(app.texts()).toContain("未跟踪");
  await app.press("id:stashFile-notes.txt");
  await app.wait(40);
  expect(app.shows("id:diffPreviewPlaceholder")).toBe(true);
  expect(app.shows("id:diffPreviewSkeleton")).toBe(false);
  expect(app.texts()).not.toContain("untracked note");
  await app.waitFor("id:diffPreviewSkeleton");
  await app.waitFor("untracked note");

  // 3. 创建新 Stash
  await app.type("id:stashMessageInput", "临时保存改动");
  await app.press("id:createStashBtn");
  await app.waitFor("已创建暂存 stash@{0}");
  await app.waitFor("临时保存改动");

  // 4. 应用 Stash 展示 partialWarning
  await app.press("id:applyStash-0");
  await app.waitFor("未跟踪文件 notes.txt 已存在，已跳过覆盖");

  // 5. 删除 Stash 展示内联二次确认条，支持取消后再次确认删除
  await app.press("id:dropStash-0");
  await app.waitFor("id:confirmDropStash");
  await app.keyboard.press("Enter");
  await app.waitUntil(() => !app.shows("id:confirmDropStash"));
  await app.keyboard.press("Enter");
  await app.waitFor("id:confirmDropStash");
  await app.press("id:confirmDropStash");
  await app.waitFor("已删除暂存 stash@{0}");
});

test("历史与差异阅读增强：范围 Select、防抖搜索与扫描上限、合并提交多父切换、Diff 完整上下文展开与收起", async () => {
  const app = await openScenario("historyAndDiffV02");
  await app.waitFor("id:overviewFile-src/context.ts");

  // 1. 工作区 Diff 展开完整上下文，触发超限截断 Banner 后支持一键收起上下文
  await app.waitFor("id:toggleFullContext");
  await app.press("id:toggleFullContext");
  await app.waitFor("id:collapseFullContext");
  expect(app.texts()).toContain("完整上下文超过 128 KiB 预览上限，可能未包含文件后部改动");
  await app.press("id:collapseFullContext");
  await app.wait(60);
  expect(app.shows("id:collapseFullContext")).toBe(false);

  // 2. 进入历史视图，合并提交展示多父提交切换条并同步刷新文件清单
  await app.press("id:tabHistory");
  await app.waitFor("合并主题");
  await app.waitFor("id:mergeParentBar");
  await app.waitFor("id:file-from-parent-1.ts");
  await app.press("id:mergeParent-1");
  await app.waitFor("id:file-from-parent-2.ts");

  // 窄窗下合并提交父节点按钮自动折行并保持在对比栏内
  await app.setViewport(900, 540);
  await app.waitUntil(() => {
    const bar = app.layout("id:mergeParentBar");
    const second = app.layout("id:mergeParent-1");
    return !!bar && !!second && second.x + second.width <= bar.x + bar.width + 0.5;
  });
  const mergeBar = app.layout("id:mergeParentBar")!;
  for (const parentId of ["mergeParent-0", "mergeParent-1"]) {
    const rect = app.layout("id:" + parentId)!;
    expect(rect.x).toBeGreaterThanOrEqual(mergeBar.x - 0.5);
    expect(rect.x + rect.width).toBeLessThanOrEqual(mergeBar.x + mergeBar.width + 0.5);
    expect(rect.y).toBeGreaterThanOrEqual(mergeBar.y - 0.5);
    expect(rect.y + rect.height).toBeLessThanOrEqual(mergeBar.y + mergeBar.height + 0.5);
  }
  await app.setViewport(1280, 800);

  // 3. 历史范围 Select 切换为「全部分支」和指定分支「feature-x」
  await app.press("id:historyScopeSelect");
  await app.press("全部分支");
  await app.waitFor("功能分支专属提交");
  await app.press("id:historyScopeSelect");
  await app.press("feature-x");
  await app.waitFor("功能分支专属提交");
  expect(app.texts()).not.toContain("合并主题");

  // 4. 历史后端全仓库搜索（防抖 220ms）及扫描上限提示
  await app.type("id:historySearch", "truncated");
  await app.wait(320);
  await app.waitFor("id:historyScanTruncated");
});


function openStateProbe(scenario: string) {
  return open("./StateHarness.tsx", {
    width: 960,
    height: 640,
    platform: "windows",
    reducedMotion: true,
    clock: {},
    storage: { __state_scenario: scenario },
  });
}

test("提交返回前切换仓库丢弃旧结果并保留当前工作树草稿", async () => {
  const app = await openStateProbe("commitStale");
  await app.waitFor("REPO:repo-a");
  await app.press("id:runCommit");
  await app.waitFor("STATUS:正在提交");
  await app.press("id:switchB");
  await app.waitFor("REPO:repo-b");
  await app.waitFor("BRANCH:dev");
  await app.press("id:setNewDraft");
  await app.waitFor("DRAFT:新仓库草稿");
  await app.press("id:finishCommit");
  await app.waitFor("BRANCH:dev");
  expect(app.texts()).toContain("FILES:b.txt");
  expect(app.texts()).toContain("DRAFT:新仓库草稿");
  expect(app.texts().some((text) => text.includes("已提交"))).toBe(false);
});

test("单文件撤销复用概览应用并重置提交模式与选中态", async () => {
  const app = await openStateProbe("discardReset");
  await app.waitFor("BRANCH:main");
  await app.press("id:discardWithAmend");
  await app.waitFor("REPORT:已撤销改动 · old.txt");
  expect(app.texts()).toContain("STATUS:已撤销改动 · old.txt");
  expect(app.texts()).toContain("COMMIT_MODE:commit");
  expect(app.texts()).toContain("SELECTED:");
  expect(app.texts()).toContain("FILES:");
});

test("同 ID 重定位后历史详情与差异缓存按代际刷新", async () => {
  const app = await openStateProbe("historyEpoch");
  await app.waitFor("BRANCH:main");
  await app.press("id:showHistory");
  await app.waitFor("HISTORY:旧历史提交");
  await app.waitFor("HISTORY_FILES:old.txt");
  await app.waitFor("PATCH:@@ -1 +1 @@ -old +old-diff");
  await app.press("id:relocateA");
  await app.waitFor("HISTORY:新历史提交");
  await app.waitFor("HISTORY_FILES:new.txt");
  await app.waitFor("PATCH:@@ -1 +1 @@ -old +new-diff");
  expect(app.texts()).not.toContain("HISTORY:旧历史提交");
});

test("远程同步提供获取入口与未发布分支提示，分支行操作不遮挡上游跟踪信息", async () => {
  const app = await openScenario("remoteAndModes");
  await app.waitFor("id:overviewFile-src/sync.ts");
  expect(app.accessibility("id:fetch")?.name).toBe("获取");
  await app.press("id:fetch");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已获取远端状态")));
  expect(app.texts()).toContain("成功");

  const publish = await openScenario("busyAndBannerUX");
  await switchRepo(publish, "wt-ux-b");
  await publish.waitFor("dev");
  expect(publish.accessibility("id:push")?.name).toContain("发布");
  await publish.press("id:push");
  await publish.waitFor("确定将本地分支 dev 发布到远端吗？");
  expect(publish.texts().join(" ")).toContain("发布后将在远端创建同名分支并建立上游跟踪");
  await publish.press("取消");

  const branches = await openScenario("branchOps");
  await branches.waitFor("feature");
  await branches.press("id:branch");
  await branches.waitFor("id:branch-main");
  await branches.hover("id:branch-main");
  await branches.waitFor("id:updateBranch-main");
  expect(branches.texts().join(" ")).toContain("origin/main ↑0 ↓1");
});

test("干净工作区展示最新提交摘要，窄窗历史隐藏辅助列且不压扁提交说明", async () => {
  const app = await openScenario("historySkeletonsAndErrors");
  await app.waitFor("main");
  const id = "1".repeat(40);
  // 未进入历史页时也从仓库读取最近提交摘要，不显示空白提交表单
  await app.waitFor("最新提交");
  await app.waitFor("合并主题");
  await app.press("id:latestCommitCard");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已复制 · " + id)));

  await app.press("id:tabHistory");
  await app.waitFor("id:historyRow-" + id);
  expect(app.shows("id:historyAuthor-" + id)).toBe(true);
  expect(app.shows("id:historyDate-" + id)).toBe(true);
  expect(app.shows("id:historySha-" + id)).toBe(true);

  await app.setViewport(900, 540);
  for (let i = 0; i < 6; i++) await app.keyboard.press("Alt+Shift+]");
  await app.waitUntil(() => !app.shows("id:historySha-" + id));
  expect(app.shows("id:historyAuthor-" + id)).toBe(false);
  expect(app.shows("id:historyDate-" + id)).toBe(false);
  expect(app.layout("id:historySubject-" + id)!.width).toBeGreaterThan(60);

  await app.setViewport(1280, 800);
  await app.keyboard.press("Alt+Shift+0");
  await app.waitUntil(() => app.shows("id:historySha-" + id));
  expect(app.shows("id:historyAuthor-" + id)).toBe(true);
  expect(app.shows("id:historyDate-" + id)).toBe(true);
});

test("分层改动把比较范围并入单一差异表头，窄面板隐藏提交快捷键", async () => {
  const app = await openScenario("firstLaunch");
  await app.waitFor("尚未打开本地 Git 仓库");
  await app.press("id:emptyOpenRepo");
  await app.waitFor("main · 尚无提交");
  await app.press("id:refresh");
  await app.waitFor("id:overviewFile-two-layer.txt");
  await app.waitFor("修改前 · HEAD");
  await app.keyboard.press("Alt+Shift+]");
  await app.waitUntil(() => app.texts().includes("Ctrl + Enter"));
  await app.press("id:overviewFile-two-layer.txt");
  await app.waitFor("整体改动");
  const path = app.layout("id:diffPath")!;
  const tab = app.layout("role:radio[已暂存]")!;
  expect(Math.abs(path.y + path.height / 2 - (tab.y + tab.height / 2))).toBeLessThan(14);

  await app.keyboard.press("Alt+Shift+[");
  await app.waitUntil(() => app.layout("id:sidebar")!.width <= 260);
  expect(app.texts()).not.toContain("Ctrl + Enter");
});

test("冲突文件列表窄侧边栏头部控件换行不重叠，切换冲突时虚拟列表滚动定位激活文件", async () => {
  const app = await openScenario("conflictOverflow", {
    preferences: JSON.stringify({ tree: true }),
  });
  await app.waitFor("id:overviewFile-src/file-000.ts");
  await app.waitFor("id:conflictsOnlyFilter");

  const headerSelectors = [
    "id:全选",
    "text:改动文件",
    "id:fileCounter",
    "id:stashTrigger",
    "id:conflictsOnlyFilter",
    "id:切换目录树 / 扁平列表",
    "id:按文件名过滤",
  ];
  function expectHeaderContained() {
    const sidebar = app.layout("id:sidebar")!;
    const boxes = headerSelectors.map((selector) => {
      const box = app.layout(selector);
      expect(box).not.toBeNull();
      return box!;
    });
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(sidebar.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(sidebar.x + sidebar.width + 0.5);
      expect(box.clipped).toBe(false);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(overlapX <= 0.5 || overlapY <= 0.5).toBe(true);
      }
    }
  }
  expectHeaderContained();
  await app.keyboard.press("Alt+Shift+[");
  await app.waitUntil(() => app.layout("id:sidebar")!.width <= 240);
  expectHeaderContained();

  expect(app.shows("id:overviewFile-src/file-120.ts")).toBe(false);
  async function expectConflictVisible(path: string) {
    const selector = "id:overviewFile-" + path;
    await app.waitFor(selector);
    const row = app.layout(selector)!;
    const viewport = app.layout("id:fileListScroll")!;
    expect(row.y).toBeGreaterThanOrEqual(viewport.y - 1);
    expect(row.y + row.height).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
  }
  await app.press("id:nextConflict");
  await expectConflictVisible("src/file-120.ts");
  await app.press("id:nextConflict");
  await expectConflictVisible("src/file-450.ts");
  await app.press("id:prevConflict");
  await expectConflictVisible("src/file-120.ts");
});

test("手动滚动文件列表离开激活项后，静默刷新同路径数据不回弹滚动位置", async () => {
  const app = await openScenario("conflictOverflow", {
    preferences: JSON.stringify({ tree: true }),
  });
  await app.waitFor("id:overviewFile-src/file-000.ts");
  await app.press("id:nextConflict");
  await app.waitFor("id:overviewFile-src/file-120.ts");

  await app.scroll("id:fileListScroll", 4000);
  await app.waitFor("id:overviewFile-src/file-120.ts", { state: "gone" });
  const visibleName = app.texts().find((text) => /^file-\d{3}\.ts$/.test(text));
  expect(visibleName).toBeDefined();
  const visibleSelector = "id:overviewFile-src/" + visibleName!;
  const rowYBeforeRefresh = app.layout(visibleSelector)!.y;

  await app.clock!.fastForward(1600);
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.waitFor("601");
  await app.wait(60);
  expect(app.shows("id:overviewFile-src/file-120.ts")).toBe(false);
  expect(app.shows(visibleSelector)).toBe(true);
  expect(app.layout(visibleSelector)!.y).toBe(rowYBeforeRefresh);
});

test("大列表虚拟化限制提交预览、暂存详情与分支浮层挂载数量并支持滚动定位", async () => {
  const app = await openScenario("largeLists");
  await app.waitFor("id:submit");
  await app.waitFor("预览提交 (600)");

  await app.press("id:branch");
  await app.waitFor("id:branch-main");
  const mountedBranches = app.texts().filter((text) => /^branch-\d{3}$/.test(text));
  expect(mountedBranches.length).toBeGreaterThan(0);
  expect(mountedBranches.length).toBeLessThan(80);
  await app.waitFor("id:branch-branch-005");
  await app.hover("id:branch-branch-005");
  await app.waitFor("id:updateBranch-branch-005");
  expect(app.shows("id:updateBranch-branch-006")).toBe(false);
  await app.keyboard.press("Escape");
  await app.waitFor("id:branch-main", { state: "gone" });

  await app.press("id:stashTrigger");
  await app.waitFor("id:stashDialog");
  await app.waitFor("id:stashFile-file-000.ts");
  const mountedStashEntries = app.texts().filter((text) => /^stash@\{\d+\}$/.test(text));
  expect(mountedStashEntries.length).toBeGreaterThan(0);
  expect(mountedStashEntries.length).toBeLessThan(60);
  expect(app.shows("id:stashItem-99")).toBe(false);
  const mountedStashFiles = app.texts().filter((text) => /^stash\/file-\d{3}\.ts$/.test(text));
  expect(mountedStashFiles.length).toBeGreaterThan(0);
  expect(mountedStashFiles.length).toBeLessThan(60);
  await app.press("id:closeStashDialog");
  await app.waitFor("id:stashDialog", { state: "gone" });

  await app.press("id:submit");
  await app.waitFor("id:commitPreview");
  await app.waitFor("已选 600 个文件");
  const mountedPreviewFiles = app.texts().filter((text) => /^src\/dir\d{2}\/file-\d{3}\.ts$/.test(text));
  expect(mountedPreviewFiles.length).toBeGreaterThan(0);
  expect(mountedPreviewFiles.length).toBeLessThan(80);
  await app.scroll("id:commitPreview", 20000);
  await app.scroll("id:commitPreview", 20000);
  await app.waitFor("src/dir19/file-599.ts");
});

test("暂存箱虚拟化条目列表并在滚动后定位到末尾记录", async () => {
  const app = await openScenario("largeLists");
  await app.waitFor("id:submit");
  await app.press("id:stashTrigger");
  await app.waitFor("id:stashDialog");
  await app.waitFor("id:stashFile-file-000.ts");
  const mountedEntries = app.texts().filter((text) => /^stash@\{\d+\}$/.test(text));
  expect(mountedEntries.length).toBeGreaterThan(0);
  expect(mountedEntries.length).toBeLessThan(60);
  expect(app.shows("id:stashItem-0")).toBe(true);
  expect(app.shows("id:stashItem-99")).toBe(false);
  await app.scroll("id:stashEntryList", 20000);
  await app.waitFor("stash@{99}");
  expect(app.shows("id:stashItem-99")).toBe(true);
  expect(app.shows("id:stashItem-0")).toBe(false);
  await app.press("id:closeStashDialog");
  await app.waitFor("id:stashDialog", { state: "gone" });
});

test("历史列表滚动到底部触发翻页时保持当前滚动位置不空白，切换范围后回到顶部", async () => {
  const curSha = (index: number) => (index + 1).toString(16).padStart(40, "a");
  const allSha = (index: number) => (index + 1).toString(16).padStart(40, "b");
  const app = await openScenario("largeLists");
  await app.waitFor("id:submit");
  await app.press("历史");
  await app.waitFor("id:historyRow-" + curSha(0));

  // 连续滚动到底部触发多页追加与虚拟窗口切换，每一页加载后都必须保持有可见行且不跳回顶部。
  for (let page = 1; page <= 3; page++) {
    await app.scroll("id:historyListScroll", 10000);
    await app.waitUntil(() => {
      for (let i = page * 50 - 10; i < Math.min(160, (page + 1) * 50); i++) {
        const box = app.layout("id:historyRow-" + curSha(i));
        if (box && !box.clipped) return true;
      }
      return false;
    });
    expect(app.layout("id:historyRow-" + curSha(0))).toBeNull();
  }

  await app.scroll("id:historyListScroll", 10000);
  await app.waitUntil(() => app.layout("id:historyRow-" + curSha(159))?.clipped === false);

  // 切换范围后应自动回到列表顶部，避免沿用旧分支滚动位置。
  await app.press("id:historyScopeSelect");
  await app.waitFor("全部分支");
  await app.press("全部分支");
  await app.waitFor("id:historyRow-" + allSha(0));
  await app.waitUntil(() => app.layout("id:historyRow-" + allSha(0))?.clipped === false);
});

test("长列表键盘导航可跨越渲染窗口并返回首行", async () => {
  const app = await openScenario("largeLists", { preferences: JSON.stringify({ tree: false }) });
  const first = "id:overviewFile-src/dir00/file-000.ts";
  const last = "id:overviewFile-src/dir19/file-599.ts";
  await app.waitFor(first);
  await app.press(first);
  await app.keyboard.press("End");
  await app.waitFor(last);
  await app.keyboard.press("Home");
  await app.waitFor(first);
  expect(app.shows(last)).toBe(false);
});

test("切换包含多文件的历史提交时，树状文件列表滚动条保持并重置在最顶部", async () => {
  const curSha = (index: number) => (index + 1).toString(16).padStart(40, "a");
  const app = await openScenario("largeLists", {
    preferences: JSON.stringify({ historyTree: true }),
  });
  await app.waitFor("id:submit");
  await app.press("历史");
  await app.waitFor("id:historyRow-" + curSha(1));

  // 选中包含根目录 AGENTS.md（位于树最底）+ 35 个子目录文件的提交，滚动条应停在最顶部而非被拉到底部。
  await app.press("id:historyRow-" + curSha(1));
  await app.waitFor("id:treeDir-src");
  await app.wait(60);
  const viewport = app.layout("id:fileListScroll")!;
  const topDir = app.layout("id:treeDir-src")!;
  expect(topDir.y).toBeGreaterThanOrEqual(viewport.y - 1);
  expect(topDir.y).toBeLessThanOrEqual(viewport.y + 20);
  expect(topDir.clipped).toBe(false);

  // 手动向下滚到底部看到 AGENTS.md 后，再切换到另一条多文件提交，滚动条必须回到最顶部。
  await app.scroll("id:fileListScroll", 2000);
  await app.waitUntil(() => app.layout("id:file-AGENTS.md")?.clipped === false);
  await app.press("id:historyRow-" + curSha(2));
  await app.wait(60);
  await app.waitUntil(() => {
    const dir = app.layout("id:treeDir-src");
    return !!dir && !dir.clipped && dir.y >= viewport.y - 1 && dir.y <= viewport.y + 20;
  });
});
