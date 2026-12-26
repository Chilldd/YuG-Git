use std::sync::{Arc, Mutex, MutexGuard};

use crate::changes::{self, DiffComparison, DiffContent, FileDiff};
use crate::commit::{self, CommitPreview, CommitRequest, CommitSelection, FileCommitEligibility};
use crate::error::CoreError;
use crate::git::GitCli;
use crate::history::{
    self, CommitDetail, CommitFileDiff, HistoryCache, HistoryPage, HistoryRequest,
};
use crate::settings::SettingsStore;
use crate::watch::{WatchConfig, WatchEvent, WatchMode, WorktreeWatcher};

use super::branch;
use super::model::{
    AbortMergeResult, CommitRefresh, CommitResult, DeleteBranchResult, DiscardRefresh,
    DiscardResult, FetchResult, MergeBranchResult, PullResult, PushResult, SwitchBranchResult,
    WorkspaceOverview, Worktree,
};
use super::overview;
use super::remote;
use super::stash::{
    self as stash_ops, CreateStashRequest, StashActionResult, StashDetail, StashEntry,
    StashFileSource,
};
use super::watch_api;
use super::worktree::{
    self as worktree_ops, CreateWorktreeRequest, LinkedWorktree, RemoveWorktreeRequest,
    RemoveWorktreeResult,
};
use super::write_ops::{run_repository_write, run_worktree_write};

/// 本机 Git 读取操作入口，显式绑定设置文件和 Git 执行器。
#[derive(Debug)]
pub struct WorkspaceService {
    pub(super) git: GitCli,
    pub(super) settings: Mutex<SettingsStore>,
    pub(super) history_cache: Arc<HistoryCache>,
}

impl WorkspaceService {
    /// 使用默认的本机 `git` 可执行文件与指定设置文件。
    pub fn open(settings_path: impl Into<std::path::PathBuf>) -> Result<Self, CoreError> {
        Self::with_git(settings_path, GitCli::new())
    }

    /// 注入 Git 执行器，便于应用入口定位 Git 或隔离测试环境。
    pub fn with_git(
        settings_path: impl Into<std::path::PathBuf>,
        git: GitCli,
    ) -> Result<Self, CoreError> {
        let settings = SettingsStore::load(settings_path)?;
        Ok(Self {
            git,
            settings: Mutex::new(settings),
            history_cache: Arc::new(HistoryCache::default()),
        })
    }

    pub(super) fn lock_settings(&self) -> MutexGuard<'_, SettingsStore> {
        self.settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 按工作树重新读取状态；每次调用都会执行只读 Git 读取，不缓存结果。
    pub fn overview(&self, worktree: &Worktree) -> Result<WorkspaceOverview, CoreError> {
        overview::read_overview(&self.git, worktree.root())
    }

    /// 按需读取单个状态项的差异；路径必须来自最近一次概览的文件清单。
    pub fn file_diff(
        &self,
        worktree: &Worktree,
        path: &str,
        comparison: DiffComparison,
        full_context: bool,
    ) -> Result<FileDiff, CoreError> {
        changes::read_file_diff(&self.git, worktree.root(), path, comparison, full_context)
    }

    /// 重新读取而不复用缓存；显式扩大预览仍受 1 MiB 硬上限保护。
    pub fn file_diff_for_preview(
        &self, worktree: &Worktree, path: &str, comparison: DiffComparison,
        full_context: bool, large: bool,
    ) -> Result<FileDiff, CoreError> {
        changes::read_file_diff_uncached(&self.git, worktree.root(), path, comparison, full_context, large)
    }

    /// 重新核对当前状态并返回指定文件的提交资格与阻止原因。
    pub fn file_eligibility(
        &self,
        worktree: &Worktree,
        path: &str,
    ) -> Result<FileCommitEligibility, CoreError> {
        overview::read_file_eligibility(&self.git, worktree.root(), path)
    }

    /// 按固定起始提交分页读取本地历史；不修改仓库。
    pub fn history(
        &self,
        worktree: &Worktree,
        request: HistoryRequest,
    ) -> Result<HistoryPage, CoreError> {
        history::read_history(&self.git, &self.history_cache, worktree.root(), request)
    }

    /// 读取单个提交的元数据、比较基准和改动文件列表；`parent_id` 为 `None` 时使用第一父提交。
    pub fn commit_detail(
        &self,
        worktree: &Worktree,
        commit_id: &str,
        parent_id: Option<&str>,
    ) -> Result<CommitDetail, CoreError> {
        history::read_commit_detail(
            &self.git,
            &self.history_cache,
            worktree.root(),
            commit_id,
            parent_id,
        )
    }

    /// 按提交、可选比较父提交和路径读取历史文件差异。
    ///
    /// `parent_id` 为 `None` 时，合并提交使用第一父提交、首次提交使用空目录。
    pub fn commit_file_diff(
        &self,
        worktree: &Worktree,
        commit_id: &str,
        parent_id: Option<&str>,
        path: &str,
        full_context: bool,
    ) -> Result<CommitFileDiff, CoreError> {
        history::read_commit_file_diff(
            &self.git,
            &self.history_cache,
            worktree.root(),
            commit_id,
            parent_id,
            path,
            full_context,
        )
    }

    /// 显式扩大历史差异预览，不把大补丁写入历史缓存。
    pub fn commit_file_diff_large(
        &self, worktree: &Worktree, commit_id: &str, parent_id: Option<&str>,
        path: &str, full_context: bool,
    ) -> Result<CommitFileDiff, CoreError> {
        history::read_commit_file_diff_with_limit(
            &self.git, &self.history_cache, worktree.root(), commit_id, parent_id, path, full_context, true,
        )
    }

    /// 根据选择生成提交预览，记录分支、HEAD、暂存条目和工作区内容摘要，不修改仓库。
    pub fn preview_commit(
        &self,
        worktree: &Worktree,
        selection: CommitSelection,
    ) -> Result<CommitPreview, CoreError> {
        commit::build_preview(&self.git, worktree.id(), worktree.root(), selection)
    }

    /// 执行提交请求；同一工作树同一时间只接受一个写入操作。
    pub fn commit(
        &self,
        worktree: &Worktree,
        request: CommitRequest,
    ) -> Result<CommitResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "提交所选文件",
            |ctx, write_guard| {
                let (committed, ctx) =
                    commit::execute_commit_in_context(&self.git, worktree.id(), ctx, request)?;
                let refresh = CommitRefresh::from_result(overview::read_overview_after_write(
                    &self.git,
                    &ctx,
                    write_guard,
                ));
                Ok(CommitResult { committed, refresh })
            },
        )
    }

    /// 撤销单个文件在暂存区和工作区的全部未提交改动；同一工作树与提交共用写锁。
    pub fn discard_file(
        &self,
        worktree: &Worktree,
        path: &str,
    ) -> Result<DiscardResult, CoreError> {
        run_worktree_write(worktree, "撤销文件改动", |write_guard| {
            let (discarded_path, ctx) = changes::discard_file(&self.git, worktree.root(), path)?;
            let refresh = DiscardRefresh::from_result(overview::read_overview_after_write(
                &self.git,
                &ctx,
                write_guard,
            ));
            Ok(DiscardResult {
                path: discarded_path,
                refresh,
            })
        })
    }

    /// 仅撤销当前未暂存文本文件的一个代码块，不修改索引。
    #[allow(clippy::too_many_arguments)]
    pub fn discard_hunk(
        &self, worktree: &Worktree, path: &str, branch: &str, head: &str,
        expected: &str, index: usize, large: bool,
    ) -> Result<DiscardResult, CoreError> {
        run_worktree_write(worktree, "撤销代码块", |write_guard| {
            let (path, ctx) = changes::discard_hunk(&self.git, worktree.root(), path, branch, head, expected, index, large)?;
            let refresh = DiscardRefresh::from_result(overview::read_overview_after_write(&self.git, &ctx, write_guard));
            Ok(DiscardResult { path, refresh })
        })
    }

    /// 仅快进拉取当前分支上游更新；与提交、撤销共用单工作树写锁。
    pub fn pull(&self, worktree: &Worktree) -> Result<PullResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "拉取更新",
            |ctx, write_guard| remote::pull(&self.git, ctx, write_guard),
        )
    }

    /// 推送当前分支；无上游时按约定远端自动发布并建立上游跟踪。
    pub fn push(&self, worktree: &Worktree) -> Result<PushResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "推送提交",
            |ctx, write_guard| remote::push(&self.git, ctx, write_guard),
        )
    }

    /// 获取远端最新引用并重新读取工作树概览。
    pub fn fetch(&self, worktree: &Worktree) -> Result<FetchResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "获取远端状态",
            |ctx, write_guard| remote::fetch(&self.git, ctx, write_guard),
        )
    }

    /// 切换到指定本地分支；与提交、撤销及远程同步共用单工作树写锁。
    pub fn switch_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
    ) -> Result<SwitchBranchResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "切换分支",
            |ctx, write_guard| branch::switch_branch(&self.git, ctx, branch, write_guard),
        )
    }

    /// 基于当前提交新建并切换到指定本地分支。
    pub fn create_branch(
        &self,
        worktree: &Worktree,
        name: &str,
    ) -> Result<SwitchBranchResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "新建分支",
            |ctx, write_guard| branch::create_branch(&self.git, ctx, name, write_guard),
        )
    }

    /// 将指定本地分支合入当前分支；产生冲突时返回冲突文件清单与最新概览。
    pub fn merge_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
    ) -> Result<MergeBranchResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "合并分支",
            |ctx, write_guard| branch::merge_branch(&self.git, ctx, branch, write_guard),
        )
    }

    /// 不切换当前工作树分支，仅快进更新目标本地分支引用后再合入当前分支。
    pub fn update_and_merge_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
    ) -> Result<MergeBranchResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "更新并合入分支",
            |ctx, write_guard| branch::update_and_merge_branch(&self.git, ctx, branch, write_guard),
        )
    }

    /// 中止当前工作树正在进行的合并操作并恢复合并前状态。
    pub fn abort_merge(&self, worktree: &Worktree) -> Result<AbortMergeResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "中止合并",
            |ctx, write_guard| branch::abort_merge(&self.git, ctx, write_guard),
        )
    }

    /// 删除指定非当前本地分支；`force = false` 时拒绝删除包含未合并提交的分支。
    pub fn delete_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
        force: bool,
    ) -> Result<DeleteBranchResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "删除分支",
            |ctx, write_guard| {
                branch::delete_branch_with_context(&self.git, ctx, branch, force, write_guard)
            },
        )
    }

    /// 克隆至尚不存在的目录，不自动覆盖文件或递归下载子模块。
    pub fn clone_repository(&self, remote: &str, destination: &str) -> Result<(), CoreError> {
        crate::git::clone::clone_repository(&self.git, remote, destination)
    }

    /// 在干净工作树上回退普通历史提交，保留 Git 自己管理的冲突现场。
    pub fn revert_commit(&self, worktree: &Worktree, branch: &str, head: &str, commit: &str) -> Result<(), CoreError> {
        use crate::{error::ErrorKind, git::{run_in_worktree, status, worktree as git_worktree}};
        const OP: &str = "回退提交";
        let invalid = |reason: &str| CoreError::new(ErrorKind::InvalidRequest, OP, commit, reason, "刷新状态，确认目标提交与工作树后重试");
        if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(invalid("必须指定完整提交 SHA")); }
        run_repository_write(&self.git, &self.history_cache, worktree, OP, |ctx, _| {
            let verify = || {
                git_worktree::validate_write_preflight_with_context(&self.git, ctx, OP, commit, "先完成或中止当前 Git 操作", |_| Ok(()))?;
                let current = status::read_status_with_operation(&self.git, &ctx.root, OP)?;
                if !matches!(&current.head, status::ParsedHead::Branch { name, commit, .. } if name == branch && commit == head) || !current.files.is_empty() {
                    return Err(invalid("分支或 HEAD 已变化，或工作树不干净"));
                }
                Ok(())
            };
            verify()?;
            let detail = run_in_worktree(&self.git, &ctx.root, &["show", "-s", "--format=%H %P", commit], OP)?;
            let line = String::from_utf8_lossy(&detail.stdout);
            let ids: Vec<&str> = line.split_whitespace().collect();
            if ids.first().copied() != Some(commit) || ids.len() != 2 { return Err(invalid("仅支持具有一个父提交的普通提交")); }
            // 不允许在当前分支上意外反转另一个无关分支的提交。
            run_in_worktree(&self.git, &ctx.root, &["merge-base", "--is-ancestor", commit, head], OP)
                .map_err(|_| invalid("目标提交不在当前分支的历史中"))?;
            verify()?;
            run_in_worktree(&self.git, &ctx.root, &["revert", "--no-edit", commit], OP)?;
            Ok(())
        })
    }

    /// 使用明确配置的可执行文件打开当前或关联工作树。
    #[allow(clippy::too_many_arguments)]
    pub fn launch_external_tool(&self, worktree: &Worktree, target_root: Option<&str>, relative: Option<&str>, program: &str, kind: &str, line: Option<u32>) -> Result<(), CoreError> {
        super::external_tools::launch(&self.git, worktree.root(), target_root, relative, program, kind, line)
    }

    /// 列出同一仓库的全部关联工作树及其状态。
    pub fn list_worktrees(&self, worktree: &Worktree) -> Result<Vec<LinkedWorktree>, CoreError> {
        worktree_ops::list_worktrees_for_root(&self.git, worktree.root())
    }

    /// 基于指定引用在目标路径新建关联工作树与新分支。
    pub fn create_worktree(
        &self,
        worktree: &Worktree,
        request: CreateWorktreeRequest,
    ) -> Result<LinkedWorktree, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "新建工作树",
            |ctx, _| worktree_ops::create_worktree(&self.git, ctx, request),
        )
    }

    /// 移除或清理指定关联工作树，并同步清理本地仓库设置中的关联条目。
    pub fn remove_worktree(
        &self,
        worktree: &Worktree,
        request: RemoveWorktreeRequest,
    ) -> Result<RemoveWorktreeResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "移除工作树",
            |ctx, _| {
                let removal = worktree_ops::remove_worktree(&self.git, ctx, request)?;
                let removed_repository_ids = self
                    .lock_settings()
                    .remove_repositories_by_paths(&removal.cleanup_paths)?;
                Ok(RemoveWorktreeResult {
                    path: removal.path,
                    removed_branch: removal.removed_branch,
                    branch_delete_skipped_reason: removal.branch_delete_skipped_reason,
                    pruned: removal.pruned,
                    removed_repository_ids,
                })
            },
        )
    }

    /// 列出仓库当前的全部 Stash 记录。
    pub fn list_stashes(&self, worktree: &Worktree) -> Result<Vec<StashEntry>, CoreError> {
        stash_ops::list_stashes_for_root(&self.git, worktree.root())
    }

    /// 读取指定 Stash 记录的元信息与改动文件清单（拆分跟踪与未跟踪来源）。
    pub fn stash_detail(
        &self,
        worktree: &Worktree,
        commit_id: &str,
    ) -> Result<StashDetail, CoreError> {
        stash_ops::stash_detail_for_root(&self.git, worktree.root(), commit_id)
    }

    /// 读取指定 Stash 中单个文件的统一差异（支持完整上下文展开与 128 KiB 截断保护）。
    pub fn stash_file_diff(
        &self,
        worktree: &Worktree,
        commit_id: &str,
        path: &str,
        original_path: Option<&str>,
        source: StashFileSource,
        full_context: bool,
    ) -> Result<DiffContent, CoreError> {
        stash_ops::stash_file_diff_for_root(
            &self.git,
            worktree.root(),
            commit_id,
            path,
            original_path,
            source,
            full_context,
        )
    }

    /// 创建新的 Stash 记录（获取仓库级与工作树写锁）。
    pub fn create_stash(
        &self,
        worktree: &Worktree,
        request: CreateStashRequest,
    ) -> Result<StashActionResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "创建暂存",
            |ctx, write_guard| stash_ops::create_stash(&self.git, ctx, request, write_guard),
        )
    }

    /// 应用指定 Stash 记录（执行前核对 `commit_id` 防漂移）。
    pub fn apply_stash(
        &self,
        worktree: &Worktree,
        reference: &str,
        commit_id: &str,
    ) -> Result<StashActionResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "应用暂存",
            |ctx, write_guard| {
                stash_ops::apply_stash(&self.git, ctx, reference, commit_id, write_guard)
            },
        )
    }

    /// 弹出指定 Stash 记录（执行前核对 `commit_id` 防漂移）。
    pub fn pop_stash(
        &self,
        worktree: &Worktree,
        reference: &str,
        commit_id: &str,
    ) -> Result<StashActionResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "弹出暂存",
            |ctx, write_guard| {
                stash_ops::pop_stash(&self.git, ctx, reference, commit_id, write_guard)
            },
        )
    }

    /// 删除指定 Stash 记录（执行前核对 `commit_id` 防漂移）。
    pub fn drop_stash(
        &self,
        worktree: &Worktree,
        reference: &str,
        commit_id: &str,
    ) -> Result<StashActionResult, CoreError> {
        run_repository_write(
            &self.git,
            &self.history_cache,
            worktree,
            "删除暂存",
            |ctx, write_guard| {
                stash_ops::drop_stash(&self.git, ctx, reference, commit_id, write_guard)
            },
        )
    }

    /// 为指定工作树启动文件系统实时监听，使用默认防抖与冷却参数。
    pub fn watch_worktree(
        &self,
        worktree: &Worktree,
        mode: WatchMode,
        on_event: impl Fn(WatchEvent) + Send + 'static,
    ) -> Result<WorktreeWatcher, CoreError> {
        self.watch_worktree_with_config(worktree, mode, WatchConfig::default(), on_event)
    }

    /// 为指定工作树启动文件系统实时监听，允许调用方或测试自定义监听参数。
    pub fn watch_worktree_with_config(
        &self,
        worktree: &Worktree,
        mode: WatchMode,
        config: WatchConfig,
        on_event: impl Fn(WatchEvent) + Send + 'static,
    ) -> Result<WorktreeWatcher, CoreError> {
        watch_api::watch_worktree_with_config(
            &self.git,
            Arc::clone(&self.history_cache),
            worktree,
            mode,
            config,
            on_event,
        )
    }
}
