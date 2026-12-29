# YuG-Git 动画系统规范

本文档描述 YuG-Git 桌面客户端的动画设计体系、模块架构、NSH 原生技术选型、设计参数、业务场景规范及验收标准。界面配色、字体与布局规范见[设计规范](design-system.md)。

## 1. 动画设计理念

**内容原位，指示器跟随；操作有因果，变化有连续。** 切换时让用户从下划线和选中条看出选中了什么，标题、数字和正文留在最终位置；在此基础上，Motion V2.1 补充两条语义连续性原则：

- **操作具有视觉因果关系**：用户主动发起 Git 操作并获得后端确认结果后，操作对象与结果之间提供克制、可理解的局部视觉联系；外部 Agent 高频修改、后台 Watch 刷新、窗口聚焦静默刷新、失败/冲突/刷新失败均保持安静，绝不误播成功反馈。
- **小范围数据变化具有空间连续性**：在非虚拟化的小列表（`<= 50` 项）且真实受影响项数 `<= 12` 时，保持稳定业务身份，通过局部布局补位与确认高亮衔接位置变化。

1. **交互响应优先**：点击、键盘导航、勾选与输入立即触发业务状态变更，不等待动画结束。
2. **视觉连续性优先**：导航指示器、分段滑块、列表选中条保持同一元素持续存在，中断时从当前真实位置平滑反向或改道，无跳变与残影。
3. **最小动画范围**：固定工具栏、边框、分隔线、行号与代码区域保持稳定；禁止对整个工作区、列表或 Diff 代码区执行大面积位移、缩放或着色器混合，避免父子层级过渡叠加。
4. **原生 UI 线程驱动**：基于 NSH 0.10.0 原生 Style Transition、`AnimatedValue`、`createMotion` / `Animated`、`Collapsible`、`LayoutAnimation` 及弹出层 `startingStyle`/`endingStyle`，在原生 UI 线程以显示器刷新率执行，不引入 JS 逐帧循环或 Web 动画库。
5. **高频轻、低频全**：高频切文件与切提交优先即时更新或极短过渡；低频打开对话框与浮层提供完整且干脆的进入与退出动画。
6. **尊重减少动态效果**：全链路统一响应 `reduceMotion()`，开启后关闭位移、缩放、弹簧与循环装饰动画，保留必要业务状态反馈与无障碍焦点语义。

## 2. 模块架构

动画体系遵守仓库依赖边界（`scripts/boundaries.mjs`）：设计层维护纯参数单源真值，UI 层按动画语义提供组合能力，业务组件只从统一出口导入。

```text
src/design/
└── motion.ts             # 动画设计参数单一真源（theme.ts 仅复用，不重复定义）

src/ui/motion/
├── index.ts              # 公共 API 出口
├── tokens.ts             # 参数重导出及 NSH 格式转换（spring 字符串、bezier 元组）
├── interaction.ts        # 交互反馈：hover / press / release / selection / field / checkbox
├── spatial.ts            # 空间连续性：AnimatedValue 滑动指示器、列表选中条、图标旋转
├── presence.tsx          # 出现与消失：DialogSurface、popupTransition、tooltipTransition、Reveal
├── layout.tsx            # 真实布局变化：Collapsible 封装与受控 LayoutAnimation
├── content.tsx           # 内容更新：createFadeMotion 原位渐变、FadeLabel 单行标签
└── loading.ts            # 加载视觉：delayedLoading（120ms 防闪烁）、pulse、spin
```

不要求所有动画强制使用同一个 `<Motion>` 组件；不同类别的动画共享同一套参数与视觉节奏，分别选择最轻量的原生实现。

## 3. 动画行为分类与技术选型

| 类别 | 应用场景 | NSH 0.10.0 底层能力 | 导出接口 |
| --- | --- | --- | --- |
| **Interaction** | 按钮悬停/按压/释放、输入框聚焦、列表行选中、复选框 | 原生 `transitionProperty` + `cubic-bezier` / `spring(...)` | `interactionTransition`, `pressStyle`, `springTransition` |
| **Spatial** | 页签下划线、仓库下划线、分段控件背板、列表选中条、目录箭头旋转 | `createAnimatedValue` + `AnimatedValue.spring` / `transform` 列表 | `createSlidingIndicator`, `createSlidingBar`, `createSelectionGate`, `rotateStyle` |
| **Presence** | 对话框、Popover、Menu、Select、Tooltip、条件提示横幅、操作确认短时高亮 | `Dialog` + `Animated.parallel`/`timing`；弹出层 `popupStartingStyle`/`popupEndingStyle`；`createMotion`；`Animated.sequence` | `DialogSurface`, `dialogAnimation`, `popupTransition`, `tooltipTransition`, `Reveal`, `createHighlightMotion` |
| **Layout** | 搜索栏展开、撤销确认、诊断输出、新建分支、CommitPanel 高度形变、小范围目录树与列表增删补位 | `Collapsible(reveal, revealSpring)`；局部 `ViewRef.animateLayout`（回退 `LayoutAnimation.configureNext`）；稳定身份差异门控 | `Collapse`, `animateNextLayout`, `diffStableKeys`, `shouldAnimateListLayout` |
| **Content** | 标题、工具栏、数字、分支名和局部详情 | 原位改变透明度，列表和代码即时更新 | `createFadeMotion`, `FadeLabel` |
| **Loading** | 首次加载、切换、后台刷新 | 有可用内容时保留，缺少内容时先显示静态占位，延迟启动脉冲 | `delayedLoading`, `pulse`, `spin` |

### 关于 `ShaderTransition`

`ShaderTransition` 不再作为默认内容切换机制。当前版本已彻底移除旧 Diff 波浪溶解着色器。后续仅在同时满足以下全部条件时才允许评估新增：

- 存在普通属性动画无法表达的明确视觉需求；
- 操作频率低，作用区域与时长严格受控；
- 不影响文字清晰度与交互响应，不与父子过渡叠加；
- 通过 Windows 实窗帧时间与内存对比验证。

## 4. 动画参数规范

全部参数集中定义在 [src/design/motion.ts](../src/design/motion.ts)。

### 4.1 Duration（ms）

| 令牌 | 数值 | 用途 |
| --- | ---: | --- |
| `instant` | `0` | 即时内容更新（工作区、列表、Diff） |
| `press` | `100` | 控件按压、连续切换时恢复到完全可见 |
| `hover` | `150` | 悬停底色 |
| `selection` / `release` | `180` | 选中、字段边框、按钮释放 |
| `repository` / `content` | `220` / `200` | 仓库 / 页签切换时的标题和工具栏 |
| `label` | `200` | 数字与单行标签 |
| `historyDetail` / `worktreeDetail` | `150` / `180` | 提交摘要 / 工作树详情 |
| `tooltip` / `tooltipExit` | `160` / `110` | 提示文字进出 |
| `popupEnter` / `popupExit` | `160` / `110` | 菜单和下拉框进出、通知横幅入场使用前者 |
| `dialogEnter` / `dialogExit` | `200` / `180` | 对话框卡片进出 |
| `dialogFade` | `90` | 卡片入场时先完成透明度变化 |
| `layout` / `status` | `280` / `200` | 局部布局 / 状态点反馈 |
| `highlightEnter` / `highlightHold` / `highlightFade` | `180` / `1100` / `520` | 操作确认高亮渐入 / 保持可感知 / 柔和衰减 |

### 4.2 Easing（由 `motionCurve` 唯一源头派生）

`motionCurve`（数值 4 元组）为唯一定义源，`motionEasing` 自动由 `formatCubicBezier(motionCurve.*)` 派生，避免 CSS 过渡字符串与原生驱动曲线失步。

| 令牌 | 曲线 | 语义 |
| --- | --- | --- |
| `standard` | `cubic-bezier(0.3, 0, 0.2, 1)` | 控件反馈、仓库和页签标题渐变 |
| `enter` | `cubic-bezier(0.25, 0.4, 0.35, 1)` | 标签、详情和浮层入场 |
| `exit` | `cubic-bezier(0.4, 0, 1, 1)` | 退场：快速离场，减少等待感 |
| `linear` | `linear` | 持续旋转等匀速运动 |

### 4.3 Spring（高阻尼收敛，无明显弹跳）

| 令牌 | `stiffness` | `damping` | `mass` | 用途 |
| --- | ---: | ---: | ---: | --- |
| `underline` | `640` | `43` | `1` | 仓库与页签下划线 |
| `fileSelection` | `880` | `50` | `1` | 文件选中条 |
| `responsive` | `480` | `42` | `1` | 分段滑块、历史和工作树选中条 |
| `snappy` | `400` | `38` | `1` | 复选框对勾、目录箭头 |
| `popup` | `420` | `34` | `1` | 菜单、弹出面板和下拉框入场滑入 |
| `gentle` | `320` | `28` | `1` | 柔和弹簧预设 |
| `layout` | `340` | `36` | `1` | 折叠展开和小范围布局变化 |

### 4.4 Distance、Scale、Opacity 与 Loading

- **Distance（px）**：`none: 0`, `micro: 2`, `small: 4`, `popup: 6`, `medium: 8`, `large: 12`。
- **Scale**：`pressSubtle: 0.98`（文字按钮）, `pressIcon: 0.94`（图标按钮与无文案复选框）, `dialogEnter: 0.97`, `normal: 1`。
- **透明度**：标题和工具栏从 `0.6` 渐入，局部详情从 `0.72`、单行标签与默认内容从 `0.85`、对话框卡片从 `0.45` 渐入。终值均为 `1`。禁止将内容先淡到 `0` 再加载。
- **加载反馈**：`delay` 为 120ms。骨架、忙碌点、状态点的脉冲周期分别为 1500、720、900ms，上限 30Hz。刷新图标每 820ms 旋转一圈，上限 60Hz。
- **语义反馈参数（`motionFeedback`）**：应用层已确认视觉反馈有效期 `ttl: 4500ms`；Git Graph 节点强调光环基础半径 `5.5px`、扩展增量 `6px`、最大透明度 `0.44`；历史提交行高亮叠加层最大透明度 `0.85`。

## 5. 业务场景清单（Motion Inventory）

| 业务场景 | 动效策略与工具 | `reduceMotion()` 行为 |
| --- | --- | --- |
| 改动 / 历史 / 工作树页签 | `SlidingUnderline` 跟随选项。两栏共用 `headerMotion`，标题和工具栏原位渐入，面板不滑动 | 指示器直接落位 |
| 仓库切换 | 下划线立即响应，内容按 `settledRepo` 更新。分支名和底部仓库名使用 `FadeLabel` | 保留数据隔离，取消过渡 |
| Diff 代码区域 | 文件路径、比较范围和正文保持一致。代码和高亮直接替换，不做交叉淡化 | 相同 |
| 文件、历史和工作树列表 | 行背景变色，单根 `SlidingActiveBar` 跟随选择。虚拟列表行不单独入场 | 直接选中 |
| 提交与工作树详情 | 提交摘要按提交 SHA 渐入，工作树详情按路径或新建状态渐入。工具栏和正文不做方向位移 | 即时更新 |
| 文件树展开 / 折叠 | 箭头使用 `rotateStyle`（`snappy` 弹簧）；非虚拟化且节点变化 `<= 12` 时调用 `animateNextLayout`；大目录直接更新 | 箭头即时旋转，列表直接更新 |
| 改动数量、文件计数 | `FadeLabel` 原位渐变，数字使用等宽排布，基线不动 | 即时替换 |
| 按钮、输入框、复选框 | `Btn` 悬停 `hover`、按压 `pressStyle("subtle" \| "icon")`、释放 `release`；`Check` 对勾用 `springTransition("snappy")` | 取消缩放与弹簧，仅即时变色 |
| 对话框 | 遮罩使用 `fade`。卡片在中心从 `0.97` 缩放至 `1` 并渐入，关闭时反向收起 | `animation="none"` |
| 菜单和下拉框 | `popupTransition(placement)` 沿弹出方向以 `popup` 弹簧滑入 `6px` 并淡入，退场 `110ms` 轻收 `4px`，不做缩放 | 即时显隐 |
| 提示文字和通知横幅 | `tooltipTransition()` 和 `Reveal` 只改变透明度，提示的位置由触发控件决定 | 即时显隐 |
| Collapse（搜索栏、撤销确认、诊断、新建分支、提交阻塞提示） | `Collapse`（NSH 原生 `Collapsible` + `layout` 弹簧） | `reveal={false}` 即时展开/收起 |
| 提交面板状态形变（CommitPanel） | 保持外层持续卡片容器；同仓表单与「工作区干净」切换使用局部 `animateNextLayout` + `createFadeMotion`，已选计数用 `FadeLabel`，新提交摘要卡片叠加 `createHighlightMotion`；阻塞/刷新失败态不提前切干净态；提交后自动迁移焦点 | 高度与内容即时切换，短时静态高亮后归零 |
| 小范围列表增删（文件、分支、Worktree、Stash） | 仅当用户主动操作确认、非虚拟化（`<= 50`）且 `shouldAnimateListLayout` 确认真实受影响 `<= 12` 且无重排时，按稳定业务 key（path / 分支名 / worktree 路径 / stash `commitId`）触发局部 `animateNextLayout` 补位，新增项叠加 `createHighlightMotion`；大列表保持 `key="index"` 虚拟窗口 | 直接落位，新增项仅短时静态强调 |
| 历史列表与 Git Graph 局部反馈 | 主动提交、合并、拉取、推送、获取或分支操作确认后，若受影响 SHA / Ref 位于当前可见切片，通过 NSH `Canvas` 原生 `AnimatedNode` 驱动节点光环脉冲与局部连线提亮，并在对应行与 Ref 徽标叠加 `createHighlightMotion`；不强行滚动、不因翻页重播 | 取消扩散脉冲，仅短时静态强调后归零 |
| 分栏拖拽和窗口缩放 | 尺寸跟随指针，当前选项的指示器直接落位 | 相同 |
| 骨架与加载指示 | 没有可用内容时立即按目标结构静态占位，静态壳层、边框与分隔线不闪烁；慢请求经 `delayedLoading(120ms)` 在内部占位条上按区域挂载单个 `SkeletonPulse`（`pulse("skeleton")`）。同仓切文件、静默刷新与滚动翻页保留已有内容和滚动位置 | 保留静态占位与提示，停止脉冲 |

### Experience V3 的审阅反馈

- 文件切换只移动列表指示器。路径、分块操作和代码取自同一显示结果，切换中禁用旧操作。切换上下文时保留首个可见改动相对视口的位置，原生布局返回后校正一次。仓库、文件、比较范围或块数变化时放弃校正。
- 进度条按工作树中的复核结果直接更新，数字复用 FadeLabel。失败、外部变更及迟到请求不触发成功动效。提交的阻断提示在操作行上方收展，按钮不随提示上下跳动。
- Graph 只在可见切片内增强选中节点和相邻连线，保留原有主动写入高亮。减少动态效果时沿用原有即时路径，状态仍通过文字、图标、颜色和形状体现。参见[交互清单](../DESIGN.md)。

## 6. 生命周期与可中断性

- **Presence 生命周期**：`DialogSurface` 明确区分 `idle` → `entering` → `active` → `exiting` → `idle`。通过 `Animated.parallel` + `Animated.timing` 驱动原生通道：
  - `entering → exiting` 或 `exiting → entering` 发生时，先停止旧动画但不重置通道，直接从当前实际值反向过渡；
  - 每次状态切换递增 `generation` 序号，过期完成回调自动丢弃；
  - `reduceMotion()` 判断置于 `phase` 短路之前：动画运行中途系统开启减少动态效果时立即停止并归位终态；
  - 组件卸载时在 `cleanup` 中递增序号并调用 `stop()`。
- **连续切换**：`createFadeMotion` 和 `FadeLabel` 从当前透明度恢复至完全可见，不重置起点。重复选择正在加载的仓库不重新发起读取。
- **切仓防闪白**：先更新选中项，并行读取目标仓库概览和当前视图所需数据。已有工作区最多保留 480ms。常规动效下，从点击起最多用 `selection` 的 180ms 等待首份预览，提前就绪就立即展示。标题的 220ms 渐变不阻塞读取。
- **数据归属**：预览就绪时与目标仓库一起显示。超过等待上限后复用在途请求，禁止将旧仓库代码配上新路径。A → B → A 时即使文件状态相同也要接收 A 的最新预览。返回改动页可先显示同仓库同文件的有效预览，再重新读取。
- **Spatial 身份与布局解耦**：`createSlidingIndicator` 同时追踪 `key`、`pendingKey` 与像素目标值（容差 `0.25px`）。仅当目标切换且满足用户交互门控时启动 `AnimatedValue.spring`；重复布局测量（相同 `key`、相同或亚像素抖动目标）直接跳过不打断弹簧；同 `key` 发生真实缩放/拖拽位移时直接 `.set()` 即时落位；运行期开启 `reduceMotion()` 立即归位终态。
- **局部 Layout 动画**：`animateNextLayout` 优先调用目标容器的 `ViewRef.animateLayout(transition)`，将动画范围限定在子树与被推移兄弟节点，避免全局 `LayoutAnimation.configureNext` 波及同一帧内的右侧 Diff 或顶栏。
- **Loading 竞态安全**：`delayedLoading` 通过递增请求序号与纯派生 `computed` 计算可见态，在 `pending` 变为 `false` 时立即同步隐藏且不在 `effect` 同步体中写入 `signal`，组件卸载时自动清理定时器。
- **语义视觉反馈归属与防重播（`src/app/visualFeedback.ts`）**：应用层仅在用户主动操作获得后端确认结果（非失败、非冲突、非刷新失败、非静默后台刷新）时记录短期 `VisualChange`，按 `repoId + epoch` 严格隔离、覆盖式更新并受 `motionFeedback.ttl` 自动清理；消费端按 `change.id` 去重，上下文切换（切仓、筛选、换范围）立即 `reset()`，绝不驱动或阻塞 Git 业务流程。

### 已知平台限制与刻意保留边界（Motion V2.1）

- **列表退场淡出限制**：NSH 0.10.0 的局部 `ViewRef.animateLayout` 仅动画化保留节点的尺寸与位移（补位），不支持子节点的插入/移除淡入淡出动画；全局 `LayoutAnimation.configureNext` 会波及同帧内的 Diff 与顶栏，因此刻意不用于列表退场，改以稳定 key 补位 + 新增项短时高亮表达连续性。
- **未纳入复杂跨容器动画**：全图路径插值、虚拟历史列表逐行迁移与跨容器共享元素过渡复杂度高且收益低于风险，刻意不纳入当前版本；Graph 保持增量布局与固定行高，仅做可见区内原生 `AnimatedNode` 局部反馈。

## 7. 使用示例

### 7.1 控件交互反馈

```tsx
import { interactionTransition, pressStyle } from "../ui/motion";

<Button
  style={{ ...interactionTransition("release") }}
  hoverStyle={{ backgroundColor: c().hover, ...interactionTransition("hover") }}
  activeStyle={{ ...pressStyle("subtle") }}
/>
```

### 7.2 导航滑动指示器

```tsx
import { SlidingUnderline, indicatorSelection } from "../ui/controls";

const selection = indicatorSelection(activeTab, setActiveTab);
<SlidingUnderline activeKey={activeTab()} rect={activeRect()} animate={selection.animate()} />
```

### 7.3 浮层过渡

```tsx
import { popupTransition } from "../ui/motion";

const transition = popupTransition();
<Popover
  popupStartingStyle={transition.startingStyle()}
  popupEndingStyle={transition.endingStyle()}
  popupStyle={{ ...cardStyle, ...transition.baseStyle() }}
/>
```

### 7.4 单行计数原位更新

```tsx
import { FadeLabel } from "../ui/motion";

<FadeLabel value={String(fileCount())} style={{ height: 17 }}>
  <Text style={tabular}>{String(fileCount())}</Text>
</FadeLabel>
```

## 8. 禁止事项

- 禁止在业务组件中硬编码动画时长、缓动曲线、位移像素或弹簧参数。
- 禁止对整个工作区、整个文件列表、虚拟列表滚动项或 Diff 代码区域添加整体位移、缩放或 `ShaderTransition`。
- 禁止在同一次点击或切换中触发父子嵌套的内容过渡动画。
- 禁止使用 `setInterval` / `requestAnimationFrame` 手写逐帧属性动画循环。
- 禁止为面板分栏拖拽或滚动条直接操控添加缓动延迟。
- 禁止让业务逻辑等待动画结束回调后再执行，或用延迟动画掩盖数据加载耗时。
- 禁止在 `transitionProperty` 中使用 NSH 不支持的拆分属性名（必须使用 `"opacity, transform"`、`"background-color"` 等受支持名称）。

## 9. 性能基准与验收标准

### 9.1 帧预算与可复现基准命令

- 帧时间预算：60Hz ≤ 16.67ms，100Hz ≤ 10.0ms，120Hz ≤ 8.33ms。
- 仓库内可复现基准场景与脚本：
  - 场景定义：[bench/motion-bench.test.tsx](../bench/motion-bench.test.tsx)
  - 执行与采样解析脚本：[scripts/bench/run-motion-bench.mjs](../scripts/bench/run-motion-bench.mjs)
  - 原始 A/B/C 基准记录：[scripts/bench/motion-bench-baseline.json](../scripts/bench/motion-bench-baseline.json)
- 一键复现命令（Windows 实窗，加 `--raw` 可输出逐秒 `nsh::fps` 原始日志）：

```powershell
node scripts/bench/run-motion-bench.mjs
```

### 9.2 历史基准（Windows 100Hz 实窗，MockApp 同场景）

下表保留历史版本的测量结果。评估当前实现时重新采样，模拟仓库的帧耗时不能代替真实 Git 读取延迟。

| 场景 | 指标 | 旧系统 (A) | 仅禁 Shader (B) | Motion V2 (C) |
| --- | --- | ---: | ---: | ---: |
| bench-1：高频切文件与 Diff 布局 | 平均 / P95 帧时间 | 3.48 / 7.07 ms | 1.48 / 2.76 ms | **1.21 / 2.19 ms** |
| bench-1：高频切文件与 Diff 布局 | 超时掉帧率 / 峰值内存 | 3.55% / 213.4 MB | 0.36% / 98.8 MB | **0.25% / 99.1 MB** |
| bench-2：高频切页签、历史、仓库与弹层 | 平均 / P95 帧时间 | 2.84 / 6.56 ms | 2.27 / 5.19 ms | **1.27 / 2.91 ms** |
| bench-2：高频切页签、历史、仓库与弹层 | 重绘面积均值 / 峰值内存 | 31.38% / 178.1 MB | 33.23% / 112.1 MB | **12.86% / 113.2 MB** |

### 9.2.1 Motion V2.1 实测基准（Windows 100Hz 实窗，MockApp 同场景）

| 场景 | 平均 / P95 帧时间 | 超时掉帧率 | 重绘面积均值 | 峰值内存 |
| --- | ---: | ---: | ---: | ---: |
| bench-1：高频切文件与 Diff 布局 | **1.41 / 2.70 ms** | 0.64% | **3.00%** | 103.4 MB |
| bench-2：高频切页签、历史、仓库与弹层 | **1.63 / 3.44 ms** | 0.73% | **13.13%** | 122.5 MB |
| bench-3：改动和历史视图连续切换仓库 | **1.83 / 3.72 ms** | 0.69% | **6.15%** | 113.0 MB |

### 9.3 验收清单

1. 运行 `npm.cmd run verify -- Motion.test.tsx State.test.tsx`，检查原位渐变、快速反向、同名文件跨仓隔离和迟到响应。按改动范围补充调用方用例。
2. 运行 `npm.cmd run test:windows -- bench/rapid-repository.test.tsx`，在改动与历史页每隔 40ms 连续切仓。首份差异已就绪时，每 10ms 采样一次，代码区应始终可见。再运行 `npm.cmd run test:windows -- bench/repository-keyboard.test.tsx`，确认方向键可连续切换。
3. 浅色、深色分别检查切换中途与结束时的截图。标题、数字和工具栏位置保持不变，代码高亮清晰，无空白帧、重影或反复变暗。开启减少动态效果时检查指示器立即归位，焦点和操作不受影响。
