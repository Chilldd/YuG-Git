# yug-git

## 开发与设计规范

- **前置阅读**：开发或修改界面、组件与状态逻辑前，先阅读并遵循本仓库 `.agents/skills/` 中的 NSH 官方 `nsh` 与 `nsh-design-guides` Skills。
- **视觉依据**：以 `docs/design-system.md`、`docs/agent-git-client-design.md` 为视觉与交互设计基准；保持项目自有设计语言一致，不套用其他组件库的视觉风格。
- **分层实现**：遵循 NSH 官方的组件封装、响应式状态管理与本仓库模块边界（`scripts/boundaries.mjs`）。优先在 `src/design/` 完善 Design Tokens / Motion Tokens、在 `src/ui/` 沉淀基础 UI 组件，再在 `src/features/` 与 `src/app/` 实现业务页面。
- **统一动效**：主内容/面板切换统一使用 `src/ui/motion.tsx` 的 `ContentTransition`（GPU 预乘交叉溶解 + 方向微滑），单行文案/计数切换使用 `LabelTransition`，局部条件展示使用 `Reveal`，时长与位移统一取 `src/design/theme.ts` 的 `motionTokens`；保持固定外框与表头静止，避免对整栏做单层 `opacity: 0 → 1` 归零黑闪，且始终遵循 `reduceMotion()`。
- **冲突处理**：NSH 官方规范与项目设计要求存在冲突时，先说明具体冲突原因并给出调整建议，确认后再修改。

## 测试与界面验证

- **默认无窗口验证**：通过 NSH CLI 封装命令 `npm.cmd run check`（边界与类型检查）和 `npm.cmd test`（UI 测试）完成验证，不为跑测试启动开发窗口。
- **附着查看原生界面**：需要查看实窗效果时，优先用 `--attach` 连接已打开的开发窗口，只读取布局或截图；未经用户同意，不点击、不滚动、不调整窗口大小。
- **弹窗操作需确认**：`npm.cmd run test:windows` 和 `nsh test --target windows` 即使在后台运行也会弹窗；确需新开可见窗口时先说明原因并征得同意（已明确授权范围内无需重复确认）。
- **文字截断核验**：排查文字截断时放大截图核对实际笔画（尤其是 `g`、`y` 等字母底部），不以布局返回的 `clipped: false` 作为显示完整的依据；未做实窗验证时在结果中说明。
