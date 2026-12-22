use std::fs;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::entries::GitFileEntry;
use crate::paths::{canonicalize_existing, path_is_within, validate_git_relative_path};

use super::errors::invalid_request;
use super::model::FileEntrySnapshot;

pub(crate) fn snapshot_from_git(entry: &GitFileEntry) -> FileEntrySnapshot {
    FileEntrySnapshot {
        mode: entry.mode.clone(),
        object_id: entry.object_id.clone(),
    }
}

pub(crate) fn validate_relative_path(path: &str) -> Result<(), &'static str> {
    validate_git_relative_path(path).map_err(|error| error.snapshot_reason())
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

/// 检查工作区文件元数据、符号链接与路径边界，返回普通文件的 Git 模式；文件不存在时返回 `Ok(None)`。
pub(crate) fn inspect_worktree_file(
    root: &Path,
    relative_path: &str,
    index_entry: Option<&FileEntrySnapshot>,
    core_filemode: bool,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    Ok(
        inspect_worktree_file_modes(root, relative_path, index_entry, operation)?
            .map(|modes| modes.resolve(core_filemode).to_owned()),
    )
}

/// 普通文件在 `core.filemode` 为 true/false 时的候选 Git 模式。预览阶段可据此延迟读取
/// `git config core.filemode`，仅在两者结果不同时才需要派生额外 Git 进程。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorktreeModes {
    filemode_true: String,
    filemode_false: String,
}

impl WorktreeModes {
    pub(crate) fn differs(&self) -> bool {
        self.filemode_true != self.filemode_false
    }

    pub(crate) fn resolve(&self, core_filemode: bool) -> &str {
        if core_filemode {
            &self.filemode_true
        } else {
            &self.filemode_false
        }
    }
}

pub(crate) fn inspect_worktree_file_modes(
    root: &Path,
    relative_path: &str,
    index_entry: Option<&FileEntrySnapshot>,
    operation: &'static str,
) -> Result<Option<WorktreeModes>, CoreError> {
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
    Ok(Some(WorktreeModes {
        filemode_true: worktree_mode(&metadata, index_entry, true),
        filemode_false: worktree_mode(&metadata, index_entry, false),
    }))
}

fn worktree_mode(
    _metadata: &fs::Metadata,
    index_entry: Option<&FileEntrySnapshot>,
    core_filemode: bool,
) -> String {
    #[cfg(unix)]
    {
        if core_filemode {
            use std::os::unix::fs::PermissionsExt;
            return if _metadata.permissions().mode() & 0o100 != 0 {
                "100755".to_owned()
            } else {
                "100644".to_owned()
            };
        }
    }
    let _ = core_filemode;
    match index_entry {
        Some(entry) if entry.mode == "100755" => "100755".to_owned(),
        _ => "100644".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(mode: &str) -> FileEntrySnapshot {
        FileEntrySnapshot {
            mode: mode.to_owned(),
            object_id: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391".to_owned(),
        }
    }

    #[test]
    fn worktree_mode_preserves_index_mode_when_core_filemode_is_false() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("script.sh");
        fs::write(&file, b"echo hi\n").expect("write file");
        let meta = fs::symlink_metadata(&file).expect("metadata");

        assert_eq!(worktree_mode(&meta, None, false), "100644");
        assert_eq!(worktree_mode(&meta, Some(&snapshot("100644")), false), "100644");
        assert_eq!(worktree_mode(&meta, Some(&snapshot("100755")), false), "100755");
    }

    #[cfg(unix)]
    #[test]
    fn worktree_mode_checks_owner_execute_bit_only_when_core_filemode_is_true() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("mode-check");
        fs::write(&file, b"data\n").expect("write file");

        fs::set_permissions(&file, fs::Permissions::from_mode(0o641)).expect("chmod 0641");
        let meta_0641 = fs::symlink_metadata(&file).expect("metadata 0641");
        assert_eq!(worktree_mode(&meta_0641, None, true), "100644");
        assert_eq!(
            worktree_mode(&meta_0641, Some(&snapshot("100755")), true),
            "100644"
        );

        fs::set_permissions(&file, fs::Permissions::from_mode(0o744)).expect("chmod 0744");
        let meta_0744 = fs::symlink_metadata(&file).expect("metadata 0744");
        assert_eq!(worktree_mode(&meta_0744, None, true), "100755");
        assert_eq!(
            worktree_mode(&meta_0744, Some(&snapshot("100644")), false),
            "100644"
        );
    }
}
