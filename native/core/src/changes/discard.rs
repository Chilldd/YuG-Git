use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::git::commit as git_commit;
use crate::git::discard as git_discard;
use crate::git::entries;
use crate::git::operations::{self, ParsedOperation};
use crate::git::status::{self, ParsedCode, ParsedFile, ParsedFileState, ParsedHead};
use crate::git::{worktree, GitCli};
use crate::paths::{canonicalize_existing, path_is_within};

const OPERATION: &str = "撤销文件改动";

pub(crate) fn discard_file(git: &GitCli, root: &Path, path: &str) -> Result<String, CoreError> {
    worktree::validate_worktree_root(git, root, OPERATION)?;
    validate_request_path(path)?;

    let git_dir = worktree::resolve_git_dir_with_operation(git, root, OPERATION)?;
    if let Some(op) = operations::detect_operation(&git_dir) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OPERATION,
            path,
            format!("仓库正在进行{}操作，暂不允许单文件撤销", operation_name(op)),
            "请先完成或中止当前 Git 操作，再执行单文件撤销",
        ));
    }

    if let Some(lock_path) = git_commit::find_lock_file(git, root, OPERATION)? {
        return Err(git_discard::locked_for_discard(OPERATION, &lock_path));
    }

    let status = status::read_status_with_operation(git, root, OPERATION)?;
    let file = status
        .files
        .iter()
        .find(|item| item.path == path)
        .ok_or_else(|| invalid_request(path, "当前工作树状态中没有该文件"))?;

    validate_discardable(file)?;

    let renamed_original = if is_renamed(file) {
        match &file.original_path {
            Some(orig) if orig != &file.path => {
                validate_safe_file_path(orig)?;
                if status.files.iter().any(|item| item.path == *orig) {
                    return Err(CoreError::new(
                        ErrorKind::InvalidRequest,
                        OPERATION,
                        &file.path,
                        format!("原路径 {orig} 存在其他未提交改动，暂不允许直接撤销重命名"),
                        "请先处理原路径上的改动，再撤销该重命名文件",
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

    let mut check_paths = vec![file.path.clone()];
    if let Some(orig) = renamed_original {
        check_paths.push(orig.to_owned());
    }

    let head_entries = match head_commit {
        Some(commit) => entries::read_tree_entries(git, root, commit, &check_paths, OPERATION)?,
        None => Default::default(),
    };

    let target_in_head = head_entries.contains_key(&file.path);
    if target_in_head {
        git_discard::restore_from_head(git, root, &file.path, OPERATION)?;
    } else {
        if !matches!(file.state, ParsedFileState::Untracked) {
            git_discard::remove_from_index(git, root, &file.path, OPERATION)?;
        }
        safe_remove_worktree_file(root, &file.path)?;
    }

    if let Some(orig) = renamed_original {
        if head_entries.contains_key(orig) {
            git_discard::restore_from_head(git, root, orig, OPERATION)?;
        }
    }

    Ok(file.path.clone())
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
    if path.is_empty() {
        return Err(invalid_request(path, "未指定文件路径"));
    }
    if path.ends_with('/') {
        // 目录路径由后续状态校验给出更明确说明，先拦截明显穿越。
        if has_unsafe_segments(path.trim_end_matches('/')) {
            return Err(invalid_request(path, "文件路径无效，包含不允许的路径片段"));
        }
        return Ok(());
    }
    validate_safe_file_path(path)
}

fn validate_safe_file_path(path: &str) -> Result<(), CoreError> {
    if path.is_empty() || path.ends_with('/') || has_unsafe_segments(path) {
        return Err(invalid_request(path, "文件路径无效，包含不允许的路径片段"));
    }
    Ok(())
}

fn has_unsafe_segments(path: &str) -> bool {
    if path.is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
        || has_drive_prefix(path)
    {
        return true;
    }
    path.split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
}

fn has_drive_prefix(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn safe_remove_worktree_file(root: &Path, relative_path: &str) -> Result<(), CoreError> {
    validate_safe_file_path(relative_path)?;

    let canonical_root = canonicalize_existing(root).map_err(|error| {
        CoreError::new(
            ErrorKind::RepositoryUnavailable,
            OPERATION,
            root.display().to_string(),
            format!("无法解析工作树根目录：{error}"),
            "确认工作树目录存在且可访问后重试",
        )
    })?;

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

    let parent = target.parent().ok_or_else(|| {
        invalid_request(relative_path, "目标文件路径缺少父目录")
    })?;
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

fn operation_name(op: ParsedOperation) -> &'static str {
    match op {
        ParsedOperation::Merge => "合并 (Merge)",
        ParsedOperation::Rebase => "变基 (Rebase)",
        ParsedOperation::CherryPick => "挑选提交 (Cherry-pick)",
        ParsedOperation::Revert => "回退提交 (Revert)",
    }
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
