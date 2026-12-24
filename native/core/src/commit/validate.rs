use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::entries::{self, GitFileEntry};
use crate::git::operations;
use crate::git::status::{self, ParsedFileState, ParsedHead};
use crate::git::worktree::WorktreeContext;
use crate::git::GitCli;
use crate::paths::same_path;
use crate::settings::RepositoryId;

use super::eligibility::{self, FileCommitEligibility};
use super::errors::{invalid_request, version_changed};
use super::model::{CommitPathPreview, CommitPreview, FileEntrySnapshot};
use super::snapshot::{inspect_worktree_file, validate_relative_path};

pub(crate) struct PreparedCommit {
    pub endpoints: Vec<String>,
    pub untracked_paths: Vec<String>,
    pub preserve_filemode_in_isolated_index: bool,
}

struct MappedFile {
    untracked: bool,
    index_matches_head: bool,
}

pub(crate) fn validate_preview(
    git: &GitCli,
    worktree_id: &RepositoryId,
    ctx: &WorktreeContext,
    preview: &CommitPreview,
    core_filemode: bool,
    core_autocrlf_enabled: Option<bool>,
    operation: &'static str,
) -> Result<PreparedCommit, CoreError> {
    let canonical_root = &ctx.root;
    let git_dir = &ctx.git_dir;
    let git_common_dir = &ctx.git_common_dir;
    if preview.worktree_id != *worktree_id || !same_path(&preview.worktree_root, canonical_root) {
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
    let endpoints = validate_preview_paths(preview, operation, canonical_root)?;

    let path_groups: Vec<Vec<&str>> = preview
        .files
        .iter()
        .map(|file| {
            file.paths
                .iter()
                .map(|endpoint| endpoint.path.as_str())
                .collect()
        })
        .collect();
    let status = status::read_status_for_path_groups(git, canonical_root, &path_groups, operation)?;
    let ongoing = operations::detect_operation(git, canonical_root, git_dir);
    if ongoing.is_some() {
        return Err(version_changed(
            operation,
            canonical_root,
            "生成预览后工作树出现了进行中的 Git 操作，整个工作树当前只读",
            endpoints.iter().cloned().collect(),
        ));
    }
    let (index_entries, has_unmerged_index) =
        entries::read_index_entries_and_unmerged(git, canonical_root, &endpoints, operation)?;
    if has_unmerged_index
        || status
            .files
            .iter()
            .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(version_changed(
            operation,
            canonical_root,
            "工作树出现了未解决的冲突，整个工作树当前只读",
            endpoints.iter().cloned().collect(),
        ));
    }
    check_head_bound(&status.head, preview, canonical_root, &endpoints, operation)?;

    let mut affected = BTreeSet::new();
    let mut details = Vec::new();
    let mapped_files =
        match_preview_files(&status, preview, operation, &mut affected, &mut details)?;

    let mut worktree_checks: Vec<(&CommitPathPreview, String)> = Vec::new();
    let mut paths_to_hash: Vec<String> = Vec::new();
    let mut base_entries: BTreeMap<String, GitFileEntry> = BTreeMap::new();
    let mut paths_needing_head_tree: Vec<String> = Vec::new();
    for (preview_file, mapping) in preview.files.iter().zip(mapped_files.iter()) {
        if let Some(mapped) = mapping {
            for endpoint in &preview_file.paths {
                let current_index = index_entries.get(&endpoint.path);
                let staged_matches = match (current_index, endpoint.staged.as_ref()) {
                    (None, None) => true,
                    (Some(current), Some(expected)) => snapshot_matches(current, expected),
                    (Some(_), None) | (None, Some(_)) => false,
                };
                if !staged_matches {
                    affected.insert(endpoint.path.clone());
                    details.push(format!("{} 的暂存版本已变化", endpoint.path));
                    continue;
                }
                let current_index_snapshot = current_index.map(|entry| FileEntrySnapshot {
                    mode: entry.mode.clone(),
                    object_id: entry.object_id.clone(),
                });
                match inspect_worktree_file(
                    canonical_root,
                    &endpoint.path,
                    current_index_snapshot.as_ref(),
                    core_filemode,
                    operation,
                ) {
                    Ok(Some(mode)) => {
                        paths_to_hash.push(endpoint.path.clone());
                        worktree_checks.push((endpoint, mode));
                        if !mapped.untracked && preview.head.is_some() {
                            if mapped.index_matches_head {
                                if let Some(current) = current_index {
                                    base_entries.insert(endpoint.path.clone(), current.clone());
                                } else {
                                    paths_needing_head_tree.push(endpoint.path.clone());
                                }
                            } else {
                                paths_needing_head_tree.push(endpoint.path.clone());
                            }
                        }
                    }
                    Ok(None) => {
                        if endpoint.worktree.is_some() {
                            affected.insert(endpoint.path.clone());
                            details.push(format!("{} 的工作区内容已变化", endpoint.path));
                        }
                    }
                    Err(error) if error.kind() == ErrorKind::InvalidRequest => {
                        affected.insert(endpoint.path.clone());
                        details.push(format!("{} 的文件类型已变化", endpoint.path));
                    }
                    Err(error) => return Err(error),
                }
            }
        }
    }
    if !paths_to_hash.is_empty() {
        if let Some(commit) = preview.head.as_deref() {
            if !paths_needing_head_tree.is_empty() {
                let queried = entries::read_tree_entries(
                    git,
                    canonical_root,
                    commit,
                    &paths_needing_head_tree,
                    operation,
                )?;
                base_entries.extend(queried);
            }
        }
        let hashes = entries::hash_worktree_contents_with_base_and_autocrlf(
            git,
            canonical_root,
            Some(git_common_dir),
            &paths_to_hash,
            &base_entries,
            core_autocrlf_enabled,
            operation,
        )?;
        for (endpoint, mode) in worktree_checks {
            let current_worktree = Some(FileEntrySnapshot {
                mode,
                object_id: hashes
                    .get(&endpoint.path)
                    .expect("batched hash must exist for inspected regular file")
                    .clone(),
            });
            if current_worktree != endpoint.worktree {
                affected.insert(endpoint.path.clone());
                details.push(format!("{} 的工作区内容已变化", endpoint.path));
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
        return Err(version_changed(operation, canonical_root, detail, affected));
    }
    let mut untracked_paths = Vec::new();
    for (preview_file, mapping) in preview.files.iter().zip(mapped_files) {
        if mapping.is_some_and(|mapped| mapped.untracked) && preview_file.original_path.is_none() {
            untracked_paths.push(preview_file.path.clone());
        }
    }
    let preserve_filemode_in_isolated_index =
        !core_filemode
            && preview.files.iter().flat_map(|file| file.paths.iter()).any(
                |endpoint| match endpoint.worktree.as_ref() {
                    Some(wt) if wt.mode == "100755" => true,
                    Some(wt) if wt.mode == "100644" => base_entries
                        .get(&endpoint.path)
                        .is_some_and(|head_entry| head_entry.mode == "100755"),
                    _ => false,
                },
            );
    Ok(PreparedCommit {
        endpoints,
        untracked_paths,
        preserve_filemode_in_isolated_index,
    })
}

fn match_preview_files(
    status: &status::ParsedStatus,
    preview: &CommitPreview,
    operation: &'static str,
    affected: &mut BTreeSet<String>,
    details: &mut Vec<String>,
) -> Result<Vec<Option<MappedFile>>, CoreError> {
    let eligibilities = eligibility::evaluate_status_files(status, None);
    let mut status_by_path: HashMap<&str, usize> = HashMap::with_capacity(status.files.len());
    for (index, file) in status.files.iter().enumerate() {
        status_by_path.entry(file.path.as_str()).or_insert(index);
    }
    let mut mapped_files = Vec::with_capacity(preview.files.len());
    for preview_file in &preview.files {
        let Some(&position) = status_by_path.get(preview_file.path.as_str()) else {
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
        let index_matches_head =
            preview.head.is_some() && super::eligibility::index_matches_head(status_file);
        mapped_files.push(Some(MappedFile {
            untracked,
            index_matches_head,
        }));
    }

    Ok(mapped_files)
}

fn validate_preview_paths(
    preview: &CommitPreview,
    operation: &'static str,
    root: &Path,
) -> Result<Vec<String>, CoreError> {
    let mut seen_files: HashSet<&str> = HashSet::with_capacity(preview.files.len());
    let mut seen_endpoints: HashSet<&str> = HashSet::with_capacity(preview.files.len());
    let mut endpoints = Vec::with_capacity(preview.files.len());
    for file in &preview.files {
        if !seen_files.insert(file.path.as_str()) {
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
            if !seen_endpoints.insert(endpoint.path.as_str()) {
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

fn snapshot_matches(current: &GitFileEntry, expected: &FileEntrySnapshot) -> bool {
    current.mode == expected.mode && current.object_id == expected.object_id
}
