# YuG-Git V3 视觉细节与审阅体验优化前后对比

截图条件：Windows 实际运行窗口，MockApp 同仓库、同提交记录与相同操作场景，减少动态效果开启。主场景 1280 × 800；窄窗场景 900 × 540。修改前基线取自 theme-v5 优化后的同场景运行截图，修改后由 `scripts/bench/capture-v6.mjs` 在真实桌面宿主重新捕获。

## 主要对比（1280 × 800）

| 场景 | 优化前 | 优化后 |
| --- | --- | --- |
| White 改动 / 顶部导航 / 文件树 / Diff 工具栏 / 并排 Diff | [前](before/theme-white-changes-split.png) | [后](after/theme-white-changes-split.png) |
| White 统一 Diff | [前](before/theme-white-changes-unified.png) | [后](after/theme-white-changes-unified.png) |
| White 提交历史 | [前](before/theme-white-history.png) | [后](after/theme-white-history.png) |
| White 主题面板 | [前](before/theme-white-picker.png) | [后](after/theme-white-picker.png) |
| Warm 改动并排 Diff | [前](before/theme-warm-changes-split.png) | [后](after/theme-warm-changes-split.png) |
| Warm 统一 Diff | [前](before/theme-warm-changes-unified.png) | [后](after/theme-warm-changes-unified.png) |
| Warm 提交历史 | [前](before/theme-warm-history.png) | [后](after/theme-warm-history.png) |
| Warm 主题面板 | [前](before/theme-warm-picker.png) | [后](after/theme-warm-picker.png) |
| Dark 改动并排 Diff | [前](before/theme-dark-changes-split.png) | [后](after/theme-dark-changes-split.png) |
| Dark 统一 Diff | [前](before/theme-dark-changes-unified.png) | [后](after/theme-dark-changes-unified.png) |
| Dark 提交历史 | [前](before/theme-dark-history.png) | [后](after/theme-dark-history.png) |
| Dark 主题面板 | [前](before/theme-dark-picker.png) | [后](after/theme-dark-picker.png) |

## 窄窗（900 × 540）

| 场景 | 优化前 | 优化后 |
| --- | --- | --- |
| White 改动 / Diff 工具栏 / 状态栏 | [前](before/detail-white-900x540-changes.png) | [后](after/detail-white-900x540-changes.png) |
| White 提交历史 | [前](before/detail-white-900x540-history.png) | [后](after/detail-white-900x540-history.png) |
| Warm 改动 / Diff 工具栏 | — | [后](after/detail-warm-900x540-changes.png) |
| Dark 改动 / Diff 工具栏 | — | [后](after/detail-dark-900x540-changes.png) |

## 审阅进度、Hunk 与大量文件场景（新增实测）

| 场景 | 优化后 |
| --- | --- |
| 当前 Hunk 定位与多 Hunk 阅读（White，1280 × 800） | [查看](after/theme-white-hunk-focus.png) |
| 审阅进度 1/6 与下一未审阅联动（White，1280 × 800） | [查看](after/theme-white-review-progress.png) |
| 60 个改动文件审阅视图（White，1280 × 800） | [查看](after/many-files-white-1280x800.png) |
| 60 个改动文件审阅进度与下一未审阅（White，1280 × 800） | [查看](after/many-files-white-review.png) |
| 60 个改动文件窄窗布局（White，900 × 540） | [查看](after/many-files-white-900x540.png) |

由 `bench/ManyFilesApp.tsx` 在 Mock 服务上追加 54 个文件与对应多 Hunk 差异构造，共 60 个改动文件，不修改业务默认夹具。

## 本次优化要点

- 顶部导航与仓库标签统一为同一套圆角选中背景（`selected`、圆角 6、高度 28），移除仓库标签独立阴影与任何下划线式强调；选中态通过背景 + 字色 + 字重（600 / 500）区分，分支、刷新、远程同步与仓库入口按组收紧间距。
- Diff 工具栏按导航组（搜索、文件导航、Hunk 导航）、视图组（并排/统一图标分段、完整上下文、换行）与审阅组（确认审阅、撤销改动、更多）整理，使用少量 1 × 16 分割线；文件与 Hunk 导航复用同一计数器尺寸与按钮热区；并排/统一改为带 Tooltip 的双栏/单栏图标，换行改为图标 + Tooltip，完整上下文保留文字；确认审阅使用主按钮权重，撤销改动保留危险文字语义并在悬停/按下时增强。
- 文件树顶部压缩为紧凑单行标题与计数徽标，工具按钮统一 26 高；审阅条使用轻量副工具栏背景与 4px 圆角进度条，进度文字、进度条与下一未审阅保持在同一条紧凑操作带内，不新增常驻空间开销。
- Hunk 标题背景与文字对比度整体收敛，增加 1px 细分隔节奏；当前 Hunk 边框改为柔和分隔线并保留左侧定位条；右侧复制、打开、撤销与展开上下文操作默认降低不透明度、悬停恢复并保留可发现性；保持纯色空白占位与连续代码阅读。
- 公共 `Segmented` 支持图标选项与统一高度，`Btn` 支持按业务状态补充悬停/按下样式，图标库补充 `split` / `unified`；仅微调 Hunk 相关语义 token，保留 White 基础配色并兼容 Warm、Dark。未改变布局结构、快捷键与操作语义。

## 验证结果

- `node scripts/nsh.mjs check`：通过。
- `npm.cmd run verify -- --all`：边界/对比度检查通过，TSX 测试 190/190 通过。
- `npm.cmd run verify -- tests/App.test.tsx tests/Visual.test.tsx tests/Motion.test.tsx tests/Accessibility.test.tsx tests/ReviewLab.test.tsx`：App 20/20、Visual 5/5、Motion 19/19、Accessibility 9/9、ReviewLab 6/6 通过。
- `node scripts/bench/capture-v6.mjs`：7 个桌面宿主截图与交互场景全部通过（White/Warm/Dark 主流程、窄窗、审阅进度与当前 Hunk、60 文件审阅）。
