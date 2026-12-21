use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::paths::same_path;

use super::file::{load_data, save_data, SettingsData, StoredRepository};
use super::model::{CommitDraft, RepositoryEntry, RepositoryId};

/// 仓库列表、置顶偏好和提交草稿的小型本机设置文件。
///
/// 每次修改先写入同目录临时文件再替换目标文件；读取失败时不会修改原文件。
#[derive(Debug)]
pub struct SettingsStore {
    path: PathBuf,
    data: SettingsData,
}

impl SettingsStore {
    pub fn load(path: impl Into<PathBuf>) -> Result<Self, CoreError> {
        let path = path.into();
        let data = load_data(&path)?;
        Ok(Self { path, data })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 置顶项排在前，其余按最近打开顺序排列。
    pub fn repositories(&self) -> Vec<RepositoryEntry> {
        let mut stored: Vec<&StoredRepository> = self.data.repositories.iter().collect();
        stored.sort_by(|left, right| {
            right
                .pinned
                .cmp(&left.pinned)
                .then_with(|| right.opened_order.cmp(&left.opened_order))
        });
        stored
            .into_iter()
            .map(|repository| RepositoryEntry {
                id: repository.id.clone(),
                path: repository.path.clone(),
                pinned: repository.pinned,
            })
            .collect()
    }

    pub fn set_pinned(&mut self, id: &RepositoryId, pinned: bool) -> Result<(), CoreError> {
        self.mutate(|data| {
            let repository = find_repository_mut(data, id, "更新仓库置顶")?;
            repository.pinned = pinned;
            Ok(())
        })
    }

    pub fn remove_repository(&mut self, id: &RepositoryId) -> Result<(), CoreError> {
        self.mutate(|data| {
            let position = data
                .repositories
                .iter()
                .position(|repository| &repository.id == id)
                .ok_or_else(|| not_registered("从列表移除仓库", id))?;
            data.repositories.remove(position);
            data.drafts.remove(id.as_str());
            Ok(())
        })
    }

    /// 批量移除路径匹配指定列表的仓库条目及其草稿，返回实际被移除的仓库 ID。
    pub(crate) fn remove_repositories_by_paths(
        &mut self,
        paths: &[PathBuf],
    ) -> Result<Vec<RepositoryId>, CoreError> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        self.mutate(|data| {
            let mut removed_ids = Vec::new();
            data.repositories.retain(|repo| {
                let matched = paths.iter().any(|target| same_path(&repo.path, target));
                if matched {
                    removed_ids.push(repo.id.clone());
                }
                !matched
            });
            for id in &removed_ids {
                data.drafts.remove(id.as_str());
            }
            Ok(removed_ids)
        })
    }

    pub fn load_draft(&self, id: &RepositoryId) -> Option<CommitDraft> {
        self.data.drafts.get(id.as_str()).cloned()
    }

    pub fn save_draft(&mut self, id: &RepositoryId, draft: CommitDraft) -> Result<(), CoreError> {
        self.mutate(|data| {
            if !data
                .repositories
                .iter()
                .any(|repository| &repository.id == id)
            {
                return Err(not_registered("保存提交草稿", id));
            }
            data.drafts.insert(id.as_str().to_owned(), draft);
            Ok(())
        })
    }

    pub fn clear_draft(&mut self, id: &RepositoryId) -> Result<(), CoreError> {
        self.mutate(|data| {
            data.drafts.remove(id.as_str());
            Ok(())
        })
    }

    pub(crate) fn stored_repository_path(
        &self,
        id: &RepositoryId,
        operation: &'static str,
    ) -> Result<PathBuf, CoreError> {
        self.data
            .repositories
            .iter()
            .find(|repository| &repository.id == id)
            .map(|repository| repository.path.clone())
            .ok_or_else(|| not_registered(operation, id))
    }

    /// 打开目录时按规范化工作树根目录去重，并更新最近打开顺序。
    pub(crate) fn register_opened(
        &mut self,
        root: PathBuf,
    ) -> Result<(RepositoryId, PathBuf), CoreError> {
        self.mutate(|data| {
            let next_order = next_open_order(data);
            if let Some(position) = data
                .repositories
                .iter()
                .position(|repository| same_path(&repository.path, &root))
            {
                let repository = &mut data.repositories[position];
                repository.path = root.clone();
                repository.opened_order = next_order;
                data.next_open_seq = next_order;
                return Ok((repository.id.clone(), repository.path.clone()));
            }

            let id = next_repository_id(data);
            data.repositories.push(StoredRepository {
                id: id.clone(),
                path: root.clone(),
                pinned: false,
                opened_order: next_order,
            });
            data.next_open_seq = next_order;
            Ok((id, root))
        })
    }

    pub(crate) fn touch_opened(&mut self, id: &RepositoryId) -> Result<PathBuf, CoreError> {
        self.mutate(|data| {
            let next_order = next_open_order(data);
            let repository = find_repository_mut(data, id, "切换仓库")?;
            repository.opened_order = next_order;
            let path = repository.path.clone();
            data.next_open_seq = next_order;
            Ok(path)
        })
    }

    pub(crate) fn relocate_repository(
        &mut self,
        id: &RepositoryId,
        new_root: PathBuf,
    ) -> Result<(), CoreError> {
        self.mutate(|data| {
            let position = data
                .repositories
                .iter()
                .position(|repository| &repository.id == id)
                .ok_or_else(|| not_registered("重新定位仓库", id))?;
            if let Some(other) =
                data.repositories
                    .iter()
                    .enumerate()
                    .find_map(|(index, repository)| {
                        (index != position && same_path(&repository.path, &new_root))
                            .then_some(repository)
                    })
            {
                return Err(CoreError::new(
                    ErrorKind::RepositoryPathConflict,
                    "重新定位仓库",
                    new_root.display().to_string(),
                    format!("该目录已是仓库 {} 的工作树", other.id),
                    "先移除列表中的另一个条目，或选择其他目录",
                ));
            }
            data.repositories[position].path = new_root;
            Ok(())
        })
    }

    fn mutate<T>(
        &mut self,
        change: impl FnOnce(&mut SettingsData) -> Result<T, CoreError>,
    ) -> Result<T, CoreError> {
        let mut candidate = self.data.clone();
        let result = change(&mut candidate)?;
        if candidate != self.data {
            save_data(&self.path, &candidate)?;
            self.data = candidate;
        }
        Ok(result)
    }
}

fn next_open_order(data: &mut SettingsData) -> u64 {
    data.next_open_seq = data.next_open_seq.saturating_add(1);
    data.next_open_seq
}

fn next_repository_id(data: &mut SettingsData) -> RepositoryId {
    loop {
        data.next_repository_seq = data.next_repository_seq.saturating_add(1);
        let candidate = format!("repo-{}", data.next_repository_seq);
        if !data
            .repositories
            .iter()
            .any(|repository| repository.id.as_str() == candidate)
        {
            return RepositoryId::new(candidate);
        }
    }
}

fn find_repository_mut<'a>(
    data: &'a mut SettingsData,
    id: &RepositoryId,
    operation: &'static str,
) -> Result<&'a mut StoredRepository, CoreError> {
    data.repositories
        .iter_mut()
        .find(|repository| &repository.id == id)
        .ok_or_else(|| not_registered(operation, id))
}

fn not_registered(operation: &'static str, id: &RepositoryId) -> CoreError {
    CoreError::new(
        ErrorKind::RepositoryNotRegistered,
        operation,
        id.as_str(),
        "仓库列表中没有该工作树",
        "先打开仓库或刷新列表后重试",
    )
}
