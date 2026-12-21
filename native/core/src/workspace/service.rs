use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use crate::changes::{self, DiffComparison, DiffContent, FileDiff};
use crate::commit::{self, CommitPreview, CommitRequest, CommitSelection, FileCommitEligibility};
use crate::error::{CoreError, ErrorKind};
use crate::git::worktree;
use crate::git::GitCli;
use crate::history::{
    self, CommitDetail, CommitFileDiff, HistoryCache, HistoryPage, HistoryRequest,
};
use crate::paths::same_path;
use crate::settings::{CommitDraft, RepositoryEntry, RepositoryId, SettingsStore};
use crate::watch::{WatchConfig, WatchEvent, WatchMode, WatchPaths, WorktreeWatcher};

use super::branch;
use super::model::{
    CommitRefresh, CommitResult, DeleteBranchResult, DiscardRefresh, DiscardResult, FetchResult,
    MergeBranchResult, PullResult, PushResult, SwitchBranchResult, WorkspaceOverview, Worktree,
};
use super::overview;
use super::remote;
use super::stash::{
    self as stash_ops, CreateStashRequest, StashActionResult, StashDetail, StashEntry,
    StashFileSource,
};
use super::worktree::{
    self as worktree_ops, CreateWorktreeRequest, LinkedWorktree, RemoveWorktreeRequest,
    RemoveWorktreeResult,
};
use crate::write_state::{common_write_state_for, write_state_for, WorktreeWriteState};

/// 本机 Git 读取操作入口，显式绑定设置文件和 Git 执行器。
#[derive(Debug)]
pub struct WorkspaceService {
    git: GitCli,
    settings: Mutex<SettingsStore>,
    history_cache: HistoryCache,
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
            history_cache: HistoryCache::default(),
        })
    }

    fn lock_settings(&self) -> MutexGuard<'_, SettingsStore> {
        self.settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn git_version(&self) -> Result<String, CoreError> {
        self.git.version()
    }

    /// 打开仓库目录或其任意子目录；按工作树根目录去重并更新最近打开顺序。
    pub fn open_folder(&self, folder: &Path) -> Result<Worktree, CoreError> {
        let root = worktree::discover_worktree(&self.git, folder)?;
        let (id, root) = self.lock_settings().register_opened(root)?;
        Ok(Worktree::new(id, root))
    }

    /// 切换到仓库列表中的工作树，确认目录仍指向原工作树根目录后更新最近打开顺序。
    pub fn activate_repository(&self, id: &RepositoryId) -> Result<Worktree, CoreError> {
        loop {
            let stored = self
                .lock_settings()
                .stored_repository_path(id, "切换仓库")?;
            worktree::validate_worktree_root(&self.git, &stored, "切换仓库")?;
            let mut settings = self.lock_settings();
            let current = settings.stored_repository_path(id, "切换仓库")?;
            if same_path(&current, &stored) {
                let path = settings.touch_opened(id)?;
                return Ok(Worktree::new(id.clone(), path));
            }
        }
    }

    pub fn repositories(&self) -> Vec<RepositoryEntry> {
        self.lock_settings().repositories()
    }

    pub fn set_pinned(&self, id: &RepositoryId, pinned: bool) -> Result<(), CoreError> {
        self.lock_settings().set_pinned(id, pinned)
    }

    /// 从仓库列表移除并清理该工作树草稿，不删除磁盘上的任何文件。
    pub fn remove_repository(&self, id: &RepositoryId) -> Result<(), CoreError> {
        self.lock_settings().remove_repository(id)
    }

    /// 将失效条目重新绑定到新的仓库目录，保留标识、置顶偏好和草稿。
    pub fn relocate_repository(
        &self,
        id: &RepositoryId,
        new_folder: &Path,
    ) -> Result<Worktree, CoreError> {
        self.lock_settings()
            .stored_repository_path(id, "重新定位仓库")?;
        let root = worktree::discover_worktree(&self.git, new_folder)?;
        self.lock_settings().relocate_repository(id, root.clone())?;
        Ok(Worktree::new(id.clone(), root))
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

    /// 重新核对当前状态并返回指定文件的提交资格与阻止原因。
    pub fn file_eligibility(
        &self,
        worktree: &Worktree,
        path: &str,
    ) -> Result<FileCommitEligibility, CoreError> {
        const OPERATION: &str = "读取文件提交资格";
        if path.is_empty() {
            return Err(invalid_path(path, OPERATION, "未指定文件路径"));
        }
        let overview = self.overview(worktree)?;
        overview
            .files
            .iter()
            .find(|file| file.path == path)
            .map(|file| file.eligibility)
            .ok_or_else(|| invalid_path(path, OPERATION, "当前工作树状态中没有该文件"))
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
            worktree.root(),
            commit_id,
            parent_id,
            path,
            full_context,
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
        let _guard = self.acquire_write(worktree.root(), "提交所选文件")?;
        let (committed, ctx) = commit::execute_commit_with_context(
            &self.git,
            worktree.id(),
            worktree.root(),
            request,
        )?;
        self.history_cache.invalidate_refs();
        let refresh = match overview::read_overview_with_context(&self.git, &ctx) {
            Ok(overview) => CommitRefresh::Refreshed(overview),
            Err(error) => CommitRefresh::Failed(error),
        };
        Ok(CommitResult { committed, refresh })
    }

    /// 撤销单个文件在暂存区和工作区的全部未提交改动；同一工作树与提交共用写锁。
    pub fn discard_file(
        &self,
        worktree: &Worktree,
        path: &str,
    ) -> Result<DiscardResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "撤销文件改动")?;
        let discarded_path = changes::discard_file(&self.git, worktree.root(), path)?;
        let refresh = match overview::read_overview(&self.git, worktree.root()) {
            Ok(overview) => DiscardRefresh::Refreshed(overview),
            Err(error) => DiscardRefresh::Failed(error),
        };
        Ok(DiscardResult {
            path: discarded_path,
            refresh,
        })
    }

    /// 仅快进拉取当前分支上游更新；与提交、撤销共用单工作树写锁。
    pub fn pull(&self, worktree: &Worktree) -> Result<PullResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "拉取更新")?;
        let result = remote::pull(&self.git, worktree.root());
        self.history_cache.invalidate_refs();
        result
    }

    /// 推送当前分支；无上游时按约定远端自动发布并建立上游跟踪。
    pub fn push(&self, worktree: &Worktree) -> Result<PushResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "推送提交")?;
        let result = remote::push(&self.git, worktree.root());
        self.history_cache.invalidate_refs();
        result
    }

    /// 获取远端最新引用并重新读取工作树概览。
    pub fn fetch(&self, worktree: &Worktree) -> Result<FetchResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "获取远端状态")?;
        let result = remote::fetch(&self.git, worktree.root());
        self.history_cache.invalidate_refs();
        result
    }

    /// 切换到指定本地分支；与提交、撤销及远程同步共用单工作树写锁。
    pub fn switch_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
    ) -> Result<SwitchBranchResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "切换分支")?;
        let result = branch::switch_branch(&self.git, worktree.root(), branch);
        self.history_cache.invalidate_refs();
        result
    }

    /// 基于当前提交新建并切换到指定本地分支。
    pub fn create_branch(
        &self,
        worktree: &Worktree,
        name: &str,
    ) -> Result<SwitchBranchResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "新建分支")?;
        let result = branch::create_branch(&self.git, worktree.root(), name);
        self.history_cache.invalidate_refs();
        result
    }

    /// 将指定本地分支合入当前分支；产生冲突时返回冲突文件清单与最新概览。
    pub fn merge_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
    ) -> Result<MergeBranchResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "合并分支")?;
        let result = branch::merge_branch(&self.git, worktree.root(), branch);
        self.history_cache.invalidate_refs();
        result
    }

    /// 不切换当前工作树分支，仅快进更新目标本地分支引用后再合入当前分支。
    pub fn update_and_merge_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
    ) -> Result<MergeBranchResult, CoreError> {
        let _guard = self.acquire_write(worktree.root(), "更新并合入分支")?;
        let result = branch::update_and_merge_branch(&self.git, worktree.root(), branch);
        self.history_cache.invalidate_refs();
        result
    }

    /// 删除指定非当前本地分支；`force = false` 时拒绝删除包含未合并提交的分支。
    pub fn delete_branch(
        &self,
        worktree: &Worktree,
        branch: &str,
        force: bool,
    ) -> Result<DeleteBranchResult, CoreError> {
        const OPERATION: &str = "删除分支";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let result = branch::delete_branch_with_context(&self.git, &ctx, branch, force);
        self.history_cache.invalidate_refs();
        result
    }

    /// 列出同一仓库的全部关联工作树及其状态。
    pub fn list_worktrees(&self, worktree: &Worktree) -> Result<Vec<LinkedWorktree>, CoreError> {
        let ctx =
            worktree::validate_and_resolve_paths(&self.git, worktree.root(), "读取工作树列表")?;
        worktree_ops::list_worktrees(&self.git, &ctx)
    }

    /// 基于指定引用在目标路径新建关联工作树与新分支。
    pub fn create_worktree(
        &self,
        worktree: &Worktree,
        request: CreateWorktreeRequest,
    ) -> Result<LinkedWorktree, CoreError> {
        const OPERATION: &str = "新建工作树";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let result = worktree_ops::create_worktree(&self.git, &ctx, request);
        self.history_cache.invalidate_refs();
        result
    }

    /// 移除或清理指定关联工作树，并同步清理本地仓库设置中的关联条目。
    pub fn remove_worktree(
        &self,
        worktree: &Worktree,
        request: RemoveWorktreeRequest,
    ) -> Result<RemoveWorktreeResult, CoreError> {
        const OPERATION: &str = "移除工作树";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let mut settings = self.lock_settings();
        let result = worktree_ops::remove_worktree(&self.git, &ctx, &mut settings, request);
        drop(settings);
        self.history_cache.invalidate_refs();
        result
    }

    /// 列出仓库当前的全部 Stash 记录。
    pub fn list_stashes(&self, worktree: &Worktree) -> Result<Vec<StashEntry>, CoreError> {
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), "读取暂存列表")?;
        stash_ops::list_stashes(&self.git, &ctx)
    }

    /// 读取指定 Stash 记录的元信息与改动文件清单（拆分跟踪与未跟踪来源）。
    pub fn stash_detail(
        &self,
        worktree: &Worktree,
        commit_id: &str,
    ) -> Result<StashDetail, CoreError> {
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), "读取暂存详情")?;
        stash_ops::stash_detail(&self.git, &ctx, commit_id)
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
        let ctx =
            worktree::validate_and_resolve_paths(&self.git, worktree.root(), "读取暂存文件差异")?;
        stash_ops::stash_file_diff(
            &self.git,
            &ctx,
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
        const OPERATION: &str = "创建暂存";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let result = stash_ops::create_stash(&self.git, &ctx, request);
        self.history_cache.invalidate_refs();
        result
    }

    /// 应用指定 Stash 记录（执行前核对 `commit_id` 防漂移）。
    pub fn apply_stash(
        &self,
        worktree: &Worktree,
        reference: &str,
        commit_id: &str,
    ) -> Result<StashActionResult, CoreError> {
        const OPERATION: &str = "应用暂存";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let result = stash_ops::apply_stash(&self.git, &ctx, reference, commit_id);
        self.history_cache.invalidate_refs();
        result
    }

    /// 弹出指定 Stash 记录（执行前核对 `commit_id` 防漂移）。
    pub fn pop_stash(
        &self,
        worktree: &Worktree,
        reference: &str,
        commit_id: &str,
    ) -> Result<StashActionResult, CoreError> {
        const OPERATION: &str = "弹出暂存";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let result = stash_ops::pop_stash(&self.git, &ctx, reference, commit_id);
        self.history_cache.invalidate_refs();
        result
    }

    /// 删除指定 Stash 记录（执行前核对 `commit_id` 防漂移）。
    pub fn drop_stash(
        &self,
        worktree: &Worktree,
        reference: &str,
        commit_id: &str,
    ) -> Result<StashActionResult, CoreError> {
        const OPERATION: &str = "删除暂存";
        let ctx = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let _guard =
            self.acquire_common_and_worktree_write(&ctx.git_common_dir, &ctx.root, OPERATION)?;
        let result = stash_ops::drop_stash(&self.git, &ctx, reference, commit_id);
        self.history_cache.invalidate_refs();
        result
    }

    pub fn save_draft(&self, worktree: &Worktree, draft: CommitDraft) -> Result<(), CoreError> {
        self.lock_settings().save_draft(worktree.id(), draft)
    }

    pub fn load_draft(&self, worktree: &Worktree) -> Option<CommitDraft> {
        self.lock_settings().load_draft(worktree.id())
    }

    pub fn clear_draft(&self, worktree: &Worktree) -> Result<(), CoreError> {
        self.lock_settings().clear_draft(worktree.id())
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
        const OPERATION: &str = "启动文件系统监听";
        let resolved = worktree::validate_and_resolve_paths(&self.git, worktree.root(), OPERATION)?;
        let write_state = write_state_for(&resolved.root);
        let paths = WatchPaths {
            root: resolved.root,
            git_dir: resolved.git_dir,
            git_common_dir: resolved.git_common_dir,
        };
        WorktreeWatcher::start(
            self.git.clone(),
            worktree.id().clone(),
            paths,
            mode,
            config,
            write_state,
            on_event,
        )
    }

    fn acquire_write(
        &self,
        root: &Path,
        operation: &'static str,
    ) -> Result<ActiveWriteGuard, CoreError> {
        let state = write_state_for(root);
        if !state.begin_write() {
            return Err(CoreError::new(
                ErrorKind::CommitInProgress,
                operation,
                root.display().to_string(),
                "该工作树已有另一个写入操作正在执行",
                "等待当前写入操作完成并刷新状态后再重试；不会并发执行",
            ));
        }
        Ok(ActiveWriteGuard { state })
    }
    fn acquire_common_and_worktree_write(
        &self,
        git_common_dir: &Path,
        root: &Path,
        operation: &'static str,
    ) -> Result<DualWriteGuard, CoreError> {
        let common_state = common_write_state_for(git_common_dir);
        if !common_state.begin_write() {
            return Err(CoreError::new(
                ErrorKind::CommitInProgress,
                operation,
                root.display().to_string(),
                "同一仓库已有另一个共享元数据写入操作正在执行",
                "等待当前写入操作完成并刷新状态后再重试；不会并发执行",
            ));
        }
        let common_guard = ActiveWriteGuard {
            state: common_state,
        };
        let worktree_guard = self.acquire_write(root, operation)?;
        Ok(DualWriteGuard {
            _worktree: worktree_guard,
            _common: common_guard,
        })
    }
}

struct DualWriteGuard {
    _worktree: ActiveWriteGuard,
    _common: ActiveWriteGuard,
}

struct ActiveWriteGuard {
    state: Arc<WorktreeWriteState>,
}

impl Drop for ActiveWriteGuard {
    fn drop(&mut self) {
        self.state.finish_write();
    }
}

fn invalid_path(path: &str, operation: &'static str, reason: &str) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        path,
        reason,
        "刷新文件列表后重新选择文件",
    )
}
