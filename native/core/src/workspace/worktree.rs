use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::commit as git_commit;
use crate::git::status::{self, ParsedHead};
use crate::git::worktree::WorktreeContext;
use crate::git::worktree_manage::{self, ParsedWorktreeEntry};
use crate::git::GitCli;
use crate::paths::{canonicalize_existing, lexical_normalize, path_is_within, same_path};
use crate::settings::{RepositoryId, SettingsStore};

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

    let current_norm = lexical_normalize(&ctx.root);
    for entry in entries {
        let (norm_path, exists) = normalize_entry_path(&entry.path);
        let is_current = if exists {
            same_path(&norm_path, &ctx.root)
        } else {
            same_path(&norm_path, &current_norm)
        };
        let dirty = if !entry.prunable && exists {
            match worktree_manage::probe_worktree_dirty(git, &norm_path, OP_LIST) {
                Ok(is_dirty) => Some(is_dirty),
                Err(error) if error.kind() == ErrorKind::RepositoryUnavailable => None,
                Err(error) => return Err(error),
            }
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
            dirty,
            merged_into_base: None,
        });
    }

    populate_merged_flags(git, ctx, &mut items)?;
    Ok(items)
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

    if let Some(lock_path) = git_commit::find_lock_file_in_context(ctx) {
        return Err(git_commit::locked_error(OP_CREATE, &ctx.root, &lock_path));
    }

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
        if let Some(lock_path) = git_commit::find_lock_file_in_context(ctx) {
            return Err(git_commit::locked_error(OP_CREATE, &ctx.root, &lock_path)
                .with_stderr(&output.stderr));
        }
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_CREATE,
            target_str,
            format!("新建工作树失败（{}）", output.exit_description()),
            "展开诊断输出查看 Git 原始错误并处理后重试",
        )
        .with_stderr(&output.stderr));
    }

    let created_norm = canonicalize_existing(&target_path).unwrap_or(target_path);
    let list = list_worktrees(git, ctx)?;
    list.into_iter()
        .find(|item| same_path(Path::new(&item.path), &created_norm))
        .ok_or_else(|| {
            CoreError::new(
                ErrorKind::InvalidGitOutput,
                OP_CREATE,
                created_norm.display().to_string(),
                "工作树已创建但未能在工作树列表中定位到对应条目",
                "请刷新工作树列表确认结果",
            )
        })
}

pub(crate) fn remove_worktree(
    git: &GitCli,
    ctx: &WorktreeContext,
    settings: &mut SettingsStore,
    request: RemoveWorktreeRequest,
) -> Result<RemoveWorktreeResult, CoreError> {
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

    if let Some(lock_path) = git_commit::find_lock_file_in_context(ctx) {
        return Err(git_commit::locked_error(OP_REMOVE, &ctx.root, &lock_path));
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
            if let Some(lock_path) = git_commit::find_lock_file_in_git_dir(&target_git_dir) {
                return Err(git_commit::locked_error(
                    OP_REMOVE,
                    &target_norm,
                    &lock_path,
                ));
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

    let removed_repository_ids = settings.remove_repositories_by_paths(&cleanup_paths)?;

    Ok(RemoveWorktreeResult {
        path: target_norm.to_string_lossy().into_owned(),
        removed_branch,
        branch_delete_skipped_reason,
        pruned,
        removed_repository_ids,
    })
}

fn populate_merged_flags(
    git: &GitCli,
    ctx: &WorktreeContext,
    items: &mut [LinkedWorktree],
) -> Result<(), CoreError> {
    let base_branch = items
        .iter()
        .find(|item| item.is_main)
        .and_then(|item| item.branch.as_deref())
        .or_else(|| {
            items
                .iter()
                .find(|item| item.is_current)
                .and_then(|item| item.branch.as_deref())
        })
        .map(str::to_owned);

    let Some(base_branch) = base_branch else {
        return Ok(());
    };
    let Some(base_commit) =
        branches::resolve_local_branch_commit(git, &ctx.root, &base_branch, OP_LIST)?
    else {
        return Ok(());
    };

    let merged: HashSet<String> =
        worktree_manage::list_merged_branches(git, &ctx.root, &base_branch, OP_LIST)?;

    for item in items.iter_mut() {
        if item.is_main || item.is_current || item.branch.is_none() || item.dirty != Some(false) {
            continue;
        }
        let branch_name = item.branch.as_deref().unwrap_or_default();
        let is_merged = merged.contains(branch_name)
            && item.head_commit.as_deref() != Some(base_commit.as_str());
        item.merged_into_base = Some(is_merged);
    }

    Ok(())
}

fn resolve_base_ref(
    git: &GitCli,
    ctx: &WorktreeContext,
    requested: &str,
) -> Result<String, CoreError> {
    if requested.is_empty() {
        let status = status::read_status_with_operation(git, &ctx.root, OP_CREATE)?;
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

fn resolve_and_validate_target_path(
    git: &GitCli,
    ctx: &WorktreeContext,
    raw_target: &str,
) -> Result<PathBuf, CoreError> {
    let raw = Path::new(raw_target);
    let candidate = if raw.is_absolute() {
        lexical_normalize(raw)
    } else {
        lexical_normalize(&ctx.root.join(raw))
    };

    if candidate.exists() {
        if !candidate.is_dir() {
            return Err(invalid_request(
                OP_CREATE,
                candidate.display().to_string(),
                "目标路径已存在且不是目录",
                "请选择一个新的空目录路径",
            ));
        }
        let mut dir_entries = fs::read_dir(&candidate).map_err(|error| {
            CoreError::new(
                ErrorKind::InvalidRequest,
                OP_CREATE,
                candidate.display().to_string(),
                format!("无法读取目标目录内容：{error}"),
                "确认目录权限后重新选择目标路径",
            )
        })?;
        if dir_entries.next().is_some() {
            return Err(invalid_request(
                OP_CREATE,
                candidate.display().to_string(),
                "目标目录已存在且非空",
                "请选择尚不存在的目录或空目录作为新工作树位置",
            ));
        }
    }

    let normalized_for_check = if candidate.exists() {
        canonicalize_existing(&candidate).unwrap_or_else(|_| candidate.clone())
    } else {
        candidate.clone()
    };

    if path_is_within(&ctx.git_common_dir, &normalized_for_check) {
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

    Ok(candidate)
}

fn classify_remove_failure(
    ctx: &WorktreeContext,
    target_path: &Path,
    force: bool,
    output: &crate::git::CommandOutput,
) -> CoreError {
    if let Some(lock_path) = git_commit::find_lock_file_in_context(ctx) {
        return git_commit::locked_error(OP_REMOVE, &ctx.root, &lock_path)
            .with_stderr(&output.stderr);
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

    CoreError::new(
        ErrorKind::GitCommandFailed,
        OP_REMOVE,
        target,
        format!("移除工作树失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_stderr(&output.stderr)
}

fn try_safe_delete_worktree_branch(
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
    match branches::run_delete(git, &ctx.root, branch, false, OP_REMOVE) {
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

fn normalize_entry_path(raw: &str) -> (PathBuf, bool) {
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

fn invalid_request(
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
