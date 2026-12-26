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
    GitCli, RepositoryId, WorkspaceService, Worktree,
};

use crate::model::{GitError, GitErrorKind, RepositoryDto, WorktreeDto};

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

    pub(crate) fn service(&self, operation: &str, target: &str) -> BridgeResult<Arc<WorkspaceService>> {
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

    /// 工作树被移除后同步清理 `catalog` 中对应的仓库条目与代际记录。
    pub(crate) fn forget_repositories(&self, ids: &[RepositoryId]) {
        if ids.is_empty() {
            return;
        }
        let mut catalog = self.catalog();
        for repo_id in ids {
            let key = repo_id.as_str();
            catalog.ids.remove(key);
            catalog.opened.remove(key);
            catalog.generations.remove(key);
        }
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

    /// 在已登记工作树上执行核心操作，统一校验仓库绑定后委托给业务实现。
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
