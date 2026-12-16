use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::entries::{self, GitFileEntry};
use crate::git::GitCli;

use super::model::{CommitPreview, FileEntrySnapshot};
use super::snapshot::read_worktree_entry;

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
    let mut registrations = Vec::with_capacity(untracked_paths.len());
    for path in untracked_paths {
        let index = entries::read_index_entry_with_flags(git, root, path, operation)?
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
        let worktree = preview_worktree_snapshot(preview, path).ok_or_else(|| {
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
            index: index.entry,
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
    let mut kept = Vec::new();
    for registration in registrations {
        if !registration_still_unmodified(git, root, registration, operation) {
            kept.push(registration.path.clone());
            continue;
        }
        match crate::git::commit::remove_intent_entry(git, root, &registration.path, operation) {
            Ok(true) => {}
            Ok(false) | Err(_) => kept.push(registration.path.clone()),
        }
    }
    kept
}

fn registration_still_unmodified(
    git: &GitCli,
    root: &Path,
    registration: &IntentRegistration,
    operation: &'static str,
) -> bool {
    let current_index =
        match entries::read_index_entry_with_flags(git, root, &registration.path, operation) {
            Ok(Some(entry)) if entry.intent_to_add && entry.entry == registration.index => entry,
            _ => return false,
        };
    let current_worktree = match read_worktree_entry(
        git,
        root,
        &registration.path,
        Some(&FileEntrySnapshot {
            mode: current_index.entry.mode.clone(),
            object_id: current_index.entry.object_id.clone(),
        }),
        operation,
    ) {
        Ok(Some(entry)) => entry,
        _ => return false,
    };
    current_worktree == registration.worktree
}

fn preview_worktree_snapshot(preview: &CommitPreview, path: &str) -> Option<FileEntrySnapshot> {
    preview.files.iter().find_map(|file| {
        file.paths
            .iter()
            .find(|endpoint| endpoint.path == path)
            .and_then(|endpoint| endpoint.worktree.clone())
    })
}
