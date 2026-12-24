use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use crate::error::CoreError;
use crate::git::commit as git_commit;
use crate::git::entries;
use crate::git::operations;
use crate::git::status::{self, ParsedFileState, ParsedHead, ParsedStatus};
use crate::git::{worktree, GitCli};
use crate::settings::RepositoryId;

use super::eligibility::{self, FileCommitEligibility};
use super::errors::invalid_request;
use super::model::{
    CommitFileAction, CommitFilePreview, CommitPathAction, CommitPathPreview, CommitPreview,
    CommitSelection, FileEntrySnapshot,
};
use super::snapshot::{
    ensure_regular_snapshot, inspect_worktree_file_modes, snapshot_from_git,
    validate_relative_path, WorktreeModes,
};

const OPERATION: &str = "生成提交预览";

struct SelectedEndpoints {
    status_index: usize,
    endpoints: Vec<String>,
}

pub(crate) fn build_preview(
    git: &GitCli,
    worktree_id: &RepositoryId,
    root: &Path,
    selection: CommitSelection,
) -> Result<CommitPreview, CoreError> {
    let worktree_paths = worktree::validate_and_resolve_paths(git, root, OPERATION)?;
    let canonical_root = worktree_paths.root;
    let git_dir = worktree_paths.git_dir;
    let git_common_dir = worktree_paths.git_common_dir;
    if selection.message.trim().is_empty() {
        return Err(invalid_request(
            OPERATION,
            canonical_root.display().to_string(),
            "提交说明不能为空",
            "填写提交说明后重新生成预览",
        ));
    }
    if !selection.amend && selection.paths.is_empty() {
        return Err(invalid_request(
            OPERATION,
            canonical_root.display().to_string(),
            "未选择要提交的文件",
            "刷新文件列表并至少选择一个允许提交的文件",
        ));
    }
    let status = status::read_status_with_operation(git, &canonical_root, OPERATION)?;
    let operation = operations::detect_operation(git, &canonical_root, &git_dir);
    let eligibilities = eligibility::evaluate_status_files(&status, operation);
    let selected = select_status_files(&status, &eligibilities, &selection.paths)?;
    if operation.is_some() {
        return Err(invalid_request(
            OPERATION,
            canonical_root.display().to_string(),
            "仓库存在进行中的 Git 操作，整个工作树当前只读",
            "请先完成或中止当前 Git 操作后再提交",
        ));
    }
    if status.files.iter().any(|file| {
        matches!(
            file.state,
            crate::git::status::ParsedFileState::Unmerged { .. }
        )
    }) {
        return Err(invalid_request(
            OPERATION,
            canonical_root.display().to_string(),
            "工作树存在未解决的冲突，整个工作树当前只读",
            "请先解决冲突后再提交",
        ));
    }
    let (branch, head, rewrite_published_warning) =
        head_binding(&status.head, &canonical_root, selection.amend)?;
    let expected_parents = if selection.amend {
        let head_oid = head.as_deref().expect("amend requires existing HEAD");
        let parents = entries::read_commit_parents(git, &canonical_root, head_oid, OPERATION)?;
        if parents.len() > 1 {
            return Err(invalid_request(
                OPERATION,
                head_oid,
                "最近一次提交是合并提交，暂不支持追加修改",
                "请改用普通提交，或在终端中手动处理合并提交",
            ));
        }
        parents
    } else {
        head.iter().cloned().collect()
    };
    let files = inspect_selection(
        git,
        &canonical_root,
        &git_common_dir,
        &status,
        &selected,
        head.as_deref(),
    )?;
    Ok(CommitPreview {
        worktree_id: worktree_id.clone(),
        worktree_root: canonical_root,
        branch,
        head,
        amend: selection.amend,
        expected_parents,
        rewrite_published_warning,
        message: selection.message,
        files,
    })
}

fn inspect_selection(
    git: &GitCli,
    canonical_root: &Path,
    git_common_dir: &Path,
    status: &ParsedStatus,
    selected: &[usize],
    head: Option<&str>,
) -> Result<Vec<CommitFilePreview>, CoreError> {
    let (endpoints, plans) = collect_endpoints(status, selected)?;
    let index_entries =
        entries::read_index_entries_with_flags(git, canonical_root, &endpoints, OPERATION)?;
    let mut base_entries = BTreeMap::new();
    if let Some(commit) = head {
        let mut paths_needing_head_tree = Vec::new();
        for plan in &plans {
            let status_file = &status.files[plan.status_index];
            if matches!(status_file.state, ParsedFileState::Untracked) {
                continue;
            }
            let index_matches_head = super::eligibility::index_matches_head(status_file);
            for path in &plan.endpoints {
                if index_matches_head {
                    if let Some(entry) =
                        index_entries.get(path).filter(|entry| !entry.intent_to_add)
                    {
                        base_entries.insert(path.clone(), entry.entry.clone());
                        continue;
                    }
                }
                paths_needing_head_tree.push(path.clone());
            }
        }
        if !paths_needing_head_tree.is_empty() {
            let queried = entries::read_tree_entries(
                git,
                canonical_root,
                commit,
                &paths_needing_head_tree,
                OPERATION,
            )?;
            base_entries.extend(queried);
        }
    }
    struct InspectedPath {
        path: String,
        action: CommitPathAction,
        staged: Option<FileEntrySnapshot>,
        worktree_modes: Option<WorktreeModes>,
    }
    struct InspectedFile {
        status_index: usize,
        paths: Vec<InspectedPath>,
    }

    let mut inspected_files = Vec::with_capacity(plans.len());
    for plan in plans {
        let status_file = &status.files[plan.status_index];
        let missing_original = status_file.original_path.as_ref().map(|original| {
            plan.endpoints
                .first()
                .is_some_and(|first| first == original && first != &status_file.path)
        });
        let mut inspected_paths = Vec::with_capacity(plan.endpoints.len());
        for (position, path) in plan.endpoints.iter().enumerate() {
            let staged = index_entries
                .get(path)
                .map(|entry| snapshot_from_git(&entry.entry));
            if let Some(staged_snapshot) = &staged {
                ensure_regular_snapshot(staged_snapshot, path, OPERATION)?;
            }
            let worktree_modes =
                inspect_worktree_file_modes(canonical_root, path, staged.as_ref(), OPERATION)?;
            if missing_original == Some(true) && position == 0 && worktree_modes.is_some() {
                return Err(invalid_request(
                    OPERATION,
                    path,
                    "重命名旧路径在工作区仍然存在，无法按重命名准确提交",
                    "先在外部整理该路径，再刷新并重新生成预览",
                ));
            }
            let action = path_action(
                base_entries.contains_key(path),
                worktree_modes.is_some(),
                path,
            )?;
            inspected_paths.push(InspectedPath {
                path: path.clone(),
                action,
                staged,
                worktree_modes,
            });
        }
        inspected_files.push(InspectedFile {
            status_index: plan.status_index,
            paths: inspected_paths,
        });
    }

    let core_filemode = if inspected_files
        .iter()
        .flat_map(|file| file.paths.iter())
        .any(|item| {
            item.worktree_modes
                .as_ref()
                .is_some_and(WorktreeModes::differs)
        }) {
        git_commit::read_core_filemode(git, canonical_root, OPERATION)?
    } else {
        false
    };
    let paths_to_hash: Vec<String> = inspected_files
        .iter()
        .flat_map(|file| file.paths.iter())
        .filter(|item| item.worktree_modes.is_some())
        .map(|item| item.path.clone())
        .collect();
    let hashes = entries::hash_worktree_contents_with_base(
        git,
        canonical_root,
        Some(git_common_dir),
        &paths_to_hash,
        &base_entries,
        OPERATION,
    )?;
    let mut files = Vec::with_capacity(inspected_files.len());
    for inspected in inspected_files {
        let status_file = &status.files[inspected.status_index];
        let mut path_previews = Vec::with_capacity(inspected.paths.len());
        for item in inspected.paths {
            let worktree = item.worktree_modes.map(|modes| FileEntrySnapshot {
                mode: modes.resolve(core_filemode).to_owned(),
                object_id: hashes
                    .get(&item.path)
                    .expect("batched hash must exist for inspected regular file")
                    .clone(),
            });
            path_previews.push(CommitPathPreview {
                path: item.path,
                action: item.action,
                staged: item.staged,
                worktree,
            });
        }
        let action = if status_file.original_path.is_some() {
            CommitFileAction::Renamed
        } else {
            match path_previews[0].action {
                CommitPathAction::Added => CommitFileAction::Added,
                CommitPathAction::Modified => CommitFileAction::Modified,
                CommitPathAction::Deleted => CommitFileAction::Deleted,
            }
        };
        files.push(CommitFilePreview {
            path: status_file.path.clone(),
            original_path: status_file.original_path.clone(),
            action,
            paths: path_previews,
        });
    }
    Ok(files)
}

fn select_status_files(
    status: &ParsedStatus,
    eligibilities: &[FileCommitEligibility],
    paths: &[String],
) -> Result<Vec<usize>, CoreError> {
    let mut status_by_path: HashMap<&str, usize> = HashMap::with_capacity(status.files.len());
    for (index, file) in status.files.iter().enumerate() {
        status_by_path.entry(file.path.as_str()).or_insert(index);
    }
    let mut seen = HashSet::with_capacity(paths.len());
    let mut selected = Vec::with_capacity(paths.len());
    for path in paths {
        if path.is_empty() {
            return Err(invalid_request(
                OPERATION,
                path,
                "未指定文件路径",
                "从当前文件列表中选择文件后重新生成预览",
            ));
        }
        if !seen.insert(path.as_str()) {
            return Err(invalid_request(
                OPERATION,
                path,
                "选择中包含重复路径",
                "移除重复路径后重新生成预览",
            ));
        }
        let Some(&position) = status_by_path.get(path.as_str()) else {
            let reason = validate_relative_path(path)
                .err()
                .unwrap_or("当前工作树状态中没有该文件");
            return Err(invalid_request(
                OPERATION,
                path,
                reason,
                "刷新文件列表后重新选择文件",
            ));
        };
        match eligibilities[position] {
            FileCommitEligibility::Allowed => {}
            FileCommitEligibility::Blocked(reason) => {
                return Err(invalid_request(
                    OPERATION,
                    path,
                    reason.message(),
                    "先处理该文件的状态或取消选择其他文件",
                ));
            }
        }
        if let Err(reason) = validate_relative_path(path) {
            return Err(invalid_request(
                OPERATION,
                path,
                reason,
                "刷新文件列表后重新选择文件",
            ));
        }
        selected.push(position);
    }
    Ok(selected)
}

fn head_binding(
    head: &ParsedHead,
    root: &Path,
    amend: bool,
) -> Result<(String, Option<String>, bool), CoreError> {
    match head {
        ParsedHead::Unborn { branch } => {
            if amend {
                return Err(invalid_request(
                    OPERATION,
                    branch.clone(),
                    "当前分支尚无提交，无法追加到上次提交",
                    "请先创建首次提交，或改用普通提交模式",
                ));
            }
            Ok((branch.clone(), None, false))
        }
        ParsedHead::Branch {
            name,
            commit,
            upstream,
        } => {
            let rewrite_published_warning = amend
                && upstream
                    .as_ref()
                    .and_then(|up| up.ahead_behind)
                    .is_some_and(|(ahead, _behind)| ahead == 0);
            Ok((
                name.clone(),
                Some(commit.clone()),
                rewrite_published_warning,
            ))
        }
        ParsedHead::Detached { .. } => Err(invalid_request(
            OPERATION,
            root.display().to_string(),
            "HEAD 直接指向提交而未指向分支，整个工作树当前只读",
            "先切换到本地分支后再选择文件提交",
        )),
    }
}

fn collect_endpoints(
    status: &ParsedStatus,
    selected: &[usize],
) -> Result<(Vec<String>, Vec<SelectedEndpoints>), CoreError> {
    let mut all = Vec::with_capacity(selected.len());
    let mut seen: HashSet<&str> = HashSet::with_capacity(selected.len());
    let mut plans = Vec::with_capacity(selected.len());
    for &status_index in selected {
        let file = &status.files[status_index];
        let endpoints: Vec<String> = match &file.original_path {
            Some(original) => {
                if original == &file.path {
                    return Err(invalid_request(
                        OPERATION,
                        &file.path,
                        "重命名旧路径与新路径相同",
                        "刷新文件列表后重新选择文件",
                    ));
                }
                if let Err(reason) = validate_relative_path(original) {
                    return Err(invalid_request(
                        OPERATION,
                        original,
                        reason,
                        "刷新文件列表后重新选择文件",
                    ));
                }
                vec![original.clone(), file.path.clone()]
            }
            None => vec![file.path.clone()],
        };
        for endpoint in &endpoints {
            let endpoint_ref = match &file.original_path {
                Some(original) if endpoint == original => original.as_str(),
                _ => file.path.as_str(),
            };
            if !seen.insert(endpoint_ref) {
                return Err(invalid_request(
                    OPERATION,
                    endpoint,
                    "所选路径在多个状态项中重叠，无法准确确定提交内容",
                    "取消重叠的选择或先在外部整理暂存内容",
                ));
            }
            all.push(endpoint.clone());
        }
        plans.push(SelectedEndpoints {
            status_index,
            endpoints,
        });
    }
    Ok((all, plans))
}

fn path_action(
    base_present: bool,
    expected_present: bool,
    path: &str,
) -> Result<CommitPathAction, CoreError> {
    match (base_present, expected_present) {
        (false, true) => Ok(CommitPathAction::Added),
        (true, true) => Ok(CommitPathAction::Modified),
        (true, false) => Ok(CommitPathAction::Deleted),
        (false, false) => Err(invalid_request(
            OPERATION,
            path,
            "该状态项在 HEAD 与工作区中均不存在，无法确定提交内容",
            "刷新文件列表后重新选择文件",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::status::ParsedFile;

    #[test]
    fn select_and_collect_endpoints_preserve_selection_order_and_indices() {
        let count = 200;
        let files: Vec<ParsedFile> = (0..count)
            .map(|i| ParsedFile {
                path: format!("src/file_{i:04}.rs"),
                original_path: if i % 10 == 0 {
                    Some(format!("src/old_{i:04}.rs"))
                } else {
                    None
                },
                submodule: false,
                state: ParsedFileState::Untracked,
            })
            .collect();
        let status = ParsedStatus {
            head: ParsedHead::Unborn {
                branch: "main".to_owned(),
            },
            files,
        };
        let eligibilities = vec![FileCommitEligibility::Allowed; count];
        let requested: Vec<String> = (0..count)
            .rev()
            .map(|i| format!("src/file_{i:04}.rs"))
            .collect();

        let selected = select_status_files(&status, &eligibilities, &requested).unwrap();
        assert_eq!(selected.len(), count);
        assert_eq!(selected[0], count - 1);
        assert_eq!(selected[count - 1], 0);

        let (all, plans) = collect_endpoints(&status, &selected).unwrap();
        assert_eq!(plans.len(), count);
        assert_eq!(plans[0].status_index, count - 1);
        assert_eq!(plans[count - 1].status_index, 0);
        assert_eq!(
            plans[count - 1].endpoints,
            vec!["src/old_0000.rs", "src/file_0000.rs"]
        );
        assert_eq!(all.len(), count + count / 10);
    }

    #[test]
    fn collect_endpoints_rejects_overlapping_rename_endpoint() {
        let status = ParsedStatus {
            head: ParsedHead::Unborn {
                branch: "main".to_owned(),
            },
            files: vec![
                ParsedFile {
                    path: "b.txt".to_owned(),
                    original_path: Some("a.txt".to_owned()),
                    submodule: false,
                    state: ParsedFileState::Untracked,
                },
                ParsedFile {
                    path: "a.txt".to_owned(),
                    original_path: None,
                    submodule: false,
                    state: ParsedFileState::Untracked,
                },
            ],
        };
        let err = collect_endpoints(&status, &[0, 1]).err().unwrap();
        assert!(err.reason().contains("重叠"));
    }
}
