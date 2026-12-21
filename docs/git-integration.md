# 前后端桥接与接口契约

本文档记录 yug-git 当前实际落地的前后端桥接机制、`GitService` 与 Rust 接口映射、数据契约、异步状态恢复与提交结果处理规范。前后端各自的内部约束见[前端架构约定](frontend-architecture.md)与[后端架构与开发约定](backend-architecture.md)，业务语义见[本地 Git 业务规则与验收基线](local-git.md)。

## 1. NSH Mixed 桥接机制

yug-git 采用 NSH 官方 TSX + Rust 混合模式（Mixed），通过 `nsh.json` 以路径依赖引入 `ext/yug-git-native/`，直接将 Rust 原生扩展编译进宿主进程，不启动额外的本地 HTTP 服务：

- **强类型声明生成**：NSH 根据 Rust 导出的类与方法签名自动生成 TypeScript 声明，前端仅在 `src/services/native/` 边界通过 `import type` 引用。
- **后台线程调度**：Rust 导出的 `async fn` 入口运行在宿主引擎线程，所有同步 Git 进程调用与磁盘读写均转发到后台阻塞线程池执行，确保操作期间界面保持响应。
- **实例与状态持有**：前端应用持有一个原生 `GitClient` 实例；桥接层从应用数据目录打开共享的 `WorkspaceService`，按登记 ID 维护已打开的工作树与待确认的 `CommitPreview` 快照，并串行协调需要可变访问的设置写入，避免并发覆盖。
- **原生目录选择**：由于 NSH 的 TSX Picker 未提供目录选择对话框，目录选择由 Rust 侧调用系统文件夹选择对话框完成。

## 2. 前后端接口映射

除初始化、Git 版本、仓库列表、打开文件夹与目录选择外，其余所有请求均显式携带工作树 ID（`id`）。

| 分类 | 前端 `GitService` 方法 | Rust `GitClient` / 核心接口 | 关键约定 |
| --- | --- | --- | --- |
| 初始化与环境 | `initialize` / `gitVersion` / `pickFolder` | `initialize` / `git_version` / `pick_folder` | Git 不可用与配置读取失败分别返回结构化错误；空列表时引导打开文件夹 |
| 仓库管理 | `repositories` / `openFolder` / `activateRepository` | `repositories` / `open_folder` / `activate_repository` | 支持子目录进入，按工作树根目录去重并更新最近打开顺序 |
| 仓库维护 | `setPinned` / `removeRepository` / `relocateRepository` | `set_pinned` / `remove_repository` / `relocate_repository` | 移除只清列表与草稿不删磁盘文件；重新定位保留 ID、置顶与草稿 |
| 工作区与差异 | `overview` / `fileDiff` | `overview` / `file_diff` | 概览一次返回 `HEAD`、分支、上游、进行中操作与带资格的文件列表；`fileDiff` 支持可选 `fullContext` 按需展开完整上下文 |
| 历史与详情 | `history` / `commitDetail` / `commitFileDiff` | `history` / `commit_detail` / `commit_file_diff` | `history` 支持 `scope`（`currentHead` / `allBranches` / `branch`）、`branch` 与全仓库 `query` 并返回 `scanTruncated`；`commitDetail` 支持可选 `parent` 切换合并提交对比父提交；`commitFileDiff` 支持可选 `fullContext` |
| Worktree 管理 | `listWorktrees` / `createWorktree` / `removeWorktree` | `list_worktrees` / `create_worktree` / `remove_worktree` | 列出关联工作树状态与已合并标记；新建与移除均受仓库级共享写锁保护，移除返回 `removedRepositoryIds` 供前端同步清理仓库列表与状态 |
| 暂存箱（Stash） | `listStashes` / `stashDetail` / `stashFileDiff` / `createStash` / `applyStash` / `popStash` / `dropStash` | `list_stashes` / `stash_detail` / `stash_file_diff` / `create_stash` / `apply_stash` / `pop_stash` / `drop_stash` | 详情区分 `tracked` / `untracked` 文件来源；应用/弹出/删除前复核 `commitId` 防漂移，返回冲突清单、`partialWarning` 与刷新后概览 |
| 文件系统监听 | `startWatch` / `setWatchMode` / `stopWatch` / `stopWatchAndWait` | `start_watch` / `set_watch_mode` / `stop_watch` / `stop_watch_and_wait` | 单槽位监听器按窗口三态切档，支持异步停止与移除/重定位前等待 OS 句柄释放 |
| 草稿管理 | `loadDraft` / `saveDraft` / `clearDraft` | `load_draft` / `save_draft` / `clear_draft` | 按工作树独立保存说明与已选路径；提交接口本身不自动清理草稿 |
| 预览与提交 | `previewCommit` / `commit` / `cancelPreview` | `preview_commit` / `commit` / `cancel_preview` | 支持普通提交与 `amend` 模式；Rust 持有完整预览快照并返回一次性预览令牌，确认时消费并复核版本 |
| 单文件撤销 | `discardFile` | `discard_file` | 撤销指定文件并返回刷新后的概览（刷新失败时单独保留刷新错误） |
| 远程同步 | `fetch` / `pull` / `push` | `fetch` / `pull` / `push` | 分别返回同步结果与刷新后的概览；`pull` 仅快进，`push` 无上游时自动发布 |
| 分支操作 | `switchBranch` / `createBranch` / `mergeBranch` / `updateAndMergeBranch` / `deleteBranch` | `switch_branch` / `create_branch` / `merge_branch` / `update_and_merge_branch` / `delete_branch` | 合并返回冲突状态与冲突文件清单；删除支持安全删除与二次确认后的强制删除 |

> 注：`GitService` 中保留的 `read` / `execute` 方法仅用于独立模拟测试入口的演示与旧测试兼容，真实原生服务不依赖这两个入口。

## 3. 核心数据契约

- **仓库与分支**：仓库 ID 仅用于内部定位，展示名取自根目录，重名时附加路径区分。`HeadInfo` 明确区分正常分支（`branch`）、尚无提交（`unborn`）与分离状态（`detached`）；上游跟踪区分无上游、有上游但计数未知、以及已知领先/落后数。
- **文件与资格**：保留 `path`、`originalPath`、`kind`、`state` 与 `eligibility`。`state` 区分普通变化（含暂存区与工作区两列）、未跟踪与冲突；目录名与文件名仅供显示，禁止前端拼接还原 Git 路径；禁用原因直接使用后端返回的中文说明。
- **差异内容**：工作区差异与历史差异共用 `DiffContent` 三态——文本补丁（含 `truncated` 标志，128 KiB 上限）、二进制摘要、受限原因。读取失败通过错误通道单独表达，不混入空差异。
- **历史记录**：保留完整提交 ID、按 Git 顺序排列的完整父提交 ID 列表、本地分支、标签、作者、秒级时间戳与多行说明；短 ID、展示日期与拓扑图列位置由前端派生计算。
- **结构化错误**：统一传递 `kind`、`operation`、`target`、`reason`、`nextStep`、`diagnostics` 与 `affectedPaths`。桥接层显式返回结构化结果对象而非抛裸异常，前端区分业务失败与通信中断，不按本地化错误文字做分支判断。

## 4. 异步隔离与恢复规范

### 过期请求丢弃

每类异步读取分别维护请求序号与目标上下文；切换工作树、重新定位工作树或销毁视图时立即使旧请求失效，迟到响应直接丢弃：

| 读取类型 | 额外核对维度 | 恢复策略 |
| --- | --- | --- |
| 工作树概览 | 切换序号与刷新序号 | 打开、切换、主动刷新、获焦静默刷新或写操作后更新；读取失败不得显示为工作区干净 |
| 工作区差异 | 概览版本、路径、比较视角 | 仅更新当前选中文件，失败支持单独重试 |
| 历史分页 | 查询序号、固定 `startCommit`、偏移量 | 下一页失败保留已加载记录，刷新时从新 `HEAD` 重新开始 |
| 提交详情与历史差异 | 完整提交 ID、比较基准、路径 | 切换提交时旧结果不得写入新详情 |
| 草稿与提交预览 | 编辑版本、选中路径与说明 | 迟到草稿不覆盖新输入；编辑或取消后旧预览立即失效 |

### 草稿、预览与写操作保护

- **草稿防抖保存**：停止编辑约 400 毫秒后合并保存，切换工作树前优先落盘待保存内容；保存与清除按顺序执行；仅清理已确认提交对应的草稿，避免误清提交后新输入的内容。
- **预览生命周期**：修改选择、修改说明、切换模式、取消、切换仓库、移除或重新定位均使原预览失效。执行写操作期间锁定目标保护，禁止重复提交及切换、移除、重新定位目标工作树。

### 写操作结果与异常恢复

| 结果场景 | 界面行为 |
| --- | --- |
| 提交成功、核对一致且刷新成功 | 应用返回概览，从新 `HEAD` 重读历史，清理对应草稿；若为「提交并推送」则继续执行推送 |
| 写操作成功但刷新概览失败 | 保留已成功的结果与提交 ID，提示刷新失败并仅提供重新读取，绝不引导重试写入 |
| 提交成功但内容不一致或核对不可用 | 展示实际差异路径或无法核对的原因，保留现场信息，不改写历史 |
| `versionChanged` | 高亮受影响文件，刷新概览并要求用户重新预览确认 |
| `branchNotMerged` | 提示目标分支尚未合并，引导用户二次确认后选择强制删除 |
| `worktreeDirty` | 非强制清理关联工作树时检测到未提交改动或未跟踪文件，引导用户二次确认后执行强制清理 |
| `worktreeLocked` | 目标工作树已锁定，禁用清理并展示 `lockReason`，不自动解锁或强制删除 |
| `localChangesBlocked` | 切分支、合并或拉取因本地改动受阻时，在 `NoticeBanner` 展示受影响文件并提供「打开暂存箱」快捷按钮 |
| 合并发生冲突 | 保留冲突状态与最新概览，在界面内联展示冲突文件列表与可折叠诊断 |
| `gitLocked` / `missingIdentity` / `commitInProgress` | 展示原因与下一步建议，不删除锁文件，不重复执行 |
| `gitCommandFailed` | 保留草稿与现场，展示脱敏诊断与可能遗留的路径 |
| `commitResultUnknown` 或写入发出后通信中断 | 保留原目标、说明与路径，提示用户通过历史、暂存区与工作区核对真实结果，禁止自动重试 |
