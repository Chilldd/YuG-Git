use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::worktree::{self as git_worktree, WorktreeContext};
use crate::git::worktree_manage;
use crate::git::GitCli;
use crate::paths::{canonicalize_existing, lexical_normalize, same_path};
use crate::settings::RepositoryId;

use super::failure;

mod remove;
mod support;

use remove::{apply_merged_flags, load_merged_branches, merged_base_branch};
pub(crate) use remove::{remove_worktree, resolve_base_ref};
use support::{invalid_request, normalize_entry_path, resolve_and_validate_target_path};

const OP_LIST: &str = "读取工作树列表";
const OP_CREATE: &str = "新建工作树";
const OP_REMOVE: &str = "移除工作树";

/// 同一仓库关联的单个工作树信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedWorktree {
    pub path: String,
    pub is_main: bool,
    pub is_current: bool,
    pub head_commit: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub locked: bool,
    pub lock_reason: Option<String>,
    pub prunable: bool,
    pub prunable_reason: Option<String>,
    pub dirty: Option<bool>,
    pub merged_into_base: Option<bool>,
}

/// 新建关联工作树的请求参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateWorktreeRequest {
    pub branch_name: String,
    pub base_ref: String,
    pub target_path: String,
}

/// 移除或清理关联工作树的请求参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoveWorktreeRequest {
    pub path: String,
    pub force: bool,
    pub delete_branch: bool,
}

/// 移除或清理工作树后的结果，包含已同步从本地设置移除的仓库 ID 列表。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoveWorktreeResult {
    pub path: String,
    pub removed_branch: Option<String>,
    pub branch_delete_skipped_reason: Option<String>,
    pub pruned: bool,
    pub removed_repository_ids: Vec<RepositoryId>,
}

pub(crate) fn list_worktrees(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> Result<Vec<LinkedWorktree>, CoreError> {
    let entries = worktree_manage::list_worktrees(git, &ctx.root, OP_LIST)?;
    let mut items = Vec::with_capacity(entries.len());
    let mut probe_paths = Vec::with_capacity(entries.len());

    let current_norm = lexical_normalize(&ctx.root);
    for entry in entries {
        let (norm_path, exists) = normalize_entry_path(&entry.path);
        let is_current = if exists {
            same_path(&norm_path, &ctx.root)
        } else {
            same_path(&norm_path, &current_norm)
        };
        let probe_path = if !entry.prunable && exists {
            Some(norm_path.clone())
        } else {
            None
        };

        items.push(LinkedWorktree {
            path: norm_path.to_string_lossy().into_owned(),
            is_main: entry.is_main,
            is_current,
            head_commit: entry.head_commit,
            branch: entry.branch,
            detached: entry.detached,
            locked: entry.locked,
            lock_reason: entry.lock_reason,
            prunable: entry.prunable,
            prunable_reason: entry.prunable_reason,
            dirty: None,
            merged_into_base: None,
        });
        probe_paths.push(probe_path);
    }

    let base_branch = merged_base_branch(&items);
    let has_merge_candidates = items
        .iter()
        .any(|item| !item.is_main && !item.is_current && item.branch.is_some() && !item.prunable);
    let probe_indices: Vec<usize> = probe_paths
        .iter()
        .enumerate()
        .filter_map(|(index, path)| path.as_ref().map(|_| index))
        .collect();
    let cursor = AtomicUsize::new(0);

    let (dirty_results, merged_result) = std::thread::scope(|scope| {
        let merged_handle = if has_merge_candidates {
            base_branch
                .as_deref()
                .map(|branch| scope.spawn(move || load_merged_branches(git, ctx, branch)))
        } else {
            None
        };
        let mut dirty_results: Vec<Option<bool>> = vec![None; probe_paths.len()];
        if !probe_indices.is_empty() {
            let worker_count = std::thread::available_parallelism()
                .map(usize::from)
                .unwrap_or(4)
                .clamp(2, 8)
                .min(probe_indices.len());
            let handles: Vec<_> = (0..worker_count)
                .map(|_| {
                    let cursor = &cursor;
                    let probe_indices = &probe_indices;
                    let probe_paths = &probe_paths;
                    scope.spawn(move || {
                        let mut local = Vec::new();
                        loop {
                            let slot = cursor.fetch_add(1, Ordering::Relaxed);
                            if slot >= probe_indices.len() {
                                break;
                            }
                            let index = probe_indices[slot];
                            let path = probe_paths[index]
                                .as_deref()
                                .expect("probe target path must exist");
                            local.push((
                                index,
                                worktree_manage::probe_worktree_dirty(git, path, OP_LIST).ok(),
                            ));
                        }
                        local
                    })
                })
                .collect();
            for handle in handles {
                let local = match handle.join() {
                    Ok(local) => local,
                    Err(payload) => std::panic::resume_unwind(payload),
                };
                for (index, dirty) in local {
                    dirty_results[index] = dirty;
                }
            }
        }
        let merged_result = match merged_handle {
            Some(handle) => match handle.join() {
                Ok(result) => result,
                Err(payload) => std::panic::resume_unwind(payload),
            },
            None => Ok(None),
        };
        (dirty_results, merged_result)
    });
    let merged_result = merged_result?;
    for (item, dirty) in items.iter_mut().zip(dirty_results) {
        item.dirty = dirty;
    }
    if let Some((base_commit, merged)) = merged_result {
        apply_merged_flags(&mut items, Some(base_commit.as_str()), Some(&merged));
    }
    Ok(items)
}

/// 从工作树根目录解析上下文并读取关联工作树列表，供服务门面复用。
pub(crate) fn list_worktrees_for_root(
    git: &GitCli,
    root: &Path,
) -> Result<Vec<LinkedWorktree>, CoreError> {
    let ctx = git_worktree::validate_and_resolve_paths(git, root, OP_LIST)?;
    list_worktrees(git, &ctx)
}

pub(crate) fn create_worktree(
    git: &GitCli,
    ctx: &WorktreeContext,
    request: CreateWorktreeRequest,
) -> Result<LinkedWorktree, CoreError> {
    let branch_name = request.branch_name.trim();
    if branch_name.is_empty() {
        return Err(invalid_request(
            OP_CREATE,
            &request.branch_name,
            "新分支名称不能为空",
            "请输入有效的分支名称",
        ));
    }
    if branch_name != request.branch_name {
        return Err(invalid_request(
            OP_CREATE,
            &request.branch_name,
            "分支名称不能包含前后空白字符",
            "请去掉首尾空格后重试",
        ));
    }

    let raw_target = request.target_path.trim();
    if raw_target.is_empty() {
        return Err(invalid_request(
            OP_CREATE,
            &request.target_path,
            "目标目录路径不能为空",
            "请指定一个不存在或为空的目标目录路径",
        ));
    }

    git_worktree::validate_write_preflight_with_context(
        git,
        ctx,
        OP_CREATE,
        ctx.root.display().to_string(),
        "请先完成或中止当前 Git 操作后再试",
        |_| Ok(()),
    )?;

    let base_ref = resolve_base_ref(git, ctx, request.base_ref.trim())?;

    if !branches::check_branch_name(git, &ctx.root, branch_name, OP_CREATE)? {
        return Err(invalid_request(
            OP_CREATE,
            branch_name,
            format!("分支名称“{branch_name}”不符合 Git 命名规则"),
            "请更换合法的分支名称（不能包含空格、连续点号或以连字符开头）",
        ));
    }
    if branches::resolve_local_branch_commit(git, &ctx.root, branch_name, OP_CREATE)?.is_some() {
        return Err(invalid_request(
            OP_CREATE,
            branch_name,
            format!("本地分支 {branch_name} 已存在"),
            "请更换其他新分支名称",
        ));
    }

    let target_path = resolve_and_validate_target_path(git, ctx, raw_target)?;
    let target_str = target_path.to_string_lossy().into_owned();

    let output = worktree_manage::run_worktree_add(
        git,
        &ctx.root,
        branch_name,
        &target_str,
        &base_ref,
        OP_CREATE,
    )?;
    if !output.success {
        if let Some(lock_path) = git_worktree::find_lock_file_in_context(ctx) {
            return Err(
                git_worktree::locked_error(OP_CREATE, &lock_path).with_stderr(&output.stderr)
            );
        }
        return Err(failure::command_failure_error(
            &output,
            OP_CREATE,
            target_str,
            "展开诊断输出查看 Git 原始错误并处理后重试",
        ));
    }

    let created_norm = canonicalize_existing(&target_path).unwrap_or(target_path);
    let current_norm = lexical_normalize(&ctx.root);
    let entries = worktree_manage::list_worktrees(git, &ctx.root, OP_CREATE)?;
    let base_branch = entries
        .iter()
        .find(|entry| entry.is_main)
        .and_then(|entry| entry.branch.clone())
        .or_else(|| {
            entries
                .iter()
                .find(|entry| {
                    let (norm_path, exists) = normalize_entry_path(&entry.path);
                    if exists {
                        same_path(&norm_path, &ctx.root)
                    } else {
                        same_path(&norm_path, &current_norm)
                    }
                })
                .and_then(|entry| entry.branch.clone())
        });
    let entry = entries
        .into_iter()
        .find(|entry| {
            let (norm_path, _) = normalize_entry_path(&entry.path);
            same_path(&norm_path, &created_norm)
        })
        .ok_or_else(|| {
            CoreError::new(
                ErrorKind::InvalidGitOutput,
                OP_CREATE,
                created_norm.display().to_string(),
                "工作树已创建但未能在工作树列表中定位到对应条目",
                "请刷新工作树列表确认结果",
            )
        })?;
    let (norm_path, exists) = normalize_entry_path(&entry.path);
    let is_current = if exists {
        same_path(&norm_path, &ctx.root)
    } else {
        same_path(&norm_path, &current_norm)
    };
    let dirty = if !entry.prunable && exists {
        worktree_manage::probe_worktree_dirty(git, &norm_path, OP_CREATE).ok()
    } else {
        None
    };
    let mut item = LinkedWorktree {
        path: norm_path.to_string_lossy().into_owned(),
        is_main: entry.is_main,
        is_current,
        head_commit: entry.head_commit,
        branch: entry.branch,
        detached: entry.detached,
        locked: entry.locked,
        lock_reason: entry.lock_reason,
        prunable: entry.prunable,
        prunable_reason: entry.prunable_reason,
        dirty,
        merged_into_base: None,
    };
    if let Some(base_branch) = base_branch.as_deref() {
        let merged_info = load_merged_branches(git, ctx, base_branch)?;
        let (base_commit, merged) = match &merged_info {
            Some((base_commit, merged)) => (Some(base_commit.as_str()), Some(merged)),
            None => (None, None),
        };
        apply_merged_flags(std::slice::from_mut(&mut item), base_commit, merged);
    }
    Ok(item)
}
