use std::fs;
use std::path::{Component, Path};

use crate::error::{CoreError, ErrorKind};
use crate::git::entries::{self, GitFileEntry};
use crate::git::GitCli;
use crate::paths::{canonicalize_existing, path_is_within};

use super::errors::invalid_request;
use super::model::FileEntrySnapshot;

pub(crate) fn snapshot_from_git(entry: &GitFileEntry) -> FileEntrySnapshot {
    FileEntrySnapshot {
        mode: entry.mode.clone(),
        object_id: entry.object_id.clone(),
    }
}

pub(crate) fn validate_relative_path(path: &str) -> Result<(), &'static str> {
    if path.is_empty() {
        return Err("未指定文件路径");
    }
    if path.contains('\0') {
        return Err("文件路径包含 NUL 字符");
    }
    if path.ends_with('/') {
        return Err("路径是目录或不是普通文件");
    }
    let parsed = Path::new(path);
    if parsed.is_absolute() {
        return Err("路径不是工作树相对路径");
    }
    if parsed
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("路径包含越界或非法的目录部分");
    }
    Ok(())
}

pub(crate) fn ensure_regular_snapshot(
    snapshot: &FileEntrySnapshot,
    path: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    if matches!(snapshot.mode.as_str(), "100644" | "100755") {
        return Ok(());
    }
    Err(invalid_request(
        operation,
        path,
        format!("暂存条目模式 {} 不是普通文件，本期只读", snapshot.mode),
        "先在其他 Git 工具中处理该特殊条目，或取消选择",
    ))
}

pub(crate) fn read_worktree_entry(
    git: &GitCli,
    root: &Path,
    relative_path: &str,
    index_entry: Option<&FileEntrySnapshot>,
    operation: &'static str,
) -> Result<Option<FileEntrySnapshot>, CoreError> {
    let full_path = root.join(relative_path);
    let metadata = match fs::symlink_metadata(&full_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                operation,
                relative_path,
                format!("无法读取工作区文件 {}：{error}", full_path.display()),
                "确认文件存在且有读取权限后重新生成预览",
            ));
        }
    };
    if metadata.file_type().is_symlink() || !metadata.file_type().is_file() {
        return Err(invalid_request(
            operation,
            relative_path,
            "只支持普通文件，符号链接、目录或其他特殊类型本期只读",
            "在其他 Git 工具中处理该特殊路径，或取消选择",
        ));
    }
    let canonical = canonicalize_existing(&full_path).map_err(|error| {
        CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            relative_path,
            format!("无法解析工作区文件路径 {}：{error}", full_path.display()),
            "确认文件可访问后重新生成预览",
        )
    })?;
    if !path_is_within(root, &canonical) {
        return Err(invalid_request(
            operation,
            relative_path,
            "路径解析后位于工作树根目录之外",
            "移除指向工作树外部的符号链接或取消选择",
        ));
    }
    let object_id = entries::hash_worktree_content(git, root, relative_path, operation)?;
    Ok(Some(FileEntrySnapshot {
        mode: worktree_mode(&metadata, index_entry),
        object_id,
    }))
}

fn worktree_mode(_metadata: &fs::Metadata, _index_entry: Option<&FileEntrySnapshot>) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if _metadata.permissions().mode() & 0o111 != 0 {
            "100755".to_owned()
        } else {
            "100644".to_owned()
        }
    }
    #[cfg(not(unix))]
    {
        match _index_entry {
            Some(entry) if entry.mode == "100755" => "100755".to_owned(),
            _ => "100644".to_owned(),
        }
    }
}
