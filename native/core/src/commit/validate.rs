use std::collections::BTreeSet;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::entries::{self, GitFileEntry};
use crate::git::operations;
use crate::git::status::{self, ParsedFileState, ParsedHead};
use crate::git::{worktree, GitCli};
use crate::paths::same_path;
use crate::settings::RepositoryId;

use super::eligibility::{self, FileCommitEligibility};
use super::errors::{invalid_request, version_changed};
use super::intent::IntentRegistration;
use super::model::{CommitPreview, FileEntrySnapshot};
use super::snapshot::{read_worktree_entry, validate_relative_path};

pub(crate) struct PreparedCommit {
    pub endpoints: Vec<String>,
    pub untracked_paths: Vec<String>,
}

pub(crate) fn validate_preview(
    git: &GitCli,
    worktree_id: &RepositoryId,
    root: &Path,
    preview: &CommitPreview,
    allowed_intents: &[IntentRegistration],
    operation: &'static str,
) -> Result<PreparedCommit, CoreError> {
    let canonical_root = worktree::validate_worktree_root(git, root, operation)?;
    if preview.worktree_id != *worktree_id || !same_path(&preview.worktree_root, &canonical_root) {
        return Err(invalid_request(
            operation,
            canonical_root.display().to_string(),
            "提交预览不属于当前工作树",
            "在当前工作树重新生成提交预览后再提交",
        ));
    }
    if preview.message.trim().is_empty() {
        return Err(invalid_request(
            operation,
            canonical_root.display().to_string(),
            "提交说明不能为空",
            "重新生成包含提交说明的预览后再提交",
        ));
    }
    if !preview.amend && preview.files.is_empty() {
        return Err(invalid_request(
            operation,
            canonical_root.display().to_string(),
            "提交预览没有选中任何文件",
            "刷新文件列表并重新生成提交预览",
        ));
    }
    if preview.amend {
        if preview.head.is_none() {
            return Err(invalid_request(
                operation,
                canonical_root.display().to_string(),
                "当前分支尚无提交，无法追加到上次提交",
                "请先创建首次提交，或改用普通提交模式",
            ));
        }
        if preview.expected_parents.len() > 1 {
            return Err(invalid_request(
                operation,
                canonical_root.display().to_string(),
                "最近一次提交是合并提交，暂不支持追加修改",
                "请改用普通提交，或在终端中手动处理合并提交",
            ));
        }
    }
    let endpoints = validate_preview_paths(preview, operation, &canonical_root)?;

    let status = status::read_status_with_operation(git, &canonical_root, operation)?;
    let git_dir = worktree::resolve_git_dir_with_operation(git, &canonical_root, operation)?;
    let ongoing = operations::detect_operation(&git_dir);
    if ongoing.is_some() {
        return Err(version_changed(
            operation,
            &canonical_root,
            "生成预览后工作树出现了进行中的 Git 操作，整个工作树当前只读",
            endpoints.iter().cloned().collect(),
        ));
    }
    if status
        .files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(version_changed(
            operation,
            &canonical_root,
            "工作树出现了未解决的冲突，整个工作树当前只读",
            endpoints.iter().cloned().collect(),
        ));
    }
    check_head_bound(
        &status.head,
        preview,
        &canonical_root,
        &endpoints,
        operation,
    )?;

    let eligibilities = eligibility::evaluate_status_files(&status, ongoing);
    let mut affected = BTreeSet::new();
    let mut details = Vec::new();
    let mut mapped_files = Vec::with_capacity(preview.files.len());
    for preview_file in &preview.files {
        let Some(position) = status
            .files
            .iter()
            .position(|file| file.path == preview_file.path)
        else {
            affected.extend(
                preview_file
                    .paths
                    .iter()
                    .map(|endpoint| endpoint.path.clone()),
            );
            details.push(format!("{} 已不在当前文件状态中", preview_file.path));
            mapped_files.push(None);
            continue;
        };
        let status_file = &status.files[position];
        let expected_paths = match &status_file.original_path {
            Some(original) => vec![original.clone(), status_file.path.clone()],
            None => vec![status_file.path.clone()],
        };
        let preview_paths: Vec<String> = preview_file
            .paths
            .iter()
            .map(|endpoint| endpoint.path.clone())
            .collect();
        if expected_paths != preview_paths {
            return Err(invalid_request(
                operation,
                preview_file.path.clone(),
                "提交预览中的路径与当前文件状态不匹配",
                "刷新文件列表并重新生成提交预览",
            ));
        }
        match eligibilities[position] {
            FileCommitEligibility::Allowed => {}
            FileCommitEligibility::Blocked(reason) => {
                affected.extend(expected_paths.iter().cloned());
                details.push(format!("{}：{}", preview_file.path, reason.message()));
                mapped_files.push(None);
                continue;
            }
        }
        let untracked = matches!(status_file.state, ParsedFileState::Untracked);
        mapped_files.push(Some(untracked));
    }

    let index_entries = entries::read_index_entries(git, &canonical_root, &endpoints, operation)?;
    for (preview_file, mapping) in preview.files.iter().zip(mapped_files.iter()) {
        if mapping.is_some() {
            for endpoint in &preview_file.paths {
                check_endpoint(
                    git,
                    &canonical_root,
                    &index_entries,
                    endpoint,
                    allowed_intents,
                    &mut affected,
                    &mut details,
                    operation,
                )?;
            }
        }
    }
    if !affected.is_empty() {
        let detail = if details.is_empty() {
            "所选文件的暂存版本或工作区内容已与提交预览不一致".to_owned()
        } else {
            format!(
                "提交预览已过期：{}",
                details
                    .into_iter()
                    .collect::<BTreeSet<_>>()
                    .into_iter()
                    .collect::<Vec<_>>()
                    .join("；")
            )
        };
        return Err(version_changed(
            operation,
            &canonical_root,
            detail,
            affected,
        ));
    }
    let mut untracked_paths = Vec::new();
    for (preview_file, mapping) in preview.files.iter().zip(mapped_files) {
        if mapping == Some(true) && preview_file.original_path.is_none() {
            untracked_paths.push(preview_file.path.clone());
        }
    }
    Ok(PreparedCommit {
        endpoints,
        untracked_paths,
    })
}

fn validate_preview_paths(
    preview: &CommitPreview,
    operation: &'static str,
    root: &Path,
) -> Result<Vec<String>, CoreError> {
    let mut seen_files = BTreeSet::new();
    let mut seen_endpoints = BTreeSet::new();
    let mut endpoints = Vec::new();
    for file in &preview.files {
        if !seen_files.insert(file.path.clone()) {
            return Err(invalid_request(
                operation,
                file.path.clone(),
                "提交预览包含重复的文件项",
                "重新生成提交预览",
            ));
        }
        if file.paths.is_empty() {
            return Err(invalid_request(
                operation,
                root.display().to_string(),
                "提交预览缺少文件路径",
                "重新生成提交预览",
            ));
        }
        for endpoint in &file.paths {
            if let Err(reason) = validate_relative_path(&endpoint.path) {
                return Err(invalid_request(
                    operation,
                    endpoint.path.clone(),
                    reason,
                    "重新生成提交预览",
                ));
            }
            if !seen_endpoints.insert(endpoint.path.clone()) {
                return Err(invalid_request(
                    operation,
                    endpoint.path.clone(),
                    "提交预览中的路径发生重叠",
                    "重新生成提交预览",
                ));
            }
            endpoints.push(endpoint.path.clone());
        }
    }
    Ok(endpoints)
}

fn check_head_bound(
    head: &ParsedHead,
    preview: &CommitPreview,
    root: &Path,
    endpoints: &[String],
    operation: &'static str,
) -> Result<(), CoreError> {
    let (current_branch, current_head) = match head {
        ParsedHead::Unborn { branch } => (branch.clone(), None),
        ParsedHead::Branch { name, commit, .. } => (name.clone(), Some(commit.clone())),
        ParsedHead::Detached { .. } => {
            return Err(version_changed(
                operation,
                root,
                "HEAD 已变为分离状态，整个工作树当前只读",
                endpoints.iter().cloned().collect(),
            ));
        }
    };
    if current_branch != preview.branch || current_head != preview.head {
        return Err(version_changed(
            operation,
            root,
            format!(
                "分支或 HEAD 已变化：预期 {}@{}，当前 {}@{}",
                preview.branch,
                preview.head.as_deref().unwrap_or("(尚无提交)"),
                current_branch,
                current_head.as_deref().unwrap_or("(尚无提交)")
            ),
            endpoints.iter().cloned().collect(),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn check_endpoint(
    git: &GitCli,
    root: &Path,
    index_entries: &std::collections::BTreeMap<String, GitFileEntry>,
    endpoint: &super::model::CommitPathPreview,
    allowed_intents: &[IntentRegistration],
    affected: &mut BTreeSet<String>,
    details: &mut Vec<String>,
    operation: &'static str,
) -> Result<(), CoreError> {
    let current_index = index_entries.get(&endpoint.path);
    let staged_matches = match (current_index, endpoint.staged.as_ref()) {
        (None, None) => true,
        (Some(current), Some(expected)) => snapshot_matches(current, expected),
        (Some(current), None) => intent_matches(
            git,
            root,
            &endpoint.path,
            current,
            allowed_intents,
            operation,
        )?,
        (None, Some(_)) => false,
    };
    if !staged_matches {
        affected.insert(endpoint.path.clone());
        details.push(format!("{} 的暂存版本已变化", endpoint.path));
        return Ok(());
    }
    let current_index_snapshot = current_index.map(|entry| FileEntrySnapshot {
        mode: entry.mode.clone(),
        object_id: entry.object_id.clone(),
    });
    let current_worktree = match read_worktree_entry(
        git,
        root,
        &endpoint.path,
        current_index_snapshot.as_ref(),
        operation,
    ) {
        Ok(worktree) => worktree,
        Err(error) if error.kind() == ErrorKind::InvalidRequest => {
            affected.insert(endpoint.path.clone());
            details.push(format!("{} 的文件类型已变化", endpoint.path));
            return Ok(());
        }
        Err(error) => return Err(error),
    };
    if current_worktree != endpoint.worktree {
        affected.insert(endpoint.path.clone());
        details.push(format!("{} 的工作区内容已变化", endpoint.path));
    }
    Ok(())
}

fn snapshot_matches(current: &GitFileEntry, expected: &FileEntrySnapshot) -> bool {
    current.mode == expected.mode && current.object_id == expected.object_id
}

fn intent_matches(
    git: &GitCli,
    root: &Path,
    path: &str,
    current: &GitFileEntry,
    allowed_intents: &[IntentRegistration],
    operation: &'static str,
) -> Result<bool, CoreError> {
    let Some(registration) = allowed_intents
        .iter()
        .find(|registration| registration.path == path && registration.index == *current)
    else {
        return Ok(false);
    };
    let current_entry =
        entries::read_index_entry_with_flags(git, root, &registration.path, operation)?;
    Ok(current_entry.is_some_and(|entry| entry.intent_to_add && entry.entry == registration.index))
}
