# YuG-Git V3 控件布局与视觉精细化优化前后对比

截图条件：Windows 实际运行窗口，MockApp 同仓库同提交记录，减少动态效果开启。主场景 1280 × 800；窄窗场景 900 × 540。

## 主要对比（1280 × 800）

| 场景 | 优化前 | 优化后 |
| --- | --- | --- |
| White 改动 / 顶部工具栏 / 提交面板 / Diff | [前](before/theme-white-changes-split.png) | [后](after/theme-white-changes-split.png) |
| White 统一 Diff | [前](before/theme-white-changes-unified.png) | [后](after/theme-white-changes-unified.png) |
| White 提交历史 | [前](before/theme-white-history.png) | [后](after/theme-white-history.png) |
| White 主题面板 | [前](before/theme-white-picker.png) | [后](after/theme-white-picker.png) |
| Warm 改动并排 Diff | [前](before/theme-warm-changes-split.png) | [后](after/theme-warm-changes-split.png) |
| Warm 提交历史 | [前](before/theme-warm-history.png) | [后](after/theme-warm-history.png) |
| Dark 改动并排 Diff | [前](before/theme-dark-changes-split.png) | [后](after/theme-dark-changes-split.png) |
| Dark 提交历史 | [前](before/theme-dark-history.png) | [后](after/theme-dark-history.png) |

## 窄窗（900 × 540）

| 场景 | 优化前 | 优化后 |
| --- | --- | --- |
| White 改动 / 提交面板 | [前](before/detail-white-900x540-changes.png) | [后](after/detail-white-900x540-changes.png) |
| White 提交历史 | [前](before/detail-white-900x540-history.png) | [后](after/detail-white-900x540-history.png) |

## 本次优化要点

- 提交面板去掉独立卡片外框与嵌套背景，直接融入左侧工作区；简化已选信息，输入框与提交按钮层级更紧凑；常驻阻断提示改为禁用态 + Tooltip/无障碍描述，移除后释放列表高度。
- 顶部工具栏：导航标签改为轻量圆角选中背景；分支选择器、获取/拉取/推送、刷新等操作默认透明背景，移除多余描边；保留组间少量分割线、悬停/按下/聚焦反馈与原有快捷键。
- Diff 工具栏：文件导航与 Hunk 导航统一为无外容器的组合控件；计数器使用等宽数字；并排/统一分段与换行/上下文切换统一柔和选中样式；确认审阅改为轻量语义填充，撤销改动保持危险文字语义但不抢权重。
- 全局间距补充 4/6/8/12/16/24 阶梯 token 并用于重构区域；提交历史选中标题提高权重层级，辅助信息保持低干扰；Diff 红绿语义色微调为更自然的 #E7F3E8 / #B4DFB9 / #FCE8E6 / #F5B9B5。
- 保留 White 基础背景与圆角面板关系，兼容 Warm、Dark，未改动业务功能、快捷键与核心交互逻辑。
