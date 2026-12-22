# YuG-Git 动画系统规范

本文档描述 YuG-Git 桌面客户端的动画设计体系、模块架构、NSH 原生技术选型、设计参数、业务场景规范及验收标准。界面配色、字体与布局规范见[设计规范](design-system.md)。

## 1. 动画设计理念

YuG-Git 是高频操作的桌面 Git 客户端，动画服务于操作确认、空间引导与状态连续性，而非装饰表演：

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
├── content.tsx           # 内容更新：DirectionalLabel 局部数字滚动、ContentFade 轻量淡入
└── loading.ts            # 加载视觉：delayedLoading（120ms 防闪烁）、pulse、spin
```

不要求所有动画强制使用同一个 `<Motion>` 组件；不同类别的动画共享同一套参数与视觉节奏，分别选择最轻量的原生实现。

## 3. 动画行为分类与技术选型

| 类别 | 应用场景 | NSH 0.10.0 底层能力 | 导出接口 |
| --- | --- | --- | --- |
| **Interaction** | 按钮悬停/按压/释放、输入框聚焦、列表行选中、复选框 | 原生 `transitionProperty` + `cubic-bezier` / `spring(...)` | `interactionTransition`, `pressStyle`, `springTransition` |
| **Spatial** | 页签下划线、仓库下划线、分段控件背板、列表选中条、目录箭头旋转 | `createAnimatedValue` + `AnimatedValue.spring` / `transform` 列表 | `createSlidingIndicator`, `createSlidingBar`, `createSelectionGate`, `rotateStyle` |
| **Presence** | 对话框、Popover、Menu、Select、Tooltip、条件提示横幅 | `Dialog` + `Animated.parallel`/`timing`；弹出层 `popupStartingStyle`/`popupEndingStyle`；`createMotion` | `DialogSurface`, `dialogAnimation`, `popupTransition`, `tooltipTransition`, `Reveal` |
| **Layout** | 搜索栏展开、撤销确认、诊断输出、新建分支、小范围目录树节点展开 | `Collapsible(reveal, revealSpring)`；局部 `ViewRef.animateLayout`（回退 `LayoutAnimation.configureNext`） | `Collapse`, `animateNextLayout` |
| **Content** | 页面切换、文件列表、提交历史、Diff 代码、局部数字/标签变化 | 默认稳定容器即时更新；局部 `Animated.parallel` / `timing` | `DirectionalLabel`, `ContentFade`, `indexDirection`, `numericDirection` |
| **Loading** | 延迟骨架屏、状态点脉冲、刷新旋转 | 序号化延迟派生 `computed`；原生 Keyframe `pulse`/`spin` + `animationFrameRate` | `delayedLoading`, `pulse`, `spin` |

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
| `press` | `70` | 按钮/控件按压与拖拽手柄即时响应 |
| `hover` | `100` | 悬停底色过渡 |
| `selection` | `115` | 列表行选中、字段边框与复选框状态 |
| `release` | `145` | 按钮释放恢复 |
| `content` | `100` | 独立次级内容微淡入 |
| `label` | `115` | 局部数字与单行标签方向过渡 |
| `tooltip` / `tooltipExit` | `120` / `85` | Tooltip 进出 |
| `popupEnter` / `popupExit` | `165` / `105` | 菜单、下拉框与 Popover 进出（退出快于进入） |
| `dialogEnter` / `dialogExit` | `195` / `135` | 对话框卡片进出（退出快于进入） |
| `layout` | `200` | 小范围布局变化 |
| `status` | `160` | 状态点颜色与显隐 |

### 4.2 Easing（由 `motionCurve` 唯一源头派生）

`motionCurve`（数值 4 元组）为唯一定义源，`motionEasing` 自动由 `formatCubicBezier(motionCurve.*)` 派生，避免 CSS 过渡字符串与原生驱动曲线失步。

| 令牌 | 曲线 | 语义 |
| --- | --- | --- |
| `standard` | `cubic-bezier(0.2, 0, 0, 1)` | 常规状态切换（悬停、选中、按压/释放） |
| `enter` | `cubic-bezier(0.16, 1, 0.3, 1)` | 入场：响应干脆、柔和收敛 |
| `exit` | `cubic-bezier(0.4, 0, 1, 1)` | 退场：快速离场，减少等待感 |
| `linear` | `linear` | 持续旋转等匀速运动 |

### 4.3 Spring（高阻尼收敛，无明显弹跳）

| 令牌 | `stiffness` | `damping` | `mass` | 用途 |
| --- | ---: | ---: | ---: | --- |
| `responsive` | `760` | `50` | `1` | 导航下划线、分段滑块、列表选中条 |
| `snappy` | `580` | `38` | `1` | 复选框对勾、目录展开箭头旋转 |
| `gentle` | `320` | `28` | `1` | 柔和空间入场 |
| `layout` | `480` | `38` | `1` | `Collapsible` 与小范围 `LayoutAnimation` |

### 4.4 Distance、Scale、Opacity 与 Loading

- **Distance（px）**：`none: 0`, `micro: 2`, `small: 4`, `medium: 8`, `large: 12`。
- **Scale**：`pressSubtle: 0.98`（文字按钮）, `pressIcon: 0.94`（图标按钮与无文案复选框）, `popupEnter: 0.985`, `dialogEnter: 0.97`, `normal: 1`。
- **Opacity**：`hidden: 0`, `dialogStart: 0.01`, `labelStart: 0.25`, `contentStart: 0.5`, `visible: 1`。
- **Loading**：`delay: 120ms`（短请求不闪烁骨架屏）, `skeletonPulse: 1500ms`（30Hz）, `busyPulse: 720ms`（30Hz）, `statusPulse: 900ms`（30Hz）, `spinnerRotation: 820ms`（60Hz）。

## 5. 业务场景清单（Motion Inventory）

| 业务场景 | 动效策略与工具 | `reduceMotion()` 行为 |
| --- | --- | --- |
| 改动 / 历史 / 工作树页签切换 | 顶栏下划线用 `SlidingUnderline`（`AnimatedValue` + `responsive` 弹簧）；工作区内容即时更新，固定外框/工具栏不动 | 下划线直接落位，内容即时更新 |
| 仓库切换 | 仓库下划线用 `SlidingUnderline`；旧工作区暂留与过期请求保护保留，数据就绪后即时更新；分支名与底部仓库名用 `DirectionalLabel` | 全部即时更新，无位移 |
| Diff 代码区域（工作区 / 历史 / 暂存箱） | 稳定容器即时更新，无 Shader、无重叠淡入、无平移缩放；慢响应 120ms 后展示加载提示 | 相同（始终清晰即时） |
| 文件列表与提交历史 | 行背景用 `interactionTransition("selection")`；单根 `SlidingActiveBar` 弹簧追踪；大列表虚拟滚动零入场动画 | 行背景与选中条即时切换 |
| 文件树展开 / 折叠 | 箭头使用 `rotateStyle`（`snappy` 弹簧）；非虚拟化且节点变化 `<= 12` 时调用 `animateNextLayout`；大目录直接更新 | 箭头即时旋转，列表直接更新 |
| 局部数字变化（文件序号、改动计数） | `DirectionalLabel` + `indexDirection` / `numericDirection`，等宽数字 `tabular-nums` + 4px / 115ms 纵向过渡 | 即时替换文本 |
| 按钮、输入框、复选框 | `Btn` 悬停 `hover`、按压 `pressStyle("subtle" \| "icon")`、释放 `release`；`Check` 对勾用 `springTransition("snappy")` | 取消缩放与弹簧，仅即时变色 |
| Dialog（确认 / 预览 / 暂存箱 / 快捷键） | 外层 `Dialog` 背景 `fade` + 内层 `DialogSurface`（`translateY: 8->0`, `scale: 0.97->1`, `opacity`），进 195ms / 出 135ms | `animation="none"`，卡片即时显隐 |
| Popover / Menu / Select | `popupTransition(origin)`：原生 `opacity` + `transform(translateY ±4px, scale 0.985)` + `transformOrigin`，进 165ms / 出 105ms | 无位移缩放，即时显隐 |
| Collapse（搜索栏、撤销确认、诊断、新建分支） | `Collapse`（NSH 原生 `Collapsible` + `layout` 弹簧） | `reveal={false}` 即时展开/收起 |
| 面板分栏拖拽与窗口缩放 | 面板尺寸 1:1 跟随指针，零缓动；拖拽手柄高亮用 `press` 70ms；同一选中 key 的指示器在缩放/拖拽时直接 `.set()` 同步，零漂移 | 相同 |
| Skeleton 与加载指示 | `delayedLoading(120ms)` 防闪烁；`pulse` 限 30Hz、`spin` 限 60Hz | 停止脉冲与旋转动画 |

## 6. 生命周期与可中断性

- **Presence 生命周期**：`DialogSurface` 明确区分 `idle` → `entering` → `active` → `exiting` → `idle`。通过 `Animated.parallel` + `Animated.timing` 驱动原生通道：
  - `entering → exiting` 或 `exiting → entering` 发生时，先停止旧动画但不重置通道，直接从当前实际值反向过渡；
  - 每次状态切换递增 `generation` 序号，过期完成回调自动丢弃；
  - `reduceMotion()` 判断置于 `phase` 短路之前：动画运行中途系统开启减少动态效果时立即停止并归位终态；
  - 组件卸载时在 `cleanup` 中递增序号并调用 `stop()`。
- **Content 高频连续更新**：`DirectionalLabel` 与 `ContentFade` 区分空闲态首次入场与动画进行中再次更新；连续快速更新时不通过 `.set()` 重置透明度或位移回起点，而是从当前实际显示值短时收敛至终态，并始终响应运行期 `reduceMotion()` 变化。
- **Spatial 身份与布局解耦**：`createSlidingIndicator` 同时追踪 `key`、`pendingKey` 与像素目标值（容差 `0.25px`）。仅当目标切换且满足用户交互门控时启动 `AnimatedValue.spring`；重复布局测量（相同 `key`、相同或亚像素抖动目标）直接跳过不打断弹簧；同 `key` 发生真实缩放/拖拽位移时直接 `.set()` 即时落位；运行期开启 `reduceMotion()` 立即归位终态。
- **局部 Layout 动画**：`animateNextLayout` 优先调用目标容器的 `ViewRef.animateLayout(transition)`，将动画范围限定在子树与被推移兄弟节点，避免全局 `LayoutAnimation.configureNext` 波及同一帧内的右侧 Diff 或顶栏。
- **Loading 竞态安全**：`delayedLoading` 通过递增请求序号与纯派生 `computed` 计算可见态，在 `pending` 变为 `false` 时立即同步隐藏且不在 `effect` 同步体中写入 `signal`，组件卸载时自动清理定时器。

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

const transition = popupTransition("top right");
<Popover
  popupStartingStyle={transition.startingStyle()}
  popupEndingStyle={transition.endingStyle()}
  popupStyle={{ ...cardStyle, ...transition.baseStyle() }}
/>
```

### 7.4 局部数字滚动

```tsx
import { DirectionalLabel, numericDirection } from "../ui/motion";

const dir = numericDirection(fileCount);
<DirectionalLabel value={String(fileCount())} direction={dir()} style={{ height: 17 }}>
  <Text style={tabular}>{String(fileCount())}</Text>
</DirectionalLabel>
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

### 9.2 重构前后实测参考（Windows 100Hz 实窗，MockApp 同场景）

| 场景 | 指标 | 旧系统 (A) | 仅禁 Shader (B) | Motion V2 (C) |
| --- | --- | ---: | ---: | ---: |
| bench-1：高频切文件与 Diff 布局 | 平均 / P95 帧时间 | 3.48 / 7.07 ms | 1.48 / 2.76 ms | **1.21 / 2.19 ms** |
| bench-1：高频切文件与 Diff 布局 | 超时掉帧率 / 峰值内存 | 3.55% / 213.4 MB | 0.36% / 98.8 MB | **0.25% / 99.1 MB** |
| bench-2：高频切页签、历史、仓库与弹层 | 平均 / P95 帧时间 | 2.84 / 6.56 ms | 2.27 / 5.19 ms | **1.27 / 2.91 ms** |
| bench-2：高频切页签、历史、仓库与弹层 | 重绘面积均值 / 峰值内存 | 31.38% / 178.1 MB | 33.23% / 112.1 MB | **12.86% / 113.2 MB** |

### 9.3 验收清单

1. **自动化回归**：`npm.cmd run verify -- Motion.test.tsx` 覆盖慢速切文件防闪烁与过期丢弃、上下文展开、仓库/页签/提交快速往返、动画中途改道与反向的实际显示值连续性、重复布局测量防打断弹簧与真实缩放落位、连续数字/内容更新不重置透明度与位移、运行期 `reducedMotion` 即时归位、对话框快速开关重开、多浮层快速切换、文件树连续展开折叠、600 文件大列表真实虚拟滚动与点击、窗口缩放/侧栏调整对齐及卸载清理。
2. **全量与打包检查**：提交前通过 `npm.cmd run verify -- --all` 与 `npm.cmd run build`。
3. **Windows 实窗目视与基准核验**：在浅色与深色主题下确认浮层贴合触发器无偏移与阴影裁切、指示器无漂移、代码文字与下伸笔画清晰完整；执行 `node scripts/bench/run-motion-bench.mjs` 核对与基线数据无性能回退。
