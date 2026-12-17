# 本地 Git 核心库

独立的 Rust 库，通过本机 Git CLI 读取和操作已有仓库，提供工作树识别、两列文件状态、按需差异预览、单文件撤销、提交资格判断、本地历史浏览与历史差异、提交预览与按文件提交/追加提交（Amend）、本地分支写操作、远程同步（Fetch / Pull / Push），以及仓库列表和提交草稿的本机持久化。核心库不依赖 NSH 或前端框架，不直接启动通用命令入口。

## 模块边界

- `src/git/executor.rs`：本机 Git CLI 执行器。按参数数组启动进程，显式指定工作目录，分开捕获标准输出和错误输出，清除继承的仓库定位环境变量，不经过 shell。
- `src/git/worktree.rs`：识别工作树根目录、区分裸仓库和非仓库、解析工作树对应的 Git 元数据目录，并提供统一的根目录复核 `validate_worktree_root`。所有绑定工作树的读取和写入入口执行前都会复核目录仍指向原工作树根目录，避免原仓库元数据被移走后向上读到父仓库。
- `src/git/status.rs`、`src/git/status_parse.rs`、`src/git/branches.rs`、`src/git/operations.rs`：读取并解析 `status --porcelain=v2 -z --branch`、本地分支与上游跟踪、进行中的合并或变基等操作。状态解析按 NUL 分隔并拒绝缺少结尾 NUL 的截断输出；同名的“暂存删除 + 未跟踪”记录合并为一个两层变化项；子模块条目保留类型标记。
- `src/git/history.rs`、`src/git/history_parse.rs`：读取当前 HEAD、校验完整提交对象、按固定起始提交读取提交日志、读取本地分支与标签，以及解析提交间的改动文件列表。提交日志、引用和改动列表都按 NUL 或固定字段解析，拒绝缺少结尾 NUL 的截断输出。
- `src/git/diff.rs`：组织 Git 差异调用、禁用外部差异程序和文本转换、识别二进制改动、生成空树对象 ID。所有路径按字面值传递，支持工作区比较与提交树之间的比较。
- `src/git/entries.rs`：读取索引条目及意向添加标志、读取提交树条目、按 Git 换行与过滤规则计算工作区文件内容摘要、读取当前分支和提交父节点、列出完整提交树。索引和树输出按 NUL 分隔，拒绝截断、重复路径和未请求路径。
- `src/git/commit.rs`：提交相关的底层 Git 写操作。检查常见 Git 锁文件、预检提交身份、只对选定未跟踪路径执行意向添加、撤回单条意向添加登记，以及以 `--only` 和标准输入提交说明执行普通提交与 `--amend` 追加提交。
- `src/git/discard.rs`、`src/git/remote.rs`：单文件撤销、远程拉取（`--ff-only`）、推送（含无上游自动发布）与获取（`fetch`）的底层 Git 调用，以及分支切换、新建、合并、更新并合入与删除操作。
- `src/changes/`：按需差异与单文件撤销用例和公开类型。差异仅读取调用方选中的文件，支持 HEAD 到工作区、HEAD 到暂存区、暂存区到工作区三种比较，文本预览超过上限时保留有效前缀并标记截断，历史差异复用同一份二进制与截断处理规则；`discard.rs` 实现单文件安全撤销与重命名恢复。
- `src/history/`：本地历史用例和公开类型。提供固定起始提交的分页列表、单个提交详情与改动文件列表，以及按提交、比较父提交和路径读取历史差异；只接受经过校验的完整提交 ID。
- `src/commit/`：提交用例和公开类型。`eligibility.rs` 统一判断整个工作树或单个文件是否允许提交；`preview.rs` 生成不可变提交预览并记录快照（含 `amend` 模式与改写已推送提交的风险判断）；`validate.rs` 在写入前按原工作树、分支、HEAD、操作状态、路径、暂存条目和工作区内容复核预览；`intent.rs` 记录并安全撤回意向添加登记；`execute.rs` 组织写入、分类失败和结果未知；`verify.rs` 核对新提交的分支、父提交和实际文件树；`model.rs` 定义公开请求、预览、核对结果类型。
- `src/workspace/`：工作树概览与业务编排。`WorkspaceService` 提供打开、切换、重新定位、重新读取概览、查询资格、读取差异、单文件撤销、历史查询、提交预览、提交/追加提交、分支写操作、远程同步和草稿操作；`overview.rs`、`branch.rs`、`remote.rs` 分别组织概览、分支和远程用例；提交并发保护在进程内按规范化工作树根目录共享，跨 `WorkspaceService` 实例生效。
- `src/settings/`：仓库列表、置顶、最近打开顺序和提交草稿的本机 JSON 配置。修改时先写入同目录临时文件再替换目标文件；读取或解析失败时返回错误，不覆盖原文件。
- `src/error.rs`：统一的 `CoreError` 与 `ErrorKind`，包含操作、目标、原因、下一步建议、脱敏截断后的诊断输出和相关路径。

依赖方向为 `workspace -> changes / commit / history / git / settings`，`history -> changes / git`，`changes -> git`，`commit -> git / settings`（只引用工作树标识类型），`git` 与 `settings` 不依赖上层；模块之间不回调，所有操作显式携带工作树或设置路径，不保存全局当前仓库。

## 公开接口

主要入口为 `WorkspaceService`：

```rust
use yug_git_core::{CommitRequest, CommitSelection, DiffComparison, WorkspaceService};

let mut service = WorkspaceService::open("/path/to/app-data/local-git.json")?;
let version = service.git_version()?;
let worktree = service.open_folder("/path/to/repository/any-subdirectory")?;
let overview = service.overview(&worktree)?;
println!("{version}");
for file in &overview.files {
    println!(
        "{} {:?} {:?} -> {:?}",
        file.path, file.state, file.eligibility, file.kind
    );
}
if let Some(file) = overview.files.first() {
    let diff = service.file_diff(&worktree, &file.path, DiffComparison::HeadToWorktree)?;
    println!("{:?}", diff.content);
    let preview = service.preview_commit(
        &worktree,
        CommitSelection {
            message: "示例提交说明".to_owned(),
            paths: vec![file.path.clone()],
        },
    )?;
    let result = service.commit(&worktree, CommitRequest::new(preview))?;
    println!("提交 ID：{}", result.commit_id());
}
```

主要操作：

| 接口 | 行为 |
| --- | --- |
| `WorkspaceService::open(path)` / `with_git(path, GitCli)` | 读取设置文件；文件不存在时使用空设置。`with_git` 供应用入口注入 Git 可执行文件或测试隔离环境 |
| `open_folder(folder)` | 从目录或任意子目录识别工作树根目录；按根目录去重，更新最近打开顺序并返回 `Worktree` |
| `activate_repository(id)` | 切换到已登记工作树，确认目录仍指向原工作树根目录后更新最近打开顺序 |
| `repositories()` | 返回仓库列表：置顶项在前，其余按最近打开顺序排列 |
| `set_pinned(id, pinned)` | 修改置顶偏好并持久化 |
| `remove_repository(id)` | 从列表移除并清理该工作树草稿；不删除磁盘文件 |
| `relocate_repository(id, folder)` | 为失效目录重新绑定有效工作树，保留标识、置顶偏好和草稿；目标根目录已被其他条目占用时返回冲突错误 |
| `overview(worktree)` | 每次调用都重新执行只读 Git 读取，不缓存结果；返回 `WorkspaceOverview`，其中每个文件项携带提交资格 |
| `file_eligibility(worktree, path)` | 重新核对当前状态并返回指定文件的 `FileCommitEligibility`；路径不在当前文件清单中时返回 `InvalidRequest` |
| `file_diff(worktree, path, comparison)` | 仅读取选中文件的差异，不修改暂存区；`path` 必须是最近一次概览中的 `FileStatus.path`，未知路径返回 `InvalidRequest` |
| `history(worktree, HistoryRequest)` | 从固定起始提交分页读取本地历史，不修改仓库；首次可使用 `start_commit: None` 从当前 HEAD 开始，后续页传入上一页返回的 `start_commit` 和 `next_offset` |
| `commit_detail(worktree, commit_id)` | 读取单个提交的元数据、默认比较基准和改动文件列表；`commit_id` 必须是经过校验的完整提交 ID |
| `commit_file_diff(worktree, commit_id, parent_id, path)` | 按提交、可选的比较父提交和路径读取历史文件差异；`parent_id` 为 `None` 时合并提交使用第一父提交、首次提交使用空目录，`path` 必须来自该比较基准下的改动列表 |
| `preview_commit(worktree, CommitSelection)` | 校验选择并生成 `CommitPreview`（支持普通提交与 `amend` 追加提交模式）；记录分支、HEAD、说明、暂存条目和工作区内容摘要，不修改仓库、索引或配置 |
| `commit(worktree, CommitRequest)` | 复核预览后对选中文件执行提交或追加提交，返回 `CommitResult`；成功后按要求重新读取概览并单独保留刷新结果 |
| `discard_file(worktree, path)` | 撤销单个普通文件的未提交改动（含重命名恢复），拒绝子模块、未跟踪目录、冲突文件及存在进行中操作或锁文件的仓库，返回刷新后的概览 |
| `fetch(worktree)` / `pull(worktree)` / `push(worktree)` | 执行远端获取、仅快进拉取（`--ff-only`）与推送（无上游时自动发布并建立跟踪），返回同步结果与刷新后的概览 |
| `switch_branch` / `create_branch` / `merge_branch` / `update_and_merge_branch` / `delete_branch` | 执行切换、新建、合并、不切当前分支的更新并合入、以及安全/强制删除本地分支；合并冲突时保留现场并返回冲突清单，未合并分支安全删除返回 `BranchNotMerged` |
| `save_draft(worktree, draft)` / `load_draft(worktree)` / `clear_draft(worktree)` | 按工作树保存、读取和清除 `CommitDraft`（提交说明与已选路径）；提交接口不会自动修改草稿 |

`WorkspaceOverview` 包含：

- `head`：`Head::Branch`、`Head::Unborn`（尚无提交的分支）或 `Head::Detached`。
- `branches`：本地分支列表、当前分支标记以及可选的 `UpstreamTracking`。
- `operation`：`Merge`、`Rebase`、`CherryPick`、`Revert` 或 `None`。
- `files`：Git 状态记录，保留暂存区和工作区两列状态、重命名原路径、未跟踪和未合并冲突；忽略文件默认不列出。`is_clean()` 仅在 `files` 为空时为真。

`FileStatus` 包含：

- `path` 与可选的 `original_path`：Git 相对路径；重命名时 `path` 为新路径，`original_path` 为旧路径，选择与校验需要同时包含两端。
- `state`：`FileState::Changed { index, worktree }`、`FileState::Untracked` 或 `FileState::Unmerged { index, worktree }`。暂存删除后又在工作区出现同名未跟踪文件时合并为 `Changed { index: Deleted, worktree: Untracked }`。
- `kind`：`FileKind::Regular`、`FileKind::Submodule` 或 `FileKind::Directory`。未跟踪目录（例如嵌套 Git 仓库）在状态中带结尾 `/`，标记为 `Directory`。
- `eligibility`：`FileCommitEligibility::Allowed` 或 `FileCommitEligibility::Blocked(CommitBlockReason)`；`block_reason()` 返回阻止原因，`reason_message()` 返回可展示的中文说明。`is_committable()` 是 `Allowed` 的快捷判断。

`AheadBehind` 只来自本地 Git 已知的上游跟踪引用，不执行网络操作；没有上游时 `UpstreamTracking` 为 `None`，不会显示为零。

## 文件状态与提交资格

概览直接返回每个文件项是否允许按文件提交及原因，提交预览、执行前复核与界面禁用使用同一份规则。

整个工作树只读的情况：

- 存在未解决的冲突：所有文件项返回 `CommitBlockReason::UnresolvedConflict`。
- 正在合并、变基、挑选提交或回退提交：所有文件项返回 `CommitBlockReason::OngoingOperation`。
- HEAD 直接指向提交而未指向分支：所有文件项返回 `CommitBlockReason::DetachedHead`。
- 正常新分支尚无提交时允许首次提交。

单个文件只读的情况：

- 同一路径在暂存区和工作区都有变化，包括暂存删除后又出现同名未跟踪文件：`TwoLayerChanges`。
- 子模块：`Submodule`。
- 未跟踪目录（例如嵌套 Git 仓库）：`UntrackedDirectory`。这类路径不能按普通文件勾选，也不能读取文件差异。
- 类型变化：`TypeChanged`。
- Git 识别的复制状态：`Copied`。
- 路径同时出现在其他状态项中（例如重命名旧路径又被同名未跟踪文件占用）：`OverlappingPath`。
- 状态无法对应明确提交内容：`UnsupportedState`。

其余普通文件允许选择：仅工作区修改或删除、仅暂存区修改/新增/删除、已识别重命名的单个状态项，以及未跟踪的普通文件。未识别的重命名按独立的删除项和未跟踪新增项展示，不推测配对。勾选本身不执行暂存或取消暂存。

## 提交预览与按文件提交

### 请求、预览与路径格式

- `CommitSelection { message, paths }` 是生成预览的输入。`message` 不能为空或仅包含空白；`paths` 必须非空、无重复，并且每项精确匹配当前 `WorkspaceOverview.files` 中的 `FileStatus.path`。
- 路径使用 Git 相对路径，以 `/` 分隔并保持原始 UTF-8 内容。空路径、绝对路径、包含 `..` 或非普通目录部分的越界路径、当前清单中不存在的路径、目录/子模块/类型变化/复制/两层变化等只读项都会被拒绝为 `InvalidRequest`。
- 重命名状态项只需在 `paths` 中选择其 `FileStatus.path`（新路径），预览会自动展开旧、新两个端点；旧路径必须在新路径中对应 `original_path`。两个端点都会进入版本校验和提交路径列表。
- `CommitPreview` 绑定 `worktree_id`、规范化后的 `worktree_root`、`branch`、`head`（尚无提交时为 `None`）、`message` 和按选择顺序排列的 `files`。
- `CommitFilePreview { path, original_path, action, paths }` 中 `action` 为 `Added`、`Modified`、`Deleted` 或 `Renamed`；`paths` 是实际参与提交校验的端点快照列表，重命名包含旧路径（`Deleted`）和新路径（`Added`）。
- `CommitPathPreview { path, action, staged, worktree }` 中：
  - `staged` 是预览时的暂存区条目；未跟踪路径或暂存删除时为 `None`。
  - `worktree` 是将要提交的工作区内容摘要；删除用 `None` 表示路径缺失，不使用时间戳代替内容。
  - `FileEntrySnapshot { mode, object_id }` 的 `object_id` 通过本机 Git 按路径应用换行和过滤器计算（等价于 `git hash-object --path=<路径>`），不是磁盘原始字节的摘要；模式当前支持普通文件 `100644` / `100755`。
- 预览生成只读取状态、树、索引和内容摘要，不写入索引、对象库或工作树，也不创建索引锁。
- `CommitRequest::new(preview)` 或 `From<CommitPreview>` 构造提交请求。请求本身保留预览中的工作树、分支、HEAD、说明、路径及版本快照；执行时还会重新读取并核对，不信任调用方修改后的预览内容。

### 执行前复核与并发控制

1. 执行提交时先确认请求来自同一个已打开工作树（`worktree_id` 与规范化根目录都一致），再重新读取工作树根、状态、分支、HEAD、进行中的操作、冲突和文件资格。
2. 分支、HEAD、分离状态、进行中操作或工作树冲突发生变化时返回 `VersionChanged`，`affected_paths()` 列出受影响的选中路径；所选文件的暂存条目或工作区内容摘要与预览不一致时也返回 `VersionChanged`，`affected_paths()` 精确列出发生变化的路径，提示刷新后重新预览确认，不自动重试。
3. 同一工作树的提交写入由进程内写保护串行化，保护按规范化工作树根目录在进程内共享，`WorkspaceService` 的其他实例对同一工作树同样互斥；已有提交请求正在执行时，新的提交直接返回 `CommitInProgress`，不进入 Git 写入。预检和真正写入之间仍可能有外部工具修改，提交后核对会报告实际差异，应用不会静默重试或覆盖外部改动。
4. 写入前检查 Git 元数据目录中的 `index.lock`、`HEAD.lock`、`packed-refs.lock`；发现锁文件返回 `GitLocked`，不会删除、覆盖或等待后强行清除锁文件。
5. 写入前通过 `git var GIT_AUTHOR_IDENT` 和 `GIT_COMMITTER_IDENT` 检查提交身份，缺少 `user.name` / `user.email` 时在暂存写入前返回 `MissingIdentity`，保留仓库和索引原样。

### `--only`、意向添加与索引保护

- 已跟踪路径使用 `git --literal-pathspecs commit --only -F - -- <路径...>`：提交说明通过标准输入传入，路径按字面值传入并加 `--` 隔离选项，路径列表与说明不争用输入流。重命名同时传入旧、新两个路径，避免只提交新路径而把旧路径留在提交树中。
- `--only` 只把所选路径的工作区内容写入新提交，并保留其他路径原有的暂存版本和工作区内容；不会先全量暂存、清空暂存区或用旧索引整体覆盖当前索引。其他路径的已暂存修改、部分暂存和未暂存修改不会被带入提交。
- 仅对选中的未跟踪普通文件执行 `git --literal-pathspecs add --intent-to-add -- <路径...>`，不暂存其他未跟踪文件，也不读取全量目录。首次提交同样适用：意向添加后按 `--only` 提交所选路径，未勾选文件保持未跟踪。
- 意向添加会登记路径。记录时保存该路径的意向条目标识、模式和工作区内容摘要；提交明确失败且未创建提交时，仅在索引仍是本次意向登记且工作区内容仍与记录一致时用 `update-index --force-remove` 撤回该条目。若钩子或外部操作改写了该条目或工作区内容，则保留现场并把未撤回路径放在错误的 `affected_paths()` 中。失败后先核对 HEAD 与分支是否变化，再决定是否撤回意向登记或报告锁；HEAD 或分支变化按结果未知处理，不撤回意向登记。
- 提交结果未知时不撤回意向添加登记，保留现场供重新读取历史与暂存区核对。
- 钩子、签名和用户配置不会被跳过：不附加 `--no-verify`、`--no-gpg-sign` 或覆写配置选项；失败时保留脱敏后的 Git 诊断信息。

### 失败分类与提交后核对

- 失败后先读取当前 HEAD 与分支：无法读取或与预览不一致时返回 `CommitResultUnknown`，不撤回意向登记、不报告锁，也不自动重试；确认 HEAD 与分支未变化后，才继续检查锁文件、身份和失败原因。
- `GitLocked`：存在 Git 锁文件。只报告锁路径，不删除锁。
- `MissingIdentity`：缺少 Git 提交身份。
- `GitCommandFailed`：其他 Git 提交失败（包括钩子拒绝、签名程序失败、Git 自身致命错误），诊断信息保留在 `diagnostics()` 中；无法仅凭提交命令退出码 1 断言钩子拒绝，因此不会因此返回 `HookRejected`；若已创建意向添加且可确认未变则自动撤回，否则列出保留路径。
- `CommitResultUnknown`：提交进程执行异常、失败后分支或 HEAD 已变化、提交命令成功但无法读取归属信息或当前分支/新 HEAD 父提交与预览不一致、或无法读取新 HEAD 等无法确定是否创建或是否归属本次操作的情况。错误目标为原目标 `分支@预期父提交`，原因包含原分支、预期父提交以及可读取时的实际分支、父提交和 HEAD，`affected_paths()` 列出所选路径；不会将 HEAD 变化或钩子创建的提交直接认定为本次成功，也不会自动重试；需要重新读取本地历史、暂存区和状态核对。
- 提交命令成功退出后，先读取新 HEAD、当前分支和新 HEAD 的父提交确认归属：仅当当前分支仍为预览分支且父提交列表与预览的原 HEAD 一致时，才认定该提交由本次操作创建；否则返回 `CommitResultUnknown` 并保留现场。归属确认后，再读取旧、新完整提交树进行核对：按预览预期树（原 HEAD 树叠加选中端点的预期内容或缺失）与实际新提交树逐路径比较，考虑 Git 换行和过滤器通过内容摘要比对，不直接比较磁盘字节。核对只依赖对象与引用，不依赖索引，因此提交成功但索引随后被钩子破坏时仍能先确认提交结果。
- `CommitVerification::Matched` 表示分支、父提交和树内容与预览一致；`Mismatched(CommitVerificationMismatch)` 表示归属已确认但实际文件树与预览不同（例如 pre-commit 钩子改写本次提交内容），保留预期/实际分支、预期/实际父提交列表以及 `CommitTreeDifference { path, expected, actual }` 差异列表，不重写历史；`Unavailable { error }` 表示提交归属已确认但无法完成树核对。
- `CommittedCommit { commit_id, branch, parent_ids, verification }` 返回已创建提交信息；外层 `CommitResult { committed, refresh }` 将其与刷新结果分开：
  - `CommitRefresh::Refreshed(WorkspaceOverview)`：提交后重新读取概览成功。
  - `CommitRefresh::Failed(CoreError)`：提交已创建但重新读取概览失败；提交 ID、父提交和核对信息仍完整保留，只提供重新读取，不重试提交。
- 提交接口不会修改仓库列表、置顶或草稿设置。钩子失败、缺少身份、签名失败、刷新失败和结果未知都不会自动清除草稿；调用方在确认提交结果后按需调用 `clear_draft`。

## 按需差异

`file_diff(worktree, path, DiffComparison)` 的返回类型为 `FileDiff`，包含 `path`、`original_path`、`comparison` 和 `DiffContent`：

- `DiffComparison::HeadToWorktree`：当前提交对比工作区；尚无提交时以空目录对比。
- `DiffComparison::HeadToIndex`：当前提交对比暂存区；尚无提交时与空目录对比。
- `DiffComparison::IndexToWorktree`：暂存区对比工作区。
- `DiffContent::Text { patch, truncated }`：文本差异。`patch` 为 Git 统一差异文本；超过 `DIFF_PREVIEW_LIMIT_BYTES`（128 KiB）时保留有效 UTF-8 前缀并令 `truncated` 为 `true`。
- `DiffContent::Binary { summary }`：二进制改动只返回变化说明，不返回文件内容。
- `DiffContent::Limited { reason }`：子模块、未跟踪目录（例如嵌套 Git 仓库）、冲突文件、暂存删除后出现同名未跟踪文件时的整体对比，或无法按 UTF-8 展示的差异，返回具体受限原因。

差异行为：

- 普通文件删除时展示被删除的原文；未跟踪文件在 HEAD 到工作区、暂存区到工作区比较时展示完整新增内容。
- 同一路径存在两层变化时，可以分别读取 `HeadToIndex` 和 `IndexToWorktree`。即使工作区内容已经改回 HEAD，也仍可通过 `HeadToIndex` 读到暂存版本，不会被隐藏。
- 重命名项同时以旧、新路径作为字面路径参数读取差异，返回结果保留两端路径。
- 暂存删除后又出现同名未跟踪文件时，`HeadToIndex` 展示暂存删除，`IndexToWorktree` 展示新文件新增；整体 `HeadToWorktree` 返回受限原因，提示分别查看两层。
- 所有差异调用附加 `--no-optional-locks`、`--no-ext-diff`、`--no-textconv`、`--no-color`，不执行外部差异程序或文本转换，不修改暂存区或创建索引锁。

## 本地历史与历史差异

`history(worktree, HistoryRequest)` 每次调用都重新读取仓库，不缓存历史：

- `HistoryRequest { start_commit, offset, limit }`：`start_commit` 为 `None` 时在本次请求开始时读取当前 HEAD 并固定为起始提交；继续翻页时必须传入上一页返回的 `start_commit`，避免新提交导致后续页漂移。`limit` 必须大于 0；调用方可随时用 `start_commit: None` 从新的 HEAD 重新开始查询。
- `HistoryPage { start_commit, commits, next_offset }`：`start_commit` 是本次查询固定的起始提交，仓库尚无提交时为 `None`；`commits` 按 Git 拓扑顺序从新到旧排列；`next_offset` 是下一页应使用的偏移量，没有更多提交时为 `None`。尚无提交的仓库返回空历史和 `next_offset: None`。
- `CommitSummary`：包含完整提交 ID `id`、保持 Git 父顺序的完整 `parent_ids`（合并提交保留全部父提交，跨页仍能还原父子关系）、指向该提交的本地分支 `branches`、标签 `tags`（附注标签解析到其目标提交）、作者名称与邮箱 `author_name` / `author_email`、作者时间 `author_time`（Unix 时间戳，秒）以及完整说明 `message`（保留内部换行，去掉末尾换行）。
- 历史只接受经过校验的完整提交 ID：必须是 40 位或 64 位十六进制提交 ID，并通过 `cat-file -t` 确认为提交对象；不接受 `HEAD`、分支名、标签名、`HEAD~1` 或缩写 ID。标签对象、树对象、二进制对象或不存在的 ID 都返回 `InvalidRequest`。

`commit_detail(worktree, commit_id)` 返回 `CommitDetail { commit, base, files }`：

- `commit` 为该提交的 `CommitSummary`。
- `base` 为默认比较基准 `CommitBase`：首次提交为 `CommitBase::EmptyTree`（与空目录比较），其余为 `CommitBase::Parent { commit_id }`，其中合并提交使用第一父提交。
- `files` 为按 `git diff --name-status -z --find-renames` 解析的改动文件 `CommitFileChange { path, original_path, status }`。`status` 为 `Added`、`Modified`、`Deleted`、`Renamed`、`Copied` 或 `TypeChanged`；重命名和复制保留旧路径 `original_path` 和新路径 `path`，路径中的中文、空格、方括号和以 `-` 开头的名称保持原样。

`commit_file_diff(worktree, commit_id, parent_id, path)` 按需读取单个文件的差异，返回 `CommitFileDiff { commit_id, base, path, original_path, content }`：

- `parent_id` 为 `None` 时与默认基准比较（首次提交为空目录，其余为第一父提交）；传入 `Some(parent_id)` 时可指定该提交的其他父提交，父提交 ID 必须是完整十六进制 ID 且确实属于该提交，否则返回 `InvalidRequest`。
- `path` 必须是该提交在所选比较基准下改动列表中的 `path`（重命名使用新路径）；不在列表中返回 `InvalidRequest`。
- `base` 返回实际使用的比较对象，便于界面标注与核对。
- `content` 复用 `DiffContent` 的文本、二进制和受限规则：文本超过 `DIFF_PREVIEW_LIMIT_BYTES` 时保留有效 UTF-8 前缀并标记截断；二进制只返回变化说明；所有历史差异调用同样禁用外部差异程序和文本转换，并保持暂存区与索引不变。

## 数据与路径约定

- 工作树路径保存为规范化后的绝对路径，Windows 下去除扩展长度前缀，按不区分大小写比较。不同关联工作树根目录不同，因此不会共用标识；提交预览和并发写保护都按原工作树标识与根目录绑定。
- 文件状态与提交路径中的路径是 Git 输出的相对路径，使用 `/` 分隔并保持原始 UTF-8 内容；含中文、空格、方括号、长路径和以 `-` 开头的路径不会按空格或换行切分。
- 未跟踪目录（例如嵌套 Git 仓库）的状态路径以 `/` 结尾，例如 `嵌套仓库/`；不会作为普通文件读取内容、差异或提交。
- 差异和提交命令使用 `--literal-pathspecs` 并在选项与路径之间加入 `--`，路径不会作为命令选项或被当作通配模式；差异展示临时关闭 `core.quotePath` 以直接显示中文路径，不改动仓库配置。
- 提交预览的工作区内容摘要通过 `git hash-object --path=<路径>` 计算，遵循仓库的换行和过滤器配置；提交后按 Git 对象摘要核对提交树，不把磁盘原始字节与仓库对象直接比较。
- 无法按 UTF-8 无损表示的状态路径返回 `InvalidGitOutput`，不会被当作空仓库或干净工作区；无法读取的提交树也会使核对返回 `Unavailable`，不会误判为匹配。
- 提交草稿按工作树标识保存，同一仓库的不同关联工作树互不影响；重新定位保留草稿，从列表移除会清理草稿；提交接口不自动读写草稿。
- 设置文件当前为 JSON 版本 1，调用方负责把路径放到应用数据目录。每次写入先创建同目录临时文件、刷新到磁盘，再替换目标文件；临时文件在替换失败时清理。
- 概览、差异和提交预览只使用本地读取并附加 `--no-optional-locks`，不会刷新索引或写入开发仓库。提交写入只通过明确指定的 Git 参数执行，不使用 shell。
- 本机用户配置、钩子、签名和过滤器配置不会被核心库覆盖；测试通过独立的临时 `HOME`、空的全局/系统 Git 配置和空钩子目录隔离用户环境。

## 错误分类

`CoreError::kind()` 返回：

- `GitUnavailable`：找不到或无法启动 Git。
- `RepositoryUnavailable`：目录失效、不是仓库、根目录已变化或不再对应原工作树。
- `BareRepositoryUnsupported`：裸仓库没有工作目录。
- `RepositoryNotRegistered`：仓库列表中没有指定工作树。
- `RepositoryPathConflict`：重新定位的目标工作树根目录已被其他条目占用。
- `InvalidRequest`：请求的路径为空、不在当前文件状态清单或提交改动列表中、不是可读取/可提交项、预览来自其他工作树、重命名端点或路径不匹配，以及提交 ID/父提交 ID 不是有效完整提交、不存在、不是提交对象或父提交不属于该提交。
- `GitCommandFailed`：Git 正常启动但以失败状态退出，诊断信息保留在 `diagnostics()`；包括钩子失败、签名程序失败等其他提交失败，不会仅凭提交命令退出码 1 推断为 `HookRejected`。
- `InvalidGitOutput`：输出不符合约定格式，包括空状态输出、状态或历史输出结尾 NUL 缺失、字段缺失、改动列表重复路径、索引/树条目异常或非 UTF-8 路径。
- `VersionChanged`：提交预览生成后，工作树分支、HEAD、操作状态、冲突状态、所选路径暂存版本或工作区内容发生变化；`affected_paths()` 返回受影响路径。
- `CommitInProgress`：同一工作树已有另一个提交请求正在执行。
- `GitLocked`：发现 Git 锁文件；不会删除锁文件。
- `HookRejected`：保留的兼容分类；当前核心库不根据提交命令退出码或输出单独推断钩子拒绝，提交失败不会返回该分类。
- `MissingIdentity`：缺少 Git 提交身份。
- `CommitResultUnknown`：无法确定提交是否已创建或是否归属本次操作；错误保留原目标、原分支/预期父提交和所选路径，需要重新读取历史和暂存区核对，禁止自动重试。
- `SettingsReadFailed` / `SettingsWriteFailed`：设置文件读写失败；读取失败不会覆盖原文件。
- `BranchNotMerged`：目标本地分支包含尚未合并的提交，默认安全删除被拒绝，需由调用方经用户二次确认后再决定是否强制删除。

`CoreError::affected_paths()` 返回与错误相关的 Git 相对路径（版本变化时受影响路径，或失败后无法安全撤回而保留的意向添加路径）；`Display` 在有相关路径时一并展示。`ErrorKind` 标记为非穷举枚举，调用方应保留兜底分支。

## 验证环境

本机验证环境：

- 操作系统：Windows
- Git：`git version 2.55.0.windows.3`
- Rust / Cargo：`1.96.0`

在 `native/core/` 下执行：

```text
cargo fmt --all -- --check
cargo clippy --offline --all-targets -- -D warnings
cargo test --offline
```

集成测试只使用系统临时目录中创建的独立仓库，设置专用 Git 身份、空的全局/系统配置和隔离钩子目录，覆盖：

- 打开、切换、根目录复核（含嵌套仓库元数据移走后拒绝误读父仓库）、裸仓库、关联工作树、无提交仓库、分支与上游、分离 HEAD、仓库列表与置顶持久化、重新定位和草稿隔离。
- 两列状态、子模块、类型变化、暂存删除后同名未跟踪合并、重命名、未识别重命名拆分、复制/重叠路径、冲突和进行中操作只读、分离 HEAD 只读。
- 未跟踪的嵌套 Git 仓库目录按 `Directory` 状态只读展示，阻止勾选并返回受限差异；不能按普通文件读取嵌套仓库内容。
- 按需差异的普通修改、工作区删除、未跟踪新增、首次提交、重命名旧新路径、中文/空格/方括号/以 `-` 开头/长路径、两层变化及工作区改回 HEAD、二进制、大文件截断，并核对索引字节和锁文件未变化。
- 历史分页固定起始提交、新 HEAD 后继续旧分页与从新 HEAD 重启、合并和分叉的真实父子关系、本地分支与轻量/附注标签、无提交仓库空历史、完整提交 ID 校验与任意 revision/非提交对象拒绝、首次提交空目录比较、合并第一父与指定第二父差异、中文路径及重命名/复制状态、历史差异后索引不变和工作树根目录复核。
- 提交预览拒绝空说明、空选择、重复/未知/越界路径、两层变化、暂存删除后同名未跟踪、未跟踪目录、分离 HEAD、冲突，且不修改索引或工作树。
- 仅勾选提交并保留其他已暂存、部分暂存和未暂存内容；两层变化文件分别查看两份差异且只提交其他文件后两个版本均保留（含工作区改回 HEAD）。
- 空仓库首次提交、根目录文件、重命名旧新两端、暂存删除与工作区删除、暂存新增、二进制、中文/空格/方括号/前导 `-` 文件名，以及字面路径选择不会误选同名模式其他文件。
- 换行（CRLF）与自定义 clean/smudge 过滤器按 Git 内容摘要完成预览与提交树核对，提交树和索引内容与预期一致而磁盘保留工作区原始内容。
- 外部改写工作区或暂存区、切换分支、外部新提交、合并冲突后提交旧预览返回 `VersionChanged` 和受影响路径；Git 锁文件阻止提交且不被删除。
- 钩子失败（静默或输出诊断）返回通用 `GitCommandFailed` 并保留脱敏诊断，清理未修改的意向添加登记并保留草稿；钩子改写工作区时保留并列出路径；缺少身份、签名失败时保留配置、索引、工作区和草稿。
- 提交后刷新失败仍保留提交 ID、父提交和核对结果；提交结果未知（包括失败后 HEAD/分支被改写、成功后 post-commit 额外提交或切换分支）不认定为成功并保留原目标、路径、暂存现场和已有历史；pre-commit 改写本次提交内容且归属确定时核对返回差异而不重写历史。
- 同一工作树并发提交（包括两个 `WorkspaceService` 实例）直接返回 `CommitInProgress`；交错操作两个关联工作树时草稿、预览和提交目标互不串用，重新打开设置后仓库列表、置顶和草稿保持正确。

所有测试 Git 操作都通过 `tests/common` 的 `TestSandbox` 在独立临时目录中执行，辅助函数会在每次调用前断言工作目录位于当前沙箱临时根内，并在初始化临时仓库后核对 Git 根目录仍位于沙箱内。测试不访问远程，不对开发仓库执行任何 Git 写入命令。

可运行示例：

```text
cargo run --example commit_flow
```

`commit_flow` 不接收任何外部目标参数，只在系统临时目录下创建带唯一名称的临时仓库，使用隔离配置和空钩子目录，先校验临时路径与 Git 根目录再执行写入；示例覆盖打开、读取概览、首次提交、仅勾选提交保留其他暂存、预览与提交、历史及提交详情复核、过期预览拒绝与重新确认，结束后清理临时目录。原有只读示例仍可运行：

```text
cargo run --example read_overview -- <仓库目录> <设置文件路径>
```

## 当前限制

- 按文件普通提交、追加提交（Amend）、单文件撤销、本地分支写操作、远程同步、提交预览版本校验、意向添加登记安全撤回、提交结果核对和刷新结果分离已实现；提交只支持普通文件（`100644` / `100755`），符号链接、子模块、类型变化、复制、未跟踪目录和无法准确表示的路径仍只读并返回原因。
- 预览和执行前复核不能消除检查与真正写入之间的外部并发修改；若外部工具在此期间改写所选内容，按 `--only` 语义可能创建包含新内容的提交，提交后树核对会报告实际差异，不会自动重写历史或静默重试。
- 提交后核对读取旧、新完整提交树，超大仓库尚未做按路径增量优化；核对要求树中路径可按 UTF-8 解析，否则返回 `Unavailable`。
- 意向添加会真实写入暂存区登记；只有能确认索引条目仍是本次登记且工作区内容未变时才自动撤回，否则保留现场并在错误路径列表中报告，需要用户在外部 Git 工具中整理。
- 结果未知时不会自动撤回意向添加、不会删除锁、不会重试，只报告原目标、路径和诊断；需要调用方重新读取历史、暂存区和工作区状态核对。
- 钩子可以修改工作区、暂存区、分支或创建额外提交；核心库保留这些真实结果：提交成功后当前分支或 HEAD 父提交与预览不符时返回 `CommitResultUnknown`，归属确定但树内容不同时返回 `Mismatched`，均不撤销钩子的修改、不重写历史或静默重试。
- 提交说明交由 Git 标准提交流程处理，签名与钩子严格使用仓库/本机 Git 配置；核心库不提供签名密钥管理或钩子管理。
- 不提供进程超时和取消能力；异步调度由后续桥接层负责。
- 进行中的操作目前识别合并、变基、挑选提交和回退提交。
- 不提供 NSH 桥接、前端契约或桌面打包。
