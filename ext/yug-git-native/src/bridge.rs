//! 同步业务实现：持有共享服务实例、已打开工作树和仓库标识映射。
//!
//! 所有操作都显式绑定工作树；设置写入通过服务实例串行化，读取使用共享锁，
//! 后续提交写入可在同一工作树内由核心库的并发保护直接拒绝。

use crate::model::BridgeResult;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard};

use yug_git_core::{
    DeleteBranchResult, DiscardResult, FetchResult, GitCli, MergeBranchResult, PullResult,
    PushResult, RepositoryId, SwitchBranchResult, WorkspaceService, Worktree,
};

use crate::model::{GitError, GitErrorKind, RepositoryDto, WorkspaceOverviewDto, WorktreeDto};

pub(crate) const SETTINGS_FILE_NAME: &str = "local-git.json";

#[derive(Default)]
struct Catalog {
    ids: HashMap<String, RepositoryId>,
    opened: HashMap<String, Worktree>,
}

pub(crate) struct BridgeState {
    version_git: GitCli,
    core: RwLock<Option<WorkspaceService>>,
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

    fn read_core(&self) -> RwLockReadGuard<'_, Option<WorkspaceService>> {
        self.core
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn write_core(&self) -> RwLockWriteGuard<'_, Option<WorkspaceService>> {
        self.core
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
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

    fn store_worktree(&self, worktree: Worktree) {
        let id = worktree.id().as_str().to_owned();
        let repository_id = worktree.id().clone();
        let mut catalog = self.catalog();
        catalog.ids.insert(id.clone(), repository_id);
        catalog.opened.insert(id, worktree);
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
        let service = WorkspaceService::with_git(settings_path, service_git)?;
        let entries = service.repositories();
        let mut guard = self.write_core();
        if guard.is_some() {
            return Ok(());
        }
        *guard = Some(service);
        let mut catalog = self.catalog();
        catalog.ids.clear();
        catalog.opened.clear();
        for entry in entries {
            catalog.ids.insert(entry.id.as_str().to_owned(), entry.id);
        }
        Ok(())
    }

    pub(crate) fn git_version(&self) -> BridgeResult<String> {
        self.version_git.version().map_err(Into::into)
    }

    pub(crate) fn repositories(&self) -> BridgeResult<Vec<RepositoryDto>> {
        let entries = {
            let guard = self.read_core();
            let Some(service) = guard.as_ref() else {
                return Err(GitError::not_initialized("读取仓库列表", "Git 服务"));
            };
            service.repositories()
        };
        entries.iter().map(RepositoryDto::from_entry).collect()
    }

    pub(crate) fn open_folder(&self, folder: &str) -> BridgeResult<WorktreeDto> {
        let mut guard = self.write_core();
        let Some(service) = guard.as_mut() else {
            return Err(GitError::not_initialized("打开工作树", folder));
        };
        let worktree = service.open_folder(Path::new(folder))?;
        let worktree_dto = WorktreeDto::from_worktree(&worktree, "打开工作树")?;
        self.store_worktree(worktree);
        Ok(worktree_dto)
    }

    pub(crate) fn activate_repository(&self, id: &str) -> BridgeResult<WorktreeDto> {
        let mut guard = self.write_core();
        let Some(service) = guard.as_mut() else {
            return Err(GitError::not_initialized("切换仓库", id));
        };
        let repository_id = self.repository_id("切换仓库", id)?;
        let worktree = service.activate_repository(&repository_id)?;
        let worktree_dto = WorktreeDto::from_worktree(&worktree, "切换仓库")?;
        self.store_worktree(worktree);
        Ok(worktree_dto)
    }

    pub(crate) fn set_pinned(&self, id: &str, pinned: bool) -> BridgeResult<()> {
        let mut guard = self.write_core();
        let Some(service) = guard.as_mut() else {
            return Err(GitError::not_initialized("更新仓库置顶", id));
        };
        let repository_id = self.repository_id("更新仓库置顶", id)?;
        service
            .set_pinned(&repository_id, pinned)
            .map_err(Into::into)
    }

    pub(crate) fn remove_repository(&self, id: &str) -> BridgeResult<()> {
        let mut guard = self.write_core();
        let Some(service) = guard.as_mut() else {
            return Err(GitError::not_initialized("从列表移除仓库", id));
        };
        let repository_id = self.repository_id("从列表移除仓库", id)?;
        service.remove_repository(&repository_id)?;
        let mut catalog = self.catalog();
        catalog.ids.remove(id);
        catalog.opened.remove(id);
        Ok(())
    }

    pub(crate) fn relocate_repository(&self, id: &str, folder: &str) -> BridgeResult<WorktreeDto> {
        let mut guard = self.write_core();
        let Some(service) = guard.as_mut() else {
            return Err(GitError::not_initialized("重新定位仓库", id));
        };
        let repository_id = self.repository_id("重新定位仓库", id)?;
        let worktree = service.relocate_repository(&repository_id, Path::new(folder))?;
        let worktree_dto = WorktreeDto::from_worktree(&worktree, "重新定位仓库")?;
        self.store_worktree(worktree);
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
        self.with_tree(id, "获取远端状态", |service, tree| service.fetch(tree))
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

    pub(crate) fn update_draft(
        &self,
        id: &str,
        draft: Option<yug_git_core::CommitDraft>,
    ) -> BridgeResult<()> {
        let mut guard = self.write_core();
        let service = guard
            .as_mut()
            .ok_or_else(|| GitError::not_initialized("保存提交草稿", id))?;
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
        let guard = self.read_core();
        let Some(service) = guard.as_ref() else {
            return Err(GitError::not_initialized(operation, id));
        };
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
        read(service, &worktree).map_err(Into::into)
    }
}

pub(crate) type SharedBridge = Arc<BridgeState>;
