use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::worktree::WorktreeContext;
use crate::git::worktree_manage::{self, ParsedWorktreeEntry};
use crate::git::GitCli;
use crate::paths::{
    canonicalize_existing, canonicalize_with_existing_ancestor, lexical_normalize, path_is_within,
    same_path,
};

use super::super::failure;
use super::{OP_CREATE, OP_REMOVE};

pub(super) fn resolve_and_validate_target_path(
    git: &GitCli,
    ctx: &WorktreeContext,
    raw_target: &str,
) -> Result<PathBuf, CoreError> {
    let raw = Path::new(raw_target);
    let absolute = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        ctx.root.join(raw)
    };

    let normalized_for_check = canonicalize_with_existing_ancestor(&absolute).map_err(|error| {
        invalid_request(
            OP_CREATE,
            raw_target,
            format!("无法解析目标目录路径：{error}"),
            "请确认父目录存在权限且不包含无效的符号链接后重新选择目标路径",
        )
    })?;

    if normalized_for_check.exists() {
        if !normalized_for_check.is_dir() {
            return Err(invalid_request(
                OP_CREATE,
                normalized_for_check.display().to_string(),
                "目标路径已存在且不是目录",
                "请选择一个新的空目录路径",
            ));
        }
        let mut dir_entries = fs::read_dir(&normalized_for_check).map_err(|error| {
            CoreError::new(
                ErrorKind::InvalidRequest,
                OP_CREATE,
                normalized_for_check.display().to_string(),
                format!("无法读取目标目录内容：{error}"),
                "确认目录权限后重新选择目标路径",
            )
        })?;
        if dir_entries.next().is_some() {
            return Err(invalid_request(
                OP_CREATE,
                normalized_for_check.display().to_string(),
                "目标目录已存在且非空",
                "请选择尚不存在的目录或空目录作为新工作树位置",
            ));
        }
    }

    if path_is_within(&ctx.git_common_dir, &normalized_for_check)
        || path_is_within(&ctx.git_dir, &normalized_for_check)
    {
        return Err(invalid_request(
            OP_CREATE,
            normalized_for_check.display().to_string(),
            "目标目录不能位于 Git 元数据目录（.git）内部",
            "请选择仓库元数据目录之外的目录",
        ));
    }

    let existing_worktrees = worktree_manage::list_worktrees(git, &ctx.root, OP_CREATE)?;
    for entry in existing_worktrees {
        let (wt_norm, _) = normalize_entry_path(&entry.path);
        if same_path(&wt_norm, &normalized_for_check)
            || path_is_within(&wt_norm, &normalized_for_check)
        {
            return Err(invalid_request(
                OP_CREATE,
                normalized_for_check.display().to_string(),
                format!(
                    "目标目录不能与现有工作树重合或位于其内部（{}）",
                    wt_norm.display()
                ),
                "请选择独立于现有工作树目录之外的位置（如父目录同级文件夹）",
            ));
        }
    }

    Ok(normalized_for_check)
}

pub(super) fn classify_remove_failure(
    ctx: &WorktreeContext,
    target_path: &Path,
    force: bool,
    output: &crate::git::CommandOutput,
) -> CoreError {
    if let Some(error) = failure::context_lock_error(ctx, OP_REMOVE, output) {
        return error;
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let target = target_path.display().to_string();

    if lower.contains("locked") {
        return CoreError::new(
            ErrorKind::WorktreeLocked,
            OP_REMOVE,
            target,
            "目标工作树处于锁定状态，拒绝移除",
            "如确认不再需要，请先在终端执行 git worktree unlock 解锁后再清理",
        )
        .with_stderr(&output.stderr);
    }

    if !force
        && (lower.contains("contains modified or untracked files")
            || lower.contains("use --force")
            || lower.contains("not clean"))
    {
        return CoreError::new(
            ErrorKind::WorktreeDirty,
            OP_REMOVE,
            target,
            "目标工作树存在未提交改动或未跟踪文件，已阻止普通清理",
            "请先提交或清理改动；如确认放弃这些改动，可在二次确认后强制移除",
        )
        .with_stderr(&output.stderr);
    }

    failure::command_failure_error(
        output,
        OP_REMOVE,
        target,
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
}

pub(super) fn try_safe_delete_worktree_branch(
    git: &GitCli,
    ctx: &WorktreeContext,
    target: &ParsedWorktreeEntry,
    main_branch: Option<&str>,
    current_branch: Option<&str>,
) -> (Option<String>, Option<String>) {
    let Some(branch) = target.branch.as_deref() else {
        return (None, None);
    };
    if main_branch == Some(branch) || current_branch == Some(branch) {
        return (
            None,
            Some(format!(
                "分支 {branch} 正被主工作树或当前工作树使用，已跳过删除"
            )),
        );
    }

    let base_branch = main_branch.or(current_branch);
    let force_after_merge_check = if let Some(base_branch) = base_branch {
        let branch_commit =
            match branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_REMOVE) {
                Ok(commit) => commit,
                Err(error) => {
                    return (
                        None,
                        Some(format!("尝试删除分支 {branch} 时出错：{}", error.reason())),
                    );
                }
            };
        let base_commit =
            match branches::resolve_local_branch_commit(git, &ctx.root, base_branch, OP_REMOVE) {
                Ok(commit) => commit,
                Err(error) => {
                    return (
                        None,
                        Some(format!("尝试删除分支 {branch} 时出错：{}", error.reason())),
                    );
                }
            };
        if let (Some(branch_oid), Some(base_oid)) = (branch_commit, base_commit) {
            match branches::is_ancestor(git, &ctx.root, &branch_oid, &base_oid, OP_REMOVE) {
                Ok(true) => true,
                Ok(false) => {
                    return (
                        None,
                        Some(format!("分支 {branch} 包含尚未合并的提交，已跳过安全删除")),
                    );
                }
                Err(error) => {
                    return (
                        None,
                        Some(format!("尝试删除分支 {branch} 时出错：{}", error.reason())),
                    );
                }
            }
        } else {
            false
        }
    } else {
        false
    };

    match branches::run_delete(git, &ctx.root, branch, force_after_merge_check, OP_REMOVE) {
        Ok(output) if output.success => (Some(branch.to_owned()), None),
        Ok(output) => {
            let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
            let reason = if lower.contains("not fully merged") {
                format!("分支 {branch} 包含尚未合并的提交，已跳过安全删除")
            } else {
                format!("未能安全删除分支 {branch}（{}）", output.exit_description())
            };
            (None, Some(reason))
        }
        Err(error) => (
            None,
            Some(format!("尝试删除分支 {branch} 时出错：{}", error.reason())),
        ),
    }
}

pub(super) fn normalize_entry_path(raw: &str) -> (PathBuf, bool) {
    let path = Path::new(raw);
    if path.exists() {
        match canonicalize_existing(path) {
            Ok(canonical) => (canonical, true),
            Err(_) => (lexical_normalize(path), true),
        }
    } else {
        (lexical_normalize(path), false)
    }
}

pub(super) fn invalid_request(
    operation: &'static str,
    target: impl Into<String>,
    reason: impl Into<String>,
    next_step: impl Into<String>,
) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        target,
        reason,
        next_step,
    )
}
