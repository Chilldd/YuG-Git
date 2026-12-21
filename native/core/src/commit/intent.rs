use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::commit as git_commit;
use crate::git::entries::{self, GitFileEntry};
use crate::git::GitCli;

use super::model::{CommitPreview, FileEntrySnapshot};
use super::snapshot::{inspect_worktree_file, snapshot_from_git};

/// 本次意向添加留下的暂存区登记，用于失败时只在内容完全未变时撤回。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IntentRegistration {
    pub path: String,
    pub index: GitFileEntry,
    pub worktree: FileEntrySnapshot,
}

pub(crate) fn record_registrations(
    git: &GitCli,
    root: &Path,
    preview: &CommitPreview,
    untracked_paths: &[String],
    operation: &'static str,
) -> Result<Vec<IntentRegistration>, CoreError> {
    let index_entries =
        entries::read_index_entries_with_flags(git, root, untracked_paths, operation)?;
    let worktree_snapshots = build_preview_worktree_index(preview);
    let mut registrations = Vec::with_capacity(untracked_paths.len());
    for path in untracked_paths {
        let index = index_entries
            .get(path)
            .filter(|entry| entry.intent_to_add)
            .ok_or_else(|| {
                CoreError::new(
                    ErrorKind::GitCommandFailed,
                    operation,
                    path,
                    "意向添加后暂存区没有对应的意向记录",
                    "重新检查暂存区状态后重新生成预览",
                )
            })?;
        let worktree = worktree_snapshots
            .get(path.as_str())
            .cloned()
            .cloned()
            .ok_or_else(|| {
                CoreError::new(
                    ErrorKind::GitCommandFailed,
                    operation,
                    path,
                    "提交预览缺少未跟踪路径的工作区内容摘要",
                    "重新生成提交预览后提交",
                )
            })?;
        registrations.push(IntentRegistration {
            path: path.clone(),
            index: index.entry.clone(),
            worktree,
        });
    }
    Ok(registrations)
}

/// 仅在索引仍保留本次意向登记、且工作区内容未变时撤回该条目，返回保留路径。
pub(crate) fn rollback_registrations(
    git: &GitCli,
    root: &Path,
    registrations: &[IntentRegistration],
    operation: &'static str,
) -> Vec<String> {
    if registrations.is_empty() {
        return Vec::new();
    }
    let all_paths: Vec<String> = registrations
        .iter()
        .map(|registration| registration.path.clone())
        .collect();
    let index_entries =
        match entries::read_index_entries_with_flags(git, root, &all_paths, operation) {
            Ok(entries) => entries,
            Err(_) => return all_paths,
        };

    let Ok(core_filemode) = git_commit::read_core_filemode(git, root, operation) else {
        return all_paths;
    };

    let mut kept = Vec::new();
    let mut candidates = Vec::new();
    let mut paths_to_hash = Vec::new();
    for registration in registrations {
        let Some(current_index) = index_entries
            .get(&registration.path)
            .filter(|entry| entry.intent_to_add && entry.entry == registration.index)
        else {
            kept.push(registration.path.clone());
            continue;
        };
        let index_snapshot = snapshot_from_git(&current_index.entry);
        match inspect_worktree_file(
            root,
            &registration.path,
            Some(&index_snapshot),
            core_filemode,
            operation,
        ) {
            Ok(Some(mode)) if mode == registration.worktree.mode => {
                paths_to_hash.push(registration.path.clone());
                candidates.push((registration, mode));
            }
            _ => kept.push(registration.path.clone()),
        }
    }

    let hashes: BTreeMap<String, String> = if paths_to_hash.is_empty() {
        BTreeMap::new()
    } else {
        match entries::hash_worktree_contents(git, root, &paths_to_hash, operation) {
            Ok(map) => map,
            Err(_) => {
                let mut map = BTreeMap::new();
                for path in &paths_to_hash {
                    if let Ok(oid) = entries::hash_worktree_content(git, root, path, operation) {
                        map.insert(path.clone(), oid);
                    }
                }
                map
            }
        }
    };

    let mut to_remove = Vec::with_capacity(candidates.len());
    for (registration, mode) in candidates {
        let unmodified = hashes.get(&registration.path).is_some_and(|object_id| {
            FileEntrySnapshot {
                mode,
                object_id: object_id.clone(),
            } == registration.worktree
        });
        if !unmodified {
            kept.push(registration.path.clone());
            continue;
        }
        to_remove.push(registration.path.clone());
    }
    if !to_remove.is_empty() {
        match crate::git::commit::remove_intent_entries(git, root, &to_remove, operation) {
            Ok(true) => {}
            Ok(false) | Err(_) => kept.extend(to_remove),
        }
    }
    kept
}

fn build_preview_worktree_index(preview: &CommitPreview) -> HashMap<&str, &FileEntrySnapshot> {
    let mut index = HashMap::with_capacity(preview.files.len());
    for file in &preview.files {
        for endpoint in &file.paths {
            if let Some(worktree) = endpoint.worktree.as_ref() {
                index.entry(endpoint.path.as_str()).or_insert(worktree);
            }
        }
    }
    index
}
