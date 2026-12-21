//! 同步业务实现：持有共享服务实例、已打开工作树和仓库标识映射。
//!
//! 所有操作都显式绑定工作树；`BridgeState` 仅在初始化与克隆 `Arc<WorkspaceService>` 时
//! 短暂持有外层锁，设置持久化由核心服务内部的窄锁串行化，Git 子进程与网络操作无锁并发，
//! 同一工作树的写入由核心库的并发保护直接拒绝。

use crate::model::BridgeResult;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard};

use yug_git_core::{
    DeleteBranchResult, DiscardResult, FetchResult, GitCli, MergeBranchResult, PullResult,
    PushResult, RepositoryId, SwitchBranchResult, WatchEvent, WatchMode, WorkspaceService,
    Worktree, WorktreeWatcher,
};

use crate::model::{GitError, GitErrorKind, RepositoryDto, WorkspaceOverviewDto, WorktreeDto};

pub(crate) const SETTINGS_FILE_NAME: &str = "local-git.json";

#[derive(Default)]
struct Catalog {
    ids: HashMap<String, RepositoryId>,
    opened: HashMap<String, Worktree>,
    generations: HashMap<String, u64>,
}

pub(crate) struct BridgeState {
    version_git: GitCli,
    core: RwLock<Option<Arc<WorkspaceService>>>,
    catalog: Mutex<Catalog>,
}

impl BridgeState {
    pub(crate) fn new(version_git: GitCli) -> Self {
        Self {
            version_git,
            core: RwLock::new(None),
            catalog: Mutex::new(Catalog::default()),
        }
    }

    fn read_core(&self) -> RwLockReadGuard<'_, Option<Arc<WorkspaceService>>> {
        self.core
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn write_core(&self) -> RwLockWriteGuard<'_, Option<Arc<WorkspaceService>>> {
        self.core
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn service(&self, operation: &str, target: &str) -> BridgeResult<Arc<WorkspaceService>> {
        self.read_core()
            .as_ref()
            .cloned()
            .ok_or_else(|| GitError::not_initialized(operation, target))
    }

    fn catalog(&self) -> std::sync::MutexGuard<'_, Catalog> {
        self.catalog
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn repository_id(&self, operation: &str, id: &str) -> BridgeResult<RepositoryId> {
        self.catalog()
            .ids
            .get(id)
            .cloned()
            .ok_or_else(|| GitError::repository_not_registered(operation, id))
    }

    fn repository_entry(&self, operation: &str, id: &str) -> BridgeResult<(RepositoryId, u64)> {
        let catalog = self.catalog();
        let repository_id = catalog
            .ids
            .get(id)
            .cloned()
            .ok_or_else(|| GitError::repository_not_registered(operation, id))?;
        let generation = catalog.generations.get(id).copied().unwrap_or(0);
        Ok((repository_id, generation))
    }

    fn store_worktree(&self, worktree: Worktree) {
        let id = worktree.id().as_str().to_owned();
        let repository_id = worktree.id().clone();
        let mut catalog = self.catalog();
        let next_generation = catalog.generations.get(&id).copied().unwrap_or(0) + 1;
        catalog.ids.insert(id.clone(), repository_id);
        catalog.generations.insert(id.clone(), next_generation);
        catalog.opened.insert(id, worktree);
    }

    fn store_worktree_checked(
        &self,
        worktree: Worktree,
        expected_generation: u64,
        bump_generation: bool,
        operation: &str,
    ) -> BridgeResult<()> {
        let id = worktree.id().as_str().to_owned();
        let mut catalog = self.catalog();
        let Some(repository_id) = catalog.ids.get(&id) else {
            return Err(GitError::repository_not_registered(operation, &id));
        };
        if repository_id != worktree.id()
            || catalog.generations.get(&id).copied() != Some(expected_generation)
        {
            return Err(GitError::new(
                GitErrorKind::RepositoryUnavailable,
                operation,
                &id,
                "仓库绑定已变更，当前结果已过期",
                "重新选择该仓库后再试",
            ));
        }
        if bump_generation {
            catalog
                .generations
                .insert(id.clone(), expected_generation + 1);
        }
        catalog.opened.insert(id, worktree);
        Ok(())
    }

    pub(crate) fn initialize(
        &self,
        data_dir: Option<PathBuf>,
        service_git: GitCli,
    ) -> BridgeResult<()> {
        if self.read_core().is_some() {
            return Ok(());
        }
        let Some(data_dir) = data_dir else {
            return Err(GitError::settings_directory_unavailable());
        };
        if let Err(error) = std::fs::create_dir_all(&data_dir) {
            return Err(GitError::new(
                GitErrorKind::SettingsReadFailed,
                "初始化本机设置",
                data_dir.display().to_string(),
                format!("无法创建应用数据目录：{error}"),
                "确认应用数据目录可写后重试",
            ));
        }
        let settings_path = data_dir.join(SETTINGS_FILE_NAME);
        let service = Arc::new(WorkspaceService::with_git(settings_path, service_git)?);
        let entries = service.repositories();
        let mut guard = self.write_core();
        if guard.is_some() {
            return Ok(());
        }
        *guard = Some(service);
        let mut catalog = self.catalog();
        catalog.ids.clear();
        catalog.opened.clear();
        catalog.generations.clear();
        for entry in entries {
            let id = entry.id.as_str().to_owned();
            catalog.ids.insert(id.clone(), entry.id);
            catalog.generations.insert(id, 1);
        }
        Ok(())
    }

    pub(crate) fn git_version(&self) -> BridgeResult<String> {
        self.version_git.version().map_err(Into::into)
    }

    pub(crate) fn repositories(&self) -> BridgeResult<Vec<RepositoryDto>> {
        let service = self.service("读取仓库列表", "Git 服务")?;
        let entries = service.repositories();
        entries.iter().map(RepositoryDto::from_entry).collect()
    }

    pub(crate) fn open_folder(&self, folder: &str) -> BridgeResult<WorktreeDto> {
        let service = self.service("打开工作树", folder)?;
        let worktree = service.open_folder(Path::new(folder))?;
        let worktree_dto = WorktreeDto::from_worktree(&worktree, "打开工作树")?;
        self.store_worktree(worktree);
        Ok(worktree_dto)
    }

    pub(crate) fn activate_repository(&self, id: &str) -> BridgeResult<WorktreeDto> {
        self.activate_repository_inner(id, || {})
    }

    #[cfg(test)]
    pub(crate) fn activate_repository_with_hook(
        &self,
        id: &str,
        before_store: impl FnOnce(),
    ) -> BridgeResult<WorktreeDto> {
        self.activate_repository_inner(id, before_store)
    }

    fn activate_repository_inner(
        &self,
        id: &str,
        before_store: impl FnOnce(),
    ) -> BridgeResult<WorktreeDto> {
        let service = self.service("切换仓库", id)?;
        let (repository_id, generation) = self.repository_entry("切换仓库", id)?;
        let worktree = service.activate_repository(&repository_id)?;
        let worktree_dto = WorktreeDto::from_worktree(&worktree, "切换仓库")?;
        before_store();
        self.store_worktree_checked(worktree, generation, false, "切换仓库")?;
        Ok(worktree_dto)
    }

    pub(crate) fn set_pinned(&self, id: &str, pinned: bool) -> BridgeResult<()> {
        let service = self.service("更新仓库置顶", id)?;
        let repository_id = self.repository_id("更新仓库置顶", id)?;
        service
            .set_pinned(&repository_id, pinned)
            .map_err(Into::into)
    }

    pub(crate) fn remove_repository(&self, id: &str) -> BridgeResult<()> {
        let service = self.service("从列表移除仓库", id)?;
        let repository_id = self.repository_id("从列表移除仓库", id)?;
        service.remove_repository(&repository_id)?;
        let mut catalog = self.catalog();
        catalog.ids.remove(id);
        catalog.opened.remove(id);
        catalog.generations.remove(id);
        Ok(())
    }

    pub(crate) fn relocate_repository(&self, id: &str, folder: &str) -> BridgeResult<WorktreeDto> {
        self.relocate_repository_inner(id, folder, || {})
    }

    #[cfg(test)]
    pub(crate) fn relocate_repository_with_hook(
        &self,
        id: &str,
        folder: &str,
        before_store: impl FnOnce(),
    ) -> BridgeResult<WorktreeDto> {
        self.relocate_repository_inner(id, folder, before_store)
    }

    fn relocate_repository_inner(
        &self,
        id: &str,
        folder: &str,
        before_store: impl FnOnce(),
    ) -> BridgeResult<WorktreeDto> {
        let service = self.service("重新定位仓库", id)?;
        let (repository_id, generation) = self.repository_entry("重新定位仓库", id)?;
        let worktree = service.relocate_repository(&repository_id, Path::new(folder))?;
        let worktree_dto = WorktreeDto::from_worktree(&worktree, "重新定位仓库")?;
        before_store();
        self.store_worktree_checked(worktree, generation, true, "重新定位仓库")?;
        Ok(worktree_dto)
    }

    /// 读取已激活工作树的当前概览；每次调用都会重新执行只读 Git 读取。
    pub(crate) fn overview(&self, id: &str) -> BridgeResult<WorkspaceOverviewDto> {
        self.with_tree(id, "刷新工作树概览", |service, tree| {
            service
                .overview(tree)
                .map(|o| WorkspaceOverviewDto::from_overview(&o))
        })
    }

    /// 撤销已激活工作树中单个文件的全部未提交改动。
    pub(crate) fn discard_file(&self, id: &str, path: &str) -> BridgeResult<DiscardResult> {
        self.with_tree(id, "撤销文件改动", |service, tree| {
            service.discard_file(tree, path)
        })
    }

    /// 仅快进拉取已激活工作树的远端更新。
    pub(crate) fn pull(&self, id: &str) -> BridgeResult<PullResult> {
        self.with_tree(id, "拉取更新", |service, tree| service.pull(tree))
    }

    /// 推送已激活工作树的当前分支；无上游时自动发布分支。
    pub(crate) fn push(&self, id: &str) -> BridgeResult<PushResult> {
        self.with_tree(id, "推送提交", |service, tree| service.push(tree))
    }

    /// 获取远端最新引用并重新读取工作树概览。
    pub(crate) fn fetch(&self, id: &str) -> BridgeResult<FetchResult> {
        self.with_tree(id, "获取远端状态", |service, tree| {
            service.fetch(tree)
        })
    }

    /// 切换到指定本地分支。
    pub(crate) fn switch_branch(&self, id: &str, branch: &str) -> BridgeResult<SwitchBranchResult> {
        self.with_tree(id, "切换分支", |service, tree| {
            service.switch_branch(tree, branch)
        })
    }

    /// 基于当前提交新建并切换本地分支。
    pub(crate) fn create_branch(&self, id: &str, name: &str) -> BridgeResult<SwitchBranchResult> {
        self.with_tree(id, "新建分支", |service, tree| {
            service.create_branch(tree, name)
        })
    }

    /// 将指定本地分支合入当前分支。
    pub(crate) fn merge_branch(&self, id: &str, branch: &str) -> BridgeResult<MergeBranchResult> {
        self.with_tree(id, "合并分支", |service, tree| {
            service.merge_branch(tree, branch)
        })
    }

    /// 不切分支仅快进更新目标分支后再合入当前分支。
    pub(crate) fn update_and_merge_branch(
        &self,
        id: &str,
        branch: &str,
    ) -> BridgeResult<MergeBranchResult> {
        self.with_tree(id, "更新并合入分支", |service, tree| {
            service.update_and_merge_branch(tree, branch)
        })
    }

    /// 删除指定非当前本地分支。
    pub(crate) fn delete_branch(
        &self,
        id: &str,
        branch: &str,
        force: bool,
    ) -> BridgeResult<DeleteBranchResult> {
        self.with_tree(id, "删除分支", |service, tree| {
            service.delete_branch(tree, branch, force)
        })
    }

    /// 为已激活工作树启动文件系统实时监听。
    pub(crate) fn watch_worktree(
        &self,
        id: &str,
        mode: WatchMode,
        on_event: impl Fn(WatchEvent) + Send + 'static,
    ) -> BridgeResult<WorktreeWatcher> {
        self.with_tree(id, "启动文件系统监听", |service, tree| {
            service.watch_worktree(tree, mode, on_event)
        })
    }

    pub(crate) fn update_draft(
        &self,
        id: &str,
        draft: Option<yug_git_core::CommitDraft>,
    ) -> BridgeResult<()> {
        let service = self.service("保存提交草稿", id)?;
        let tree = self
            .catalog()
            .opened
            .get(id)
            .cloned()
            .ok_or_else(|| GitError::repository_not_registered("保存提交草稿", id))?;
        match draft {
            Some(value) => service.save_draft(&tree, value),
            None => service.clear_draft(&tree),
        }
        .map_err(Into::into)
    }

    pub(crate) fn with_tree<T>(
        &self,
        id: &str,
        operation: &str,
        read: impl FnOnce(&WorkspaceService, &Worktree) -> Result<T, yug_git_core::CoreError>,
    ) -> BridgeResult<T> {
        let service = self.service(operation, id)?;
        let worktree = {
            let catalog = self.catalog();
            let Some(repository_id) = catalog.ids.get(id) else {
                return Err(GitError::repository_not_registered(operation, id));
            };
            let Some(worktree) = catalog.opened.get(id) else {
                return Err(GitError::new(
                    GitErrorKind::RepositoryUnavailable,
                    operation,
                    id,
                    "该工作树尚未在本次会话中打开",
                    "先切换到该仓库，再刷新工作树状态",
                ));
            };
            if worktree.id() != repository_id {
                return Err(GitError::new(
                    GitErrorKind::RepositoryUnavailable,
                    operation,
                    id,
                    "工作树登记信息不一致",
                    "重新打开该仓库后再刷新",
                ));
            }
            worktree.clone()
        };
        read(&service, &worktree).map_err(Into::into)
    }
}

pub(crate) type SharedBridge = Arc<BridgeState>;
