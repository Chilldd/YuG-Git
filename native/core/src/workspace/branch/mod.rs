use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::status::{self, ParsedFileState, ParsedHead, ParsedStatus};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;

use super::model::{BranchOpRefresh, DeleteBranchResult, SwitchBranchResult};
use super::overview;
use super::write_locks::ActiveWriteGuard;

mod classify;
mod merge;
use classify::{classify_delete_failure, classify_switch_failure};
pub(crate) use merge::{abort_merge, merge_branch, update_and_merge_branch};

pub(super) const OP_SWITCH: &str = "切换分支";
pub(super) const OP_CREATE: &str = "新建分支";
pub(super) const OP_MERGE: &str = "合并分支";
pub(super) const OP_UPDATE_AND_MERGE: &str = "更新并合入分支";
pub(super) const OP_ABORT_MERGE: &str = "中止合并";
pub(super) const OP_DELETE: &str = "删除分支";

pub(crate) fn switch_branch(
    git: &GitCli,
    root: &Path,
    branch: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<SwitchBranchResult, CoreError> {
    if branch.trim().is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_SWITCH,
            branch,
            "未指定要切换的分支名称",
            "请选择一个本地分支后再切换",
        ));
    }
    let (ctx, status) = preflight(git, root, OP_SWITCH)?;
    if let ParsedHead::Branch { name, .. } = &status.head {
        if name == branch {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_SWITCH,
                branch,
                format!("当前已位于分支 {branch}，无需切换"),
                "请选择其他本地分支",
            ));
        }
    }

    if branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_SWITCH)?.is_none() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_SWITCH,
            branch,
            format!("本地分支 {branch} 不存在"),
            "请刷新分支列表后重新选择",
        ));
    }

    let output = branches::run_switch(git, &ctx.root, branch, OP_SWITCH)?;
    if !output.success {
        return Err(classify_switch_failure(&ctx, branch, OP_SWITCH, &output));
    }

    let refresh = refresh_overview(git, &ctx, write_guard);
    Ok(SwitchBranchResult {
        branch: branch.to_owned(),
        refresh,
    })
}

pub(crate) fn create_branch(
    git: &GitCli,
    root: &Path,
    name: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<SwitchBranchResult, CoreError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_CREATE,
            name,
            "新分支名称不能为空",
            "请输入有效的分支名称",
        ));
    }
    if trimmed != name {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_CREATE,
            name,
            "分支名称不能包含前后空白字符",
            "请去掉首尾空格后重试",
        ));
    }

    let (ctx, status) = preflight(git, root, OP_CREATE)?;
    if let ParsedHead::Unborn { branch } = status.head {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_CREATE,
            branch,
            "当前分支尚无提交，无法从空仓库分叉创建新分支",
            "请先创建首次提交后再新建分支",
        ));
    }

    if !branches::check_branch_name(git, &ctx.root, name, OP_CREATE)? {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_CREATE,
            name,
            format!("分支名称“{name}”不符合 Git 命名规则"),
            "请更换合法的分支名称（不能包含空格、连续点号或以连字符开头）",
        ));
    }

    if branches::resolve_local_branch_commit(git, &ctx.root, name, OP_CREATE)?.is_some() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_CREATE,
            name,
            format!("本地分支 {name} 已存在"),
            "请更换其他分支名称，或直接切换到该分支",
        ));
    }

    let output = branches::run_switch_create(git, &ctx.root, name, OP_CREATE)?;
    if !output.success {
        return Err(classify_switch_failure(&ctx, name, OP_CREATE, &output));
    }

    let refresh = refresh_overview(git, &ctx, write_guard);
    Ok(SwitchBranchResult {
        branch: name.to_owned(),
        refresh,
    })
}

pub(crate) fn delete_branch_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    branch: &str,
    force: bool,
    write_guard: &ActiveWriteGuard,
) -> Result<DeleteBranchResult, CoreError> {
    if branch.trim().is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_DELETE,
            branch,
            "未指定要删除的分支名称",
            "请选择一个非当前分支后再删除",
        ));
    }
    worktree::validate_write_preflight_with_context(
        ctx,
        OP_DELETE,
        ctx.root.display().to_string(),
        "请先完成或中止当前 Git 操作后再执行分支操作",
        |_| Ok(()),
    )?;
    let status = preflight_with_context(git, ctx, OP_DELETE)?;
    let current_branch = match &status.head {
        ParsedHead::Branch { name, .. } | ParsedHead::Unborn { branch: name } => {
            Some(name.as_str())
        }
        ParsedHead::Detached { .. } => None,
    };
    if current_branch == Some(branch) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_DELETE,
            branch,
            format!("不能删除当前所在分支 {branch}"),
            "请先切换到其他分支后再删除该分支",
        ));
    }

    if branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_DELETE)?.is_none() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_DELETE,
            branch,
            format!("本地分支 {branch} 不存在"),
            "请刷新分支列表后确认",
        ));
    }

    let output = branches::run_delete(git, &ctx.root, branch, force, OP_DELETE)?;
    if !output.success {
        return Err(classify_delete_failure(ctx, branch, force, &output));
    }

    let refresh = refresh_overview(git, ctx, write_guard);
    Ok(DeleteBranchResult {
        branch: branch.to_owned(),
        forced: force,
        refresh,
    })
}

pub(super) fn preflight(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(WorktreeContext, ParsedStatus), CoreError> {
    let ctx = worktree::validate_write_preflight(
        git,
        root,
        operation,
        root.display().to_string(),
        "请先完成或中止当前 Git 操作后再执行分支操作",
        |_| Ok(()),
    )?;
    let status = preflight_with_context(git, &ctx, operation)?;
    Ok((ctx, status))
}

pub(super) fn preflight_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<ParsedStatus, CoreError> {
    let status = status::read_status_with_operation(git, &ctx.root, operation)?;
    if status
        .files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            ctx.root.display().to_string(),
            format!("工作树存在未解决冲突，暂不允许{operation}"),
            "请先在编辑器中解决所有冲突并完成当前操作后再试",
        ));
    }
    Ok(status)
}

pub(super) fn require_normal_current_branch(
    head: &ParsedHead,
    root: &Path,
    operation: &'static str,
) -> Result<String, CoreError> {
    match head {
        ParsedHead::Branch { name, .. } => Ok(name.clone()),
        ParsedHead::Detached { .. } => Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            root.display().to_string(),
            format!("当前处于分离 HEAD 状态，无法执行{operation}"),
            "请先切换到本地分支后再试",
        )),
        ParsedHead::Unborn { branch } => Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            branch,
            format!("当前分支尚无提交，无法执行{operation}"),
            "请先创建首次提交后再试",
        )),
    }
}

pub(super) fn refresh_overview(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> BranchOpRefresh {
    BranchOpRefresh::from_result(overview::read_overview_after_write(git, ctx, write_guard))
}
