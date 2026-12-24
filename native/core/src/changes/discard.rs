use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::git::discard as git_discard;
use crate::git::entries;
use crate::git::status::{self, ParsedCode, ParsedFile, ParsedFileState, ParsedHead};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;
use crate::paths::{
    canonicalize_existing, path_is_within, validate_git_relative_path, GitRelativePathError,
};

const OPERATION: &str = "撤销文件改动";

pub(crate) fn discard_file(
    git: &GitCli,
    root: &Path,
    path: &str,
) -> Result<(String, WorktreeContext), CoreError> {
    let ctx = worktree::validate_write_preflight(
        git,
        root,
        OPERATION,
        path,
        "请先完成或中止当前 Git 操作，再执行单文件撤销",
        |_| validate_request_path(path),
    )?;

    let status = status::read_status_for_path(git, &ctx.root, path, OPERATION)?;
    let mut file = status
        .files
        .iter()
        .find(|item| item.path == path)
        .cloned()
        .ok_or_else(|| invalid_request(path, "当前工作树状态中没有该文件"))?;
    super::diff::reconcile_staged_rename(git, &ctx, &status.head, &mut file, false, OPERATION)?;

    validate_discardable(&file)?;

    let renamed_original = if is_renamed(&file) {
        match &file.original_path {
            Some(orig) if orig != &file.path => {
                validate_safe_file_path(orig)?;
                let orig_status = status::read_status_for_path(git, &ctx.root, orig, OPERATION)?;
                if has_overlapping_change_at_original(&orig_status.files, &file.path, orig) {
                    return Err(CoreError::new(
                        ErrorKind::InvalidRequest,
                        OPERATION,
                        &file.path,
                        format!("原路径 {orig} 存在其他未提交改动或内部未跟踪内容，暂不允许直接撤销重命名"),
                        "请先处理原路径及其内部路径上的内容，再撤销该重命名文件",
                    ));
                }
                Some(orig.as_str())
            }
            _ => None,
        }
    } else {
        None
    };

    let head_commit = match &status.head {
        ParsedHead::Unborn { .. } => None,
        ParsedHead::Branch { commit, .. } | ParsedHead::Detached { commit } => {
            Some(commit.as_str())
        }
    };

    let is_untracked = matches!(file.state, ParsedFileState::Untracked);

    let mut check_paths = Vec::new();
    if !is_untracked {
        check_paths.push(file.path.clone());
    }
    if let Some(orig) = renamed_original {
        check_paths.push(orig.to_owned());
    }

    let head_entries = match head_commit {
        Some(commit) if !check_paths.is_empty() => {
            entries::read_tree_entries(git, &ctx.root, commit, &check_paths, OPERATION)?
        }
        _ => Default::default(),
    };

    // 在任何 Git 写操作前先校验磁盘元数据与索引后代/祖先冲突，避免 restore/删除覆盖或清空无关路径。
    let canonical_root = &ctx.root;
    // 撤销非 HEAD 跟踪的目标文件时会先删除工作区目标路径，再恢复重命名的原路径。
    let removes_target_path = !head_entries.contains_key(&file.path);
    if is_untracked {
        preflight_worktree_path(canonical_root, &file.path, ExpectedDiskKind::File, None)?;
    } else if let Some(entry) = head_entries.get(&file.path) {
        preflight_overlapping_status(&status.files, &file.path, None)?;
        if index_lacks_path(&file) {
            preflight_index_conflict(git, canonical_root, &file.path, None)?;
        }
        preflight_worktree_path(
            canonical_root,
            &file.path,
            expected_restore_kind(entry),
            None,
        )?;
    } else {
        preflight_worktree_path(canonical_root, &file.path, ExpectedDiskKind::File, None)?;
    }
    if let Some(orig) = renamed_original {
        if let Some(entry) = head_entries.get(orig) {
            let planned_removed = removes_target_path.then_some(file.path.as_str());
            preflight_index_conflict(git, canonical_root, orig, planned_removed)?;
            preflight_worktree_path(
                canonical_root,
                orig,
                expected_restore_kind(entry),
                planned_removed,
            )?;
        }
    }

    if is_untracked {
        safe_remove_worktree_file(&ctx.root, &file.path)?;
    } else if head_entries.contains_key(&file.path) {
        git_discard::restore_from_head(git, &ctx.root, &file.path, OPERATION)?;
    } else {
        git_discard::remove_from_index(git, &ctx.root, &file.path, OPERATION)?;
        safe_remove_worktree_file(&ctx.root, &file.path)?;
    }

    if let Some(orig) = renamed_original {
        if head_entries.contains_key(orig) {
            git_discard::restore_from_head(git, &ctx.root, orig, OPERATION)?;
        }
    }

    Ok((file.path.clone(), ctx))
}

fn index_lacks_path(file: &ParsedFile) -> bool {
    matches!(
        file.state,
        ParsedFileState::Changed {
            index: ParsedCode::Deleted,
            ..
        }
    )
}

fn is_renamed(file: &ParsedFile) -> bool {
    matches!(
        file.state,
        ParsedFileState::Changed {
            index: ParsedCode::Renamed,
            ..
        } | ParsedFileState::Changed {
            worktree: ParsedCode::Renamed,
            ..
        }
    )
}

fn has_overlapping_change_at_original(
    orig_status_files: &[ParsedFile],
    renamed_path: &str,
    orig: &str,
) -> bool {
    orig_status_files.iter().any(|item| {
        if item.path == renamed_path {
            return false;
        }
        // 单路径查询 `orig` 时，重命名本身在索引中的删除会表现为 `D.`，不应视作冲突改动。
        if item.path == orig
            && matches!(
                item.state,
                ParsedFileState::Changed {
                    index: ParsedCode::Deleted,
                    worktree: ParsedCode::Unchanged,
                }
            )
        {
            return false;
        }
        git_paths_overlap(&item.path, orig)
    })
}

fn git_paths_overlap(left: &str, right: &str) -> bool {
    left.split('/')
        .zip(right.split('/'))
        .all(|(left_segment, right_segment)| path_component_eq(left_segment, right_segment))
}

fn git_paths_equal(left: &str, right: &str) -> bool {
    let mut left_segments = left.split('/');
    let mut right_segments = right.split('/');
    loop {
        match (left_segments.next(), right_segments.next()) {
            (Some(left_segment), Some(right_segment))
                if path_component_eq(left_segment, right_segment) => {}
            (None, None) => return true,
            _ => return false,
        }
    }
}

fn path_component_eq(left: &str, right: &str) -> bool {
    #[cfg(windows)]
    {
        left.to_lowercase() == right.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn validate_discardable(file: &ParsedFile) -> Result<(), CoreError> {
    if file.submodule {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OPERATION,
            &file.path,
            "暂不支持撤销子模块改动",
            "请在终端中手动处理子模块状态",
        ));
    }
    if file.path.ends_with('/') {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OPERATION,
            &file.path,
            "暂不支持撤销未跟踪目录或嵌套仓库",
            "请先核对目录内容后手动处理",
        ));
    }
    if matches!(file.state, ParsedFileState::Unmerged { .. }) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OPERATION,
            &file.path,
            "该文件存在未解决冲突，暂不允许单文件撤销",
            "请先解决冲突或中止当前 Git 操作",
        ));
    }
    validate_safe_file_path(&file.path)
}

fn validate_request_path(path: &str) -> Result<(), CoreError> {
    match validate_git_relative_path(path) {
        Ok(()) => Ok(()),
        Err(GitRelativePathError::Empty) => Err(invalid_request(path, "未指定文件路径")),
        Err(GitRelativePathError::TrailingSlash) => {
            // 目录路径由后续状态校验给出更明确说明，先拦截明显穿越。
            if validate_git_relative_path(path.trim_end_matches('/')).is_err() {
                return Err(invalid_request(path, "文件路径无效，包含不允许的路径片段"));
            }
            Ok(())
        }
        Err(_) => Err(invalid_request(path, "文件路径无效，包含不允许的路径片段")),
    }
}

fn validate_safe_file_path(path: &str) -> Result<(), CoreError> {
    if validate_git_relative_path(path).is_err() {
        return Err(invalid_request(path, "文件路径无效，包含不允许的路径片段"));
    }
    Ok(())
}

fn safe_remove_worktree_file(root: &Path, relative_path: &str) -> Result<(), CoreError> {
    validate_safe_file_path(relative_path)?;

    let canonical_root = canonicalize_worktree_root(root)?;

    let mut target = PathBuf::from(&canonical_root);
    for segment in relative_path.split('/') {
        target.push(segment);
    }

    let metadata = match fs::symlink_metadata(&target) {
        Ok(meta) => meta,
        Err(error) if error.kind() == IoErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                OPERATION,
                relative_path,
                format!("无法读取待删除文件信息：{error}"),
                "确认文件权限或是否被其他程序占用后重试",
            ));
        }
    };

    let parent = target
        .parent()
        .ok_or_else(|| invalid_request(relative_path, "目标文件路径缺少父目录"))?;
    let canonical_parent = canonicalize_existing(parent).map_err(|error| {
        CoreError::new(
            ErrorKind::GitCommandFailed,
            OPERATION,
            relative_path,
            format!("无法校验目标文件所在目录：{error}"),
            "确认目录可访问后重试",
        )
    })?;
    if !path_is_within(&canonical_root, &canonical_parent) {
        return Err(invalid_request(
            relative_path,
            "目标文件路径超出当前工作树范围，已拒绝删除",
        ));
    }

    let file_type = metadata.file_type();
    if file_type.is_dir() && !file_type.is_symlink() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OPERATION,
            relative_path,
            "目标路径是目录，不能按单个文件删除",
            "请先核对目录内容后手动处理",
        ));
    }

    if let Err(error) = fs::remove_file(&target) {
        if error.kind() != IoErrorKind::NotFound {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                OPERATION,
                relative_path,
                format!("删除工作区文件失败：{error}"),
                "确认文件未被其他程序占用且具有写入权限后重试",
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExpectedDiskKind {
    File,
    Directory,
}

fn expected_restore_kind(entry: &entries::GitFileEntry) -> ExpectedDiskKind {
    if entry.mode == "160000" {
        ExpectedDiskKind::Directory
    } else {
        ExpectedDiskKind::File
    }
}

fn canonicalize_worktree_root(root: &Path) -> Result<PathBuf, CoreError> {
    canonicalize_existing(root).map_err(|error| {
        CoreError::new(
            ErrorKind::RepositoryUnavailable,
            OPERATION,
            root.display().to_string(),
            format!("无法解析工作树根目录：{error}"),
            "确认工作树目录存在且可访问后重试",
        )
    })
}

fn preflight_overlapping_status(
    status_files: &[ParsedFile],
    target_path: &str,
    excluded_path: Option<&str>,
) -> Result<(), CoreError> {
    for item in status_files {
        if git_paths_equal(&item.path, target_path) {
            continue;
        }
        if excluded_path.is_some_and(|excluded| git_paths_equal(&item.path, excluded)) {
            continue;
        }
        if git_paths_overlap(&item.path, target_path) {
            return Err(disk_type_conflict(
                target_path,
                format!(
                    "路径 {} 与目标路径存在文件/目录冲突，暂不允许单文件撤销",
                    item.path
                ),
            ));
        }
    }
    Ok(())
}

fn preflight_index_conflict(
    git: &GitCli,
    canonical_root: &Path,
    target_path: &str,
    excluded_path: Option<&str>,
) -> Result<(), CoreError> {
    if let Some(conflict) = entries::find_conflicting_index_entry(
        git,
        canonical_root,
        target_path,
        excluded_path,
        OPERATION,
    )? {
        return Err(disk_type_conflict(
            target_path,
            format!(
                "暂存区存在与目标路径冲突的条目 {conflict}，已拒绝撤销以避免丢失未提交内容"
            ),
        ));
    }
    Ok(())
}

fn preflight_worktree_path(
    canonical_root: &Path,
    relative_path: &str,
    expected: ExpectedDiskKind,
    planned_removed_file: Option<&str>,
) -> Result<(), CoreError> {
    validate_safe_file_path(relative_path)?;
    let segments: Vec<&str> = relative_path.split('/').collect();
    let (file_name, ancestors) = segments
        .split_last()
        .ok_or_else(|| invalid_request(relative_path, "目标文件路径缺少文件名"))?;

    let mut current = PathBuf::from(canonical_root);
    for (index, segment) in ancestors.iter().enumerate() {
        current.push(segment);
        let ancestor_path = ancestors[..=index].join("/");
        if let Some(removed_file) = planned_removed_file {
            if git_paths_equal(&ancestor_path, removed_file) {
                // 该上级路径是本次撤销即将删除的目标文件，恢复原路径时 Git 会重新创建目录。
                return Ok(());
            }
        }
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                let file_type = metadata.file_type();
                if file_type.is_symlink() || !file_type.is_dir() {
                    return Err(disk_type_conflict(
                        relative_path,
                        format!(
                            "上级路径 {} 不是目录，与目标路径存在文件/目录类型冲突",
                            ancestor_path
                        ),
                    ));
                }
            }
            Err(error) if error.kind() == IoErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(metadata_read_error(relative_path, &error)),
        }
    }

    current.push(file_name);
    let metadata = match fs::symlink_metadata(&current) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == IoErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(metadata_read_error(relative_path, &error)),
    };
    let file_type = metadata.file_type();
    let is_real_directory = file_type.is_dir() && !file_type.is_symlink();
    match expected {
        ExpectedDiskKind::File => {
            if is_real_directory {
                return Err(disk_type_conflict(
                    relative_path,
                    "目标路径在磁盘上是目录，与 HEAD 中的文件路径类型冲突",
                ));
            }
        }
        ExpectedDiskKind::Directory => {
            if !is_real_directory {
                return Err(disk_type_conflict(
                    relative_path,
                    "目标路径在磁盘上不是目录，与 HEAD 中的目录路径类型冲突",
                ));
            }
        }
    }
    Ok(())
}

fn disk_type_conflict(relative_path: &str, reason: impl Into<String>) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        OPERATION,
        relative_path,
        reason,
        "请先核对磁盘上的文件与目录内容并手动处理后重试",
    )
}

fn metadata_read_error(relative_path: &str, error: &std::io::Error) -> CoreError {
    CoreError::new(
        ErrorKind::GitCommandFailed,
        OPERATION,
        relative_path,
        format!("无法读取目标路径的磁盘元数据：{error}"),
        "确认文件权限或是否被其他程序占用后重试",
    )
}

fn invalid_request(path: &str, reason: &str) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        OPERATION,
        path,
        reason,
        "刷新文件列表后重新选择文件",
    )
}
