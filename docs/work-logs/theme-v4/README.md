# YuG-Git V3 视觉细节优化前后对比

截图条件：Windows 实际运行窗口，White / Warm / Dark 主题，MockApp 同仓库同提交记录，减少动态效果开启。主场景 1280 × 800；窄窗场景 900 × 540；大面积 Diff 场景使用同一操作数据源展示多 Hunk 增删改。

## 主要前后对比（1280 × 800）

| 场景 | 优化前 | 优化后 |
| --- | --- | --- |
| White 改动并排 Diff | [前](before/theme-white-changes-split.png) | [后](after/theme-white-changes-split.png) |
| White 统一 Diff | [前](before/theme-white-changes-unified.png) | [后](after/theme-white-changes-unified.png) |
| White 提交历史 | [前](before/theme-white-history.png) | [后](after/theme-white-history.png) |
| White 主题面板 | [前](before/theme-white-picker.png) | [后](after/theme-white-picker.png) |
| Warm 并排 Diff | [前](before/theme-warm-changes-split.png) | [后](after/theme-warm-changes-split.png) |
| Warm 提交历史 | [前](before/theme-warm-history.png) | [后](after/theme-warm-history.png) |
| Dark 并排 Diff | [前](before/theme-dark-changes-split.png) | [后](after/theme-dark-changes-split.png) |
| Dark 提交历史 | [前](before/theme-dark-history.png) | [后](after/theme-dark-history.png) |

## 窄窗与大面积 Diff

| 场景 | 优化前 | 优化后 |
| --- | --- | --- |
| White 900 × 540 改动 | [前](before/detail-white-900x540-changes.png) | [后](after/detail-white-900x540-changes.png) |
| White 900 × 540 历史 | [前](before/detail-white-900x540-history.png) | [后](after/detail-white-900x540-history.png) |
| White 大面积 Diff 并排 | [前](before/detail-white-large-split.png) | [后](after/detail-white-large-split.png) |
| White 大面积 Diff 统一 | [前](before/detail-white-large-unified.png) | [后](after/detail-white-large-unified.png) |

## 本次优化要点

- 顶部工具栏、左侧文件树与右侧主工作区使用统一的浅色表面、圆角与少量外部间距，右侧保持纯白面板；去掉多余的边框与顶部竖线。
- 提交面板降低边框与背景突兀感，与文件树列表对齐。
- Diff 移除空白对齐区斜线纹理，改为低对比度纯色占位；移除 Hunk 标题栏上下分割线和行号竖向边界，弱化当前 Hunk 焦点描边。
- 移除文件树、提交历史、仓库列表与工作树列表左侧装饰竖线，以柔和背景、圆角和字重表达选中态，保留键盘焦点轮廓。
- Git 状态标识 M/A/D/U 等改为高对比语义文字，移除状态徽章描边和多余底色，仅冲突/受阻状态保留低饱和浅填充。
- 统一列表项圆角、Hover / Selected / Focus 视觉层级，保持现有交互逻辑与信息密度。
