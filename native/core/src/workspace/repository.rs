use std::path::Path;

use crate::error::CoreError;
use crate::git::worktree;
use crate::paths::same_path;
use crate::settings::{CommitDraft, RepositoryEntry, RepositoryId};

use super::model::Worktree;
use super::service::WorkspaceService;

impl WorkspaceService {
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

    pub fn save_draft(&self, worktree: &Worktree, draft: CommitDraft) -> Result<(), CoreError> {
        self.lock_settings().save_draft(worktree.id(), draft)
    }

    pub fn load_draft(&self, worktree: &Worktree) -> Option<CommitDraft> {
        self.lock_settings().load_draft(worktree.id())
    }

    pub fn clear_draft(&self, worktree: &Worktree) -> Result<(), CoreError> {
        self.lock_settings().clear_draft(worktree.id())
    }
}
