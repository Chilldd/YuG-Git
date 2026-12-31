import { platform } from "nsh";

export type ShortcutId =
  | "tabOverview"
  | "tabChanges"
  | "tabHistory"
  | "tabWorktrees"
  | "tabStash"
  | "toggleSidebar"
  | "openRepoSwitcher"
  | "refresh"
  | "branches"
  | "stash"
  | "search"
  | "diffSplit"
  | "diffWrap"
  | "diffContext"
  | "diffPrevHunk"
  | "diffNextHunk"
  | "codeFontIncrease"
  | "codeFontDecrease"
  | "codeFontReset"
  | "reviewFile"
  | "nextUnreviewed"
  | "commit"
  | "commitPush"
  | "narrowSidebar"
  | "widenSidebar"
  | "resetSidebar"
  | "shortcuts";

interface ShortcutSpec {
  id: ShortcutId;
  group: string;
  title: string;
  win: string;
  mac: string;
  winLabel: string;
  macLabel: string;
}

const specs: readonly ShortcutSpec[] = [
  { id: "tabOverview", group: "导航与视图", title: "切换到概览页", win: "ctrl+1", mac: "meta+1", winLabel: "Ctrl+1", macLabel: "⌘1" },
  { id: "tabChanges", group: "导航与视图", title: "切换到改动页", win: "ctrl+2", mac: "meta+2", winLabel: "Ctrl+2", macLabel: "⌘2" },
  { id: "tabHistory", group: "导航与视图", title: "切换到历史页", win: "ctrl+3", mac: "meta+3", winLabel: "Ctrl+3", macLabel: "⌘3" },
  { id: "tabWorktrees", group: "导航与视图", title: "切换到工作树页", win: "ctrl+4", mac: "meta+4", winLabel: "Ctrl+4", macLabel: "⌘4" },
  { id: "tabStash", group: "导航与视图", title: "切换到暂存箱页", win: "ctrl+5", mac: "meta+5", winLabel: "Ctrl+5", macLabel: "⌘5" },
  { id: "toggleSidebar", group: "导航与视图", title: "折叠 / 展开侧栏", win: "ctrl+b", mac: "meta+b", winLabel: "Ctrl+B", macLabel: "⌘B" },
  { id: "openRepoSwitcher", group: "导航与视图", title: "切换项目仓库", win: "ctrl+o", mac: "meta+o", winLabel: "Ctrl+O", macLabel: "⌘O" },
  { id: "search", group: "导航与视图", title: "聚焦当前区域搜索", win: "ctrl+f", mac: "meta+f", winLabel: "Ctrl+F", macLabel: "⌘F" },
  { id: "refresh", group: "仓库与分支", title: "刷新当前工作树", win: "ctrl+r", mac: "meta+r", winLabel: "Ctrl+R", macLabel: "⌘R" },
  { id: "branches", group: "仓库与分支", title: "打开分支管理面板", win: "ctrl+shift+b", mac: "meta+shift+b", winLabel: "Ctrl+Shift+B", macLabel: "⌘⇧B" },
  { id: "stash", group: "仓库与分支", title: "快速创建暂存", win: "ctrl+shift+s", mac: "meta+shift+s", winLabel: "Ctrl+Shift+S", macLabel: "⌘⇧S" },
  { id: "diffSplit", group: "差异视图", title: "切换并排 / 统一视图", win: "ctrl+shift+v", mac: "meta+shift+v", winLabel: "Ctrl+Shift+V", macLabel: "⌘⇧V" },
  { id: "diffWrap", group: "差异视图", title: "切换自动换行", win: "ctrl+shift+w", mac: "meta+shift+w", winLabel: "Ctrl+Shift+W", macLabel: "⌘⇧W" },
  { id: "diffContext", group: "差异视图", title: "切换完整 / 默认上下文", win: "ctrl+shift+e", mac: "meta+shift+e", winLabel: "Ctrl+Shift+E", macLabel: "⌘⇧E" },
  { id: "diffPrevHunk", group: "差异视图", title: "跳到上一处更改", win: "alt+up", mac: "alt+up", winLabel: "Alt+↑", macLabel: "⌥↑" },
  { id: "diffNextHunk", group: "差异视图", title: "跳到下一处更改", win: "alt+down", mac: "alt+down", winLabel: "Alt+↓", macLabel: "⌥↓" },
  { id: "codeFontIncrease", group: "差异视图", title: "增大代码字号", win: "ctrl+=", mac: "meta+=", winLabel: "Ctrl+=", macLabel: "⌘=" },
  { id: "codeFontDecrease", group: "差异视图", title: "减小代码字号", win: "ctrl+-", mac: "meta+-", winLabel: "Ctrl+-", macLabel: "⌘-" },
  { id: "codeFontReset", group: "差异视图", title: "重置代码字号", win: "ctrl+0", mac: "meta+0", winLabel: "Ctrl+0", macLabel: "⌘0" },
  { id: "reviewFile", group: "差异视图", title: "标记或取消当前文件审阅", win: "alt+r", mac: "alt+r", winLabel: "Alt+R", macLabel: "⌥R" },
  { id: "nextUnreviewed", group: "差异视图", title: "跳到下一可见未审阅文件", win: "alt+n", mac: "alt+n", winLabel: "Alt+N", macLabel: "⌥N" },
  { id: "commit", group: "提交区", title: "预览提交", win: "ctrl+enter", mac: "meta+enter", winLabel: "Ctrl + Enter", macLabel: "⌘ ↩" },
  { id: "commitPush", group: "提交区", title: "预览提交并推送", win: "ctrl+shift+enter", mac: "meta+shift+enter", winLabel: "Ctrl + Shift + Enter", macLabel: "⌘ ⇧ ↩" },
  { id: "narrowSidebar", group: "布局与帮助", title: "收窄文件栏", win: "alt+shift+[", mac: "alt+shift+[", winLabel: "Alt+Shift+[", macLabel: "⌥⇧[" },
  { id: "widenSidebar", group: "布局与帮助", title: "加宽文件栏", win: "alt+shift+]", mac: "alt+shift+]", winLabel: "Alt+Shift+]", macLabel: "⌥⇧]" },
  { id: "resetSidebar", group: "布局与帮助", title: "重置分栏尺寸", win: "alt+shift+0", mac: "alt+shift+0", winLabel: "Alt+Shift+0", macLabel: "⌥⇧0" },
  { id: "shortcuts", group: "布局与帮助", title: "打开快捷键参考", win: "ctrl+/", mac: "meta+/", winLabel: "Ctrl+/", macLabel: "⌘/" },
];

const specMap = new Map<ShortcutId, ShortcutSpec>(specs.map((item) => [item.id, item]));

const isMac = () => platform.os === "macos";

export function shortcutBinding(id: ShortcutId): string {
  const spec = specMap.get(id)!;
  return isMac() ? spec.mac : spec.win;
}

export function shortcutLabel(id: ShortcutId): string {
  const spec = specMap.get(id)!;
  return isMac() ? spec.macLabel : spec.winLabel;
}

export function shortcutGroups(): { group: string; items: { id: ShortcutId; title: string; label: string }[] }[] {
  const groups = new Map<string, { id: ShortcutId; title: string; label: string }[]>();
  for (const spec of specs) {
    const list = groups.get(spec.group) ?? [];
    list.push({ id: spec.id, title: spec.title, label: isMac() ? spec.macLabel : spec.winLabel });
    groups.set(spec.group, list);
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }));
}
