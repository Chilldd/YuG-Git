# Experience V3 · Linux 原生验收记录

后续的[窄窗与键盘审阅迭代](iteration/README.md)记录了最新实现和复测结果。本页保留首版原始对照。

基线是包含 #42 的 `master@5929bd6`。UI 分支先保存独立改动，再合入这份基线。当前实现、[视觉决策](../../DESIGN.md)、[设计规范](../design-system.md)与[动效清单](../motion-system.md)共用一套 NSH 组件。参考依据为公开资料，未购买课程，也未对参考产品做完整实机对标。Minimap 和复杂的图谱过渡留在探索清单。

## 先看一轮审阅

[下载 32 秒录屏](review.mp4) · Linux 原生 NSH 窗口，1280×800，20 fps 采集，使用[模拟仓库](../../tests/ReviewLab.tsx)和正式 Shell。录制帧率不用于性能计算。视频中快速切换文件、切统一模式、换行、展开上下文、滚动并跳转更改，随后操作模拟响应菜单，观察外部修改使复核失效，再逐个确认 6 个文件、全选、预览、提交并打开历史。这里的提交只修改内存。录制后优化了圆角和键盘焦点，以下主视图截图采用优化后的绘制。

| 主题 | 之前 | V3 |
| --- | --- | --- |
| 暖纸白 | ![原浅色](before/light-1280.png) | ![V3 浅色](after/light-1280.png) |
| 石墨 | ![原深色](before/dark-1280.png) | ![V3 深色](after/dark-1280.png) |
| 历史 | [浅](before/light-history.png) · [深](before/dark-history.png) | [浅](after/light-history.png) · [深](after/dark-history.png) |

### 可阅读区域

同一 MockApp、同一文件、默认分栏，减少动态效果。测量值取自 NSH 的 `app.layout("id:diffViewport")`，包括行号与分隔行，不含文件头和工具栏。两种主题布局一致。原生窗口截图只包含客户区，可能比标称尺寸少几个像素。

| 窗口 | 基线 DIP | V3 DIP | 面积变化 | 之前 | V3 |
| --- | --- | --- | --- | --- | --- |
| 1440×900 | 1157×750 | 1139×746 | −2.08% | [浅](before/light-1440.png) · [深](before/dark-1440.png) | [浅](after/light-1440.png) · [深](after/dark-1440.png) |
| 1280×800 | 997×650 | 979×646 | −2.41% | [浅](before/light-1280.png) · [深](before/dark-1280.png) | [浅](after/light-1280.png) · [深](after/dark-1280.png) |
| 1024×720 | 741×570 | 723×566 | −3.11% | [浅](before/light-1024.png) · [深](before/dark-1024.png) | [浅](after/light-1024.png) · [深](after/dark-1024.png) |
| 900×540 | 619×392 | 601×388 | −3.90% | [浅](before/light-900.png) · [深](before/dark-900.png) | [浅](after/light-900.png) · [深](after/dark-900.png) |

用水平 18、垂直 4 DIP 换取阅读区边界与分层文件头。窄屏动作收进更多菜单。900×540 下再用 NSH 字体倍率 [1.25](after/font-1.25.png) 和 [1.5](after/font-1.5.png) 从菜单执行复核并检查 1/6。系统 DPI 缩放另需验证。

## 真实 Git 与模拟数据的边界

- `npm run dev -- --target linux` 启动正式 App.tsx，隔离配置与临时 Git 仓库。实测[审阅到 2/3](linux/git-review.png)、[展开上下文](linux/git-expanded.png)、[连续滚动](linux/git-scroll.png)、[打开第二块撤销确认](linux/git-confirm.png)并用 Escape 取消。确认前不执行写入。
- 从外部修改文件后，本次监听保守地把两份确认都作废，进度从 2/3 降至 0/3，显示[待复核](linux/git-stale.png)。再确认恢复到 1/3。不能保证所有平台的监听都能精确到单个文件。
- [历史中的 Revert](linux/git-log.png) 在工作树不干净时被阻止。[工作树](linux/git-worktree.png)、[外部工具设置](linux/tools.png)、[克隆对话框](linux/clone.png)进行了实窗检查。真实写入和外部程序调用由独立的临时仓库集成测试覆盖，外部工具使用受控辅助程序，未启动用户编辑器或终端。
- [交互实验](../../tests/ReviewLab.test.tsx)对同一服务接口注入慢响应、失败、外部变更和截断，验证切换文件后迟到响应不能确认新文件、扩大预览后才能确认、复制按 Git 的单个 @@ 范围取值。模拟入口只在测试中挂载。

## 性能与取舍

Linux x86_64，2 个 CPU 配额，Xvfb 1600×1000，GTK Cairo，60 Hz，NSH 0.10 开发宿主，MockApp 1280×800。基线和 V3 各运行原始 motion-bench 三轮。中间云环境曾暂停，续跑时恢复相同配置与显示器参数，宿主调度和负载可能波动。以下按 NSH 每秒日志剔除各场景每轮启动的第一秒及零刷新率样本，报告有效秒的平均帧耗时、秒级 P95 的均值、超预算比例的均值及最大 RSS。日志未提供逐帧样本，无法计算所有帧合并后的 P95。60 Hz 单帧预算约 16.67 ms。

| 场景 | 平均耗时 ms，基线 → V3 | P95 ms | 超时帧 | 峰值 RSS MB |
| --- | --- | --- | --- | --- |
| 文件切换、统一与并排 | 4.36 → 4.19 | 8.01 → 7.35 | 2.61% → 2.23% | 256.8 → 255.4 |
| 页签、历史、仓库与弹层 | 6.03 → 6.30 | 14.24 → 13.19 | 3.62% → 3.67% | 282.4 → 280.6 |
| 改动与历史中连续切仓 | 3.85 → 4.83 | 7.70 → 10.39 | 0.83% → 1.48% | 267.8 → 264.3 |

1. [整区圆角裁剪试验](linux/whole-clip.csv)三场景 P95 分别为 16.36、18.77、13.50 ms。以切文件为例，原始日志中 paint 均值由 2.31 上升到 6.45 ms。改为四个不命中的 10 DIP 角标后降到 2.24 ms，保持原有按钮、滚动范围和动效时间。
2. 连续切仓 P95 仍比原始基线高约 35%，超预算比例上升 0.65 个百分点。该场景 layout 均值 1.04 → 1.43 ms，paint 2.34 → 2.54 ms，切换时需要重新布局文件头、复核状态和文件列表。本次未分离各控件开销，不将剩余差异归因于某个单一控件。保留这项性能风险。
3. Linux 宿主未报告 Windows 的 drawn 指标。使用[独立观察脚本](linux/damage.py)在专用显示器中采集第二、三轮 XDamage 原始矩形。仅统计完全落在 1280×800 客户区范围内的矩形。[原始基线](before/damage.txt.gz) 3441 个，[V3](after/damage.txt.gz) 3439 个，单个矩形平均面积占比 14.91% → 14.99%，中位数均为 0.15%，全窗矩形均占 0.52%。同一帧可能出现多个重叠矩形，不能视作逐帧实际重绘率。
4. 真实 Git 另测临时仓库中的 `git diff --no-ext-diff --no-color HEAD -- src/core/审阅/changes/calculateTotals.ts`，约 80 行，3 处修改。[21 次耗时](linux/git-diff-ms.txt)扣除首次预热后平均 4.82 ms、P95 5.80 ms，含进程启动，不含应用调度或渲染。

### 连续切仓专项复查

原三轮的秒级 P95 均值按轮比较为 7.58 → 9.98、7.28 → 9.50、8.26 → 11.67 ms，均超过 10% 的建议检查阈值。为核对宿主恢复和采样顺序的影响，补做了两组实窗测量，均使用 `bench/motion-bench.test.tsx --filter bench-3`。未改变停顿、动画、交互或操作次数，专项测量均未启用 XDamage。

- 先在恢复后的宿主分别连续跑三轮，[master](linux/resumed-master.csv) P95 为 9.14 ms，[V3](linux/resumed-v3.csv) 为 9.98 ms。此组有先后顺序影响。
- 再用同一临时目录、同一 Rust 宿主、同一测试文件和 MockApp、同一 X11 显示器及 GTK 渲染器，仅替换 git archive 提取的 src。A 为 5929bd6，B 为 38d113d。按 **AB、BA、BA、AB** 串行执行，双方向各两对，期间不运行其他测试。8 次均通过。[按执行时间排列的逐秒样本](linux/paired.csv)含启动秒、帧耗时、布局、绘制、CPU、内存等字段。

| 对次 | 顺序 | 基线 P95 ms | V3 P95 ms | V3 相对基线 |
| --- | --- | --- | --- | --- |
| 1 | AB | 8.53 | 7.95 | −6.8% |
| 2 | BA | 9.25 | 9.65 | +4.3% |
| 3 | BA | 9.14 | 8.70 | −4.8% |
| 4 | AB | 7.75 | 8.42 | +8.7% |

按有效秒汇总（64 / 62 秒），平均帧耗时 4.42 → 4.37 ms，秒级 P95 均值 8.666 → 8.669 ms，按四轮等权取均值则为 8.67 → 8.68 ms。超预算帧 1.23% → 1.21%，峰值 RSS 268.1 → 264.0 MB。交错场景未复现稳定的整体帧耗时回退。样本量有限，无法完全排除共享宿主负载。**原始三场景对比仍保留为未关闭的风险。**

四对样本中 V3 的 paint 均较高，汇总 2.29 → 2.58 ms，NSH commits 均值 3.67 → 5.42，CPU 21.19% → 22.23%。同期 layout 为 1.33 → 1.15 ms，JS 7.75 → 5.87 ms。各项拥有不同的采样分母，不能相加。整区裁剪已有对照并已移除，剩余开销还不能可靠归因到具体组件，未据此删减焦点反馈、复核状态或动效。

### 复现

使用 Rust 1.97、NSH 0.10.0 和 TypeScript 7.0.2。Linux 测试使用隔离的 X11 桌面与 GTK 库。工具链生成的本地 Cargo.lock 中 nsh-dev 与 CLI 同为 0.10.0，没有改动仓库依赖。

```sh
node scripts/bench/capture-surfaces.mjs
node scripts/nsh.mjs test --target linux tests/ReviewLab.test.tsx
node scripts/nsh.mjs test --target linux bench/review-walkthrough.test.tsx
node scripts/nsh.mjs test --target linux --fps -v bench/motion-bench.test.tsx
python3 docs/experience-v3/linux/metrics.py docs/experience-v3/before
python3 docs/experience-v3/linux/metrics.py docs/experience-v3/after
python3 docs/experience-v3/linux/metrics.py docs/experience-v3/linux/resumed-master.csv --isolated
python3 docs/experience-v3/linux/metrics.py docs/experience-v3/linux/resumed-v3.csv --isolated
python3 docs/experience-v3/linux/metrics.py docs/experience-v3/linux/paired.csv
```

汇总命令直接读取[基线](before/samples.csv)和[V3](after/samples.csv)样本。重新采样时，将每轮的合并输出依次保存为独立目录下的 fps1、fps2、fps3。第二轮开始前在相同 DISPLAY 运行 `python3 docs/experience-v3/linux/damage.py`，输出写入同目录下的 damage，第三轮结束后停止。再以该目录为参数运行 metrics.py。

## 验证记录

最终代码 `38d113d` 上 `npm run build` 通过，`npm run verify -- --all` 通过 **192/192**，共 196.83 秒，含边界、对比度、验证脚本、NSH 检查与测试。见[各轮命令输出摘录](linux/verification.txt)。下列结果分阶段取得，未把首次中断的 verify:full 记为整条通过。

- 先跑 `npm run verify:full`，核心 Rust 277 项、原生扩展 30 项通过。首次 NSH 187/195，暴露了标题栏拖拽命中、仓库按键分发、四个仅原生渲染器支持的截图任务和两个大列表超时。原生截图任务改由专用脚本运行，4/4 通过，保留所有原有用例。修复标题栏和焦点后，`npm run verify -- --all` 为 191/192，剩余 600 文件预览超时。预览保留原生滚动与键盘定位，只让虚拟行在已有缓冲区内分批更新，原用例在原时限内单测 14.2 秒通过。
- `npm run test:integration` 五组通过，覆盖真实临时仓库的桥接、工作树隔离、提交、撤销、暂存、远端同步及 #42 的分块撤销、索引隔离、克隆、Revert 和外部工具。该轮早于四角绘制、预览行批处理和键盘修正，Rust、服务与写入路径未变。
- Linux 原生 review 实验 3/3、仓库键盘 1/1、截图 4/4、三轮动效 9/9 通过。Git 范围解析另有无窗口单测。rapid-repository 的 clock.pause 在 NSH Linux 原生目标不支持，无窗口版本通过，原生连续切仓以 motion-bench 第三场景补充。原生构建可见 Rust 未使用导入、桥接文档及 NSH 响应式写入提示。

## 仍需平台确认

Linux 原生窗口作为开发验收。Windows 尚未实测，后续按[设计文档第 10 节](../YuG-Git-Experience-V3-Design.md#10-验收标准)确认以下项目。

- [ ] 100%、125%、150% 系统缩放，四档窗口和双主题下检查中文、SHA、长路径、字体回退、边角与分栏命中。
- [ ] 真实鼠标快速切仓、拖拽分栏、跨屏、键盘搜索与取消，观察焦点、空白闪帧和动态效果减弱模式。
- [ ] 实际编辑器和终端、长时间外部写入与失焦恢复、冲突和大仓库，核对复核失效与撤销范围。
- [ ] Windows 的 rapid-repository、repository-keyboard、全量实窗、同机动效基线与打包。特别复核连续切仓、内存和重绘面积，Linux 数据不外推至 Windows 100/120 Hz。
