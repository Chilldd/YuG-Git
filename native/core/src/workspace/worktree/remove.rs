use std::collections::HashSet;
use std::path::PathBuf;

use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::status::{self, ParsedHead};
use crate::git::worktree::{self as git_worktree, WorktreeContext};
use crate::git::worktree_manage;
use crate::git::GitCli;
use crate::paths::{lexical_normalize, same_path};

use super::support::{
    classify_remove_failure, invalid_request, normalize_entry_path, try_safe_delete_worktree_branch,
};
use super::{LinkedWorktree, RemoveWorktreeRequest, OP_CREATE, OP_LIST, OP_REMOVE};

pub(crate) struct PendingWorktreeRemoval {
    pub path: String,
    pub removed_branch: Option<String>,
    pub branch_delete_skipped_reason: Option<String>,
    pub pruned: bool,
    pub cleanup_paths: Vec<PathBuf>,
}

pub(crate) fn remove_worktree(
    git: &GitCli,
    ctx: &WorktreeContext,
    request: RemoveWorktreeRequest,
) -> Result<PendingWorktreeRemoval, CoreError> {
    let raw_path = request.path.trim();
    if raw_path.is_empty() {
        return Err(invalid_request(
            OP_REMOVE,
            &request.path,
            "未指定要移除的工作树路径",
            "请在工作树列表中选择目标工作树后重试",
        ));
    }

    let (requested_norm, _) = normalize_entry_path(raw_path);
    let entries = worktree_manage::list_worktrees(git, &ctx.root, OP_REMOVE)?;
    let current_norm = lexical_normalize(&ctx.root);

    let target = entries
        .iter()
        .find(|entry| {
            let (entry_norm, _) = normalize_entry_path(&entry.path);
            same_path(&entry_norm, &requested_norm)
        })
        .ok_or_else(|| {
            invalid_request(
                OP_REMOVE,
                raw_path,
                "工作树列表中不存在指定的工作树",
                "请刷新工作树列表后重新选择",
            )
        })?;

    let (target_norm, target_exists) = normalize_entry_path(&target.path);
    let is_current = if target_exists {
        same_path(&target_norm, &ctx.root)
    } else {
        same_path(&target_norm, &current_norm)
    };

    if target.is_main {
        return Err(invalid_request(
            OP_REMOVE,
            target_norm.display().to_string(),
            "不能移除仓库的主工作树",
            "仅支持移除关联工作树（linked worktree）",
        ));
    }
    if is_current {
        return Err(invalid_request(
            OP_REMOVE,
            target_norm.display().to_string(),
            "不能移除当前正在使用的工作树",
            "请先切换到主工作树或其他工作树后再执行清理",
        ));
    }
    if target.locked {
        let reason = match &target.lock_reason {
            Some(lock_reason) => format!("目标工作树已锁定（{lock_reason}），拒绝移除"),
            None => "目标工作树已锁定，拒绝移除".to_owned(),
        };
        return Err(CoreError::new(
            ErrorKind::WorktreeLocked,
            OP_REMOVE,
            target_norm.display().to_string(),
            reason,
            "如确认不再需要该工作树，请先在终端执行 git worktree unlock 解锁后再清理",
        ));
    }

    let main_branch = entries
        .iter()
        .find(|entry| entry.is_main)
        .and_then(|entry| entry.branch.clone());
    let current_branch = entries
        .iter()
        .find(|entry| {
            let (entry_norm, exists) = normalize_entry_path(&entry.path);
            if exists {
                same_path(&entry_norm, &ctx.root)
            } else {
                same_path(&entry_norm, &current_norm)
            }
        })
        .and_then(|entry| entry.branch.clone());

    git_worktree::validate_write_preflight_with_context(
        git,
        ctx,
        OP_REMOVE,
        target_norm.display().to_string(),
        "请先完成或中止当前 Git 操作后再试",
        |_| Ok(()),
    )?;

    let (pruned, cleanup_paths) = if target.prunable {
        // 收集所有将被 prune 清理的缺失且未锁定工作树路径，用于同步清理本地设置。
        let prunable_paths: Vec<PathBuf> = entries
            .iter()
            .filter(|entry| entry.prunable && !entry.locked)
            .map(|entry| normalize_entry_path(&entry.path).0)
            .collect();
        let output = worktree_manage::run_worktree_prune(git, &ctx.root, OP_REMOVE)?;
        if !output.success {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                OP_REMOVE,
                target_norm.display().to_string(),
                format!("清理缺失工作树记录失败（{}）", output.exit_description()),
                "展开诊断输出查看 Git 原始错误后重试",
            )
            .with_stderr(&output.stderr));
        }
        (true, prunable_paths)
    } else {
        if let Some(target_git_dir) =
            worktree_manage::resolve_worktree_git_dir(git, &target_norm, OP_REMOVE)
        {
            if let Some(lock_path) = git_worktree::find_lock_file_in_git_dir(&target_git_dir) {
                return Err(git_worktree::locked_error(OP_REMOVE, &lock_path));
            }
        }
        let target_str = target_norm.to_string_lossy().into_owned();
        let output = worktree_manage::run_worktree_remove(
            git,
            &ctx.root,
            &target_str,
            request.force,
            OP_REMOVE,
        )?;
        if !output.success {
            return Err(classify_remove_failure(
                ctx,
                &target_norm,
                request.force,
                &output,
            ));
        }
        (false, vec![target_norm.clone()])
    };

    let (removed_branch, branch_delete_skipped_reason) = if request.delete_branch {
        try_safe_delete_worktree_branch(
            git,
            ctx,
            target,
            main_branch.as_deref(),
            current_branch.as_deref(),
        )
    } else {
        (None, None)
    };

    Ok(PendingWorktreeRemoval {
        path: target_norm.to_string_lossy().into_owned(),
        removed_branch,
        branch_delete_skipped_reason,
        pruned,
        cleanup_paths,
    })
}

pub(super) fn merged_base_branch(items: &[LinkedWorktree]) -> Option<String> {
    items
        .iter()
        .find(|item| item.is_main)
        .and_then(|item| item.branch.as_deref())
        .or_else(|| {
            items
                .iter()
                .find(|item| item.is_current)
                .and_then(|item| item.branch.as_deref())
        })
        .map(str::to_owned)
}

pub(super) fn load_merged_branches(
    git: &GitCli,
    ctx: &WorktreeContext,
    base_branch: &str,
) -> Result<Option<(String, HashSet<String>)>, CoreError> {
    let Some(base_commit) =
        branches::resolve_local_branch_commit_in_context(git, ctx, base_branch, OP_LIST)?
    else {
        return Ok(None);
    };
    let merged = worktree_manage::list_merged_branches(git, &ctx.root, base_branch, OP_LIST)?;
    Ok(Some((base_commit, merged)))
}

pub(super) fn apply_merged_flags(
    items: &mut [LinkedWorktree],
    base_commit: Option<&str>,
    merged: Option<&HashSet<String>>,
) {
    let (Some(base_commit), Some(merged)) = (base_commit, merged) else {
        return;
    };
    for item in items.iter_mut() {
        if item.is_main || item.is_current || item.branch.is_none() || item.dirty != Some(false) {
            continue;
        }
        let branch_name = item.branch.as_deref().unwrap_or_default();
        let is_merged =
            merged.contains(branch_name) && item.head_commit.as_deref() != Some(base_commit);
        item.merged_into_base = Some(is_merged);
    }
}

pub(crate) fn resolve_base_ref(
    git: &GitCli,
    ctx: &WorktreeContext,
    requested: &str,
) -> Result<String, CoreError> {
    if requested.is_empty() {
        let status = status::read_status_for_preflight(git, &ctx.root, OP_CREATE)?;
        return match status.head {
            ParsedHead::Branch { name, .. } => Ok(name),
            ParsedHead::Detached { commit } => Ok(commit),
            ParsedHead::Unborn { branch } => Err(invalid_request(
                OP_CREATE,
                branch,
                "当前分支尚无提交，无法基于空仓库创建工作树",
                "请先创建首次提交后再新建工作树",
            )),
        };
    }

    if worktree_manage::resolve_commit_oid(git, &ctx.root, requested, OP_CREATE)?.is_none() {
        return Err(invalid_request(
            OP_CREATE,
            requested,
            format!("基引用“{requested}”不存在或不是有效提交"),
            "请选择已有分支或有效提交作为工作树起点",
        ));
    }
    Ok(requested.to_owned())
}
