use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::branches::{self, parse_affected_paths_from_stderr};
use crate::git::commit as git_commit;
use crate::git::operations::{self, ParsedOperation};
use crate::git::remote as git_remote;
use crate::git::status::{self, ParsedFileState, ParsedHead, ParsedStatus};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::{CommandOutput, GitCli};

use super::model::{
    BranchOpRefresh, DeleteBranchResult, MergeBranchResult, OngoingOperation, SwitchBranchResult,
};
use super::overview;
use super::remote::classify_common_remote_failure;

const OP_SWITCH: &str = "切换分支";
const OP_CREATE: &str = "新建分支";
const OP_MERGE: &str = "合并分支";
const OP_UPDATE_AND_MERGE: &str = "更新并合入分支";
const OP_DELETE: &str = "删除分支";

pub(crate) fn switch_branch(
    git: &GitCli,
    root: &Path,
    branch: &str,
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

    let refresh = refresh_overview(git, &ctx);
    Ok(SwitchBranchResult {
        branch: branch.to_owned(),
        refresh,
    })
}

pub(crate) fn create_branch(
    git: &GitCli,
    root: &Path,
    name: &str,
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

    let refresh = refresh_overview(git, &ctx);
    Ok(SwitchBranchResult {
        branch: name.to_owned(),
        refresh,
    })
}

pub(crate) fn merge_branch(
    git: &GitCli,
    root: &Path,
    branch: &str,
) -> Result<MergeBranchResult, CoreError> {
    if branch.trim().is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_MERGE,
            branch,
            "未指定要合并的目标分支",
            "请选择一个本地分支后再合并",
        ));
    }
    let (ctx, status) = preflight(git, root, OP_MERGE)?;
    let current_branch = require_normal_current_branch(&status.head, &ctx.root, OP_MERGE)?;
    if current_branch == branch {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_MERGE,
            branch,
            format!("不能将当前分支 {branch} 合并到自身"),
            "请选择其他本地分支进行合并",
        ));
    }

    if branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_MERGE)?.is_none() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_MERGE,
            branch,
            format!("本地分支 {branch} 不存在"),
            "请刷新分支列表后重新选择",
        ));
    }

    execute_merge(git, &ctx, &current_branch, branch, false, OP_MERGE)
}

pub(crate) fn update_and_merge_branch(
    git: &GitCli,
    root: &Path,
    branch: &str,
) -> Result<MergeBranchResult, CoreError> {
    if branch.trim().is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_UPDATE_AND_MERGE,
            branch,
            "未指定要更新并合入的目标分支",
            "请选择一个本地分支后再执行",
        ));
    }
    let (ctx, status) = preflight(git, root, OP_UPDATE_AND_MERGE)?;
    let current_branch =
        require_normal_current_branch(&status.head, &ctx.root, OP_UPDATE_AND_MERGE)?;
    if current_branch == branch {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("不能对当前所在分支 {branch} 执行“更新并合入”"),
            "如需更新当前分支请直接使用拉取，或选择其他分支合入当前分支",
        ));
    }

    let Some(before_target_commit) =
        branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_UPDATE_AND_MERGE)?
    else {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("本地分支 {branch} 不存在"),
            "请刷新分支列表后重新选择",
        ));
    };

    let (remote, remote_ref) =
        resolve_target_upstream(git, &ctx.root, branch, OP_UPDATE_AND_MERGE)?;

    let fetch_output = git_remote::run_fetch_branch_ff_only(
        git,
        &ctx.root,
        &remote,
        &remote_ref,
        branch,
        OP_UPDATE_AND_MERGE,
    )?;
    if !fetch_output.success {
        return Err(classify_target_fetch_failure(
            &ctx,
            &remote,
            branch,
            &fetch_output,
        ));
    }

    let after_target_commit =
        branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_UPDATE_AND_MERGE)
            .ok()
            .flatten()
            .unwrap_or_else(|| before_target_commit.clone());
    let updated_target = after_target_commit != before_target_commit;

    execute_merge(
        git,
        &ctx,
        &current_branch,
        branch,
        updated_target,
        OP_UPDATE_AND_MERGE,
    )
}

pub(crate) fn delete_branch_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    branch: &str,
    force: bool,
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

    let refresh = refresh_overview(git, ctx);
    Ok(DeleteBranchResult {
        branch: branch.to_owned(),
        forced: force,
        refresh,
    })
}

fn preflight(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(WorktreeContext, ParsedStatus), CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, operation)?;
    let status = preflight_with_context(git, &ctx, operation)?;
    Ok((ctx, status))
}

fn preflight_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<ParsedStatus, CoreError> {
    if let Some(op) = operations::detect_operation(&ctx.git_dir) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            ctx.root.display().to_string(),
            format!(
                "仓库正在进行{}操作，暂不允许{}",
                operation_name(op),
                operation
            ),
            "请先完成或中止当前 Git 操作后再执行分支操作",
        ));
    }
    if let Some(lock_path) = git_commit::find_lock_file_in_context(ctx) {
        return Err(git_commit::locked_error(operation, &ctx.root, &lock_path));
    }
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

fn require_normal_current_branch(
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

fn resolve_target_upstream(
    git: &GitCli,
    root: &Path,
    branch: &str,
    operation: &'static str,
) -> Result<(String, String), CoreError> {
    let remote_key = format!("branch.{branch}.remote");
    let merge_key = format!("branch.{branch}.merge");
    let configured_remote = branches::read_branch_config(git, root, &remote_key, operation)?;
    let configured_merge = branches::read_branch_config(git, root, &merge_key, operation)?;

    if let (Some(remote), Some(merge)) = (configured_remote, configured_merge) {
        let remote_ref = if merge.starts_with("refs/") {
            merge
        } else {
            format!("refs/heads/{merge}")
        };
        return Ok((remote, remote_ref));
    }

    let remotes = git_remote::list_remotes(git, root, operation)?;
    if remotes.is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            branch,
            format!("当前仓库尚未配置远端地址，无法更新分支 {branch}"),
            "请先为仓库添加远端地址并为目标分支设置上游跟踪后再试",
        ));
    }

    let hint_remote = if remotes.iter().any(|item| item == "origin") {
        "origin".to_owned()
    } else if remotes.len() == 1 {
        remotes[0].clone()
    } else {
        remotes.join("、")
    };
    Err(CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        branch,
        format!("目标分支 {branch} 未配置上游跟踪分支，无法自动从远端更新"),
        format!(
            "请先为分支 {branch} 配置上游跟踪（如 {hint_remote}/{branch}），或直接执行普通合并"
        ),
    ))
}

fn execute_merge(
    git: &GitCli,
    ctx: &WorktreeContext,
    current_branch: &str,
    target_branch: &str,
    updated_target: bool,
    operation: &'static str,
) -> Result<MergeBranchResult, CoreError> {
    let output = branches::run_merge(git, &ctx.root, target_branch, operation)?;
    if output.success {
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
        .to_ascii_lowercase();
        let already_up_to_date =
            combined.contains("already up to date") || combined.contains("already up-to-date");
        let fast_forward = combined.contains("fast-forward");
        let refresh = refresh_overview(git, ctx);
        return Ok(MergeBranchResult {
            target_branch: target_branch.to_owned(),
            current_branch: current_branch.to_owned(),
            conflicted: false,
            conflicted_paths: Vec::new(),
            already_up_to_date,
            fast_forward,
            updated_target,
            refresh,
        });
    }

    let in_merge_state = operations::detect_operation(&ctx.git_dir) == Some(ParsedOperation::Merge);
    let refreshed = overview::read_overview_with_context(git, ctx);
    let has_unmerged = refreshed
        .as_ref()
        .map(|ov| {
            ov.operation == Some(OngoingOperation::Merge)
                || ov.files.iter().any(|file| file.is_unmerged())
        })
        .unwrap_or(false);

    if in_merge_state || has_unmerged {
        let (conflicted_paths, refresh) = match refreshed {
            Ok(ov) => {
                let paths = ov
                    .files
                    .iter()
                    .filter(|file| file.is_unmerged())
                    .map(|file| file.path.clone())
                    .collect();
                (paths, BranchOpRefresh::Refreshed(ov))
            }
            Err(err) => (Vec::new(), BranchOpRefresh::Failed(err)),
        };
        return Ok(MergeBranchResult {
            target_branch: target_branch.to_owned(),
            current_branch: current_branch.to_owned(),
            conflicted: true,
            conflicted_paths,
            already_up_to_date: false,
            fast_forward: false,
            updated_target,
            refresh,
        });
    }

    Err(classify_merge_failure(
        ctx,
        target_branch,
        operation,
        &output,
    ))
}

fn classify_switch_failure(
    ctx: &WorktreeContext,
    branch: &str,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = git_commit::find_lock_file_in_context(ctx) {
        return git_commit::locked_error(operation, &ctx.root, &lock).with_stderr(&output.stderr);
    }
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !paths.is_empty()
        || lower.contains("would be overwritten by checkout")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return CoreError::new(
            ErrorKind::LocalChangesBlocked,
            operation,
            branch,
            "本地未提交改动或未跟踪文件会被切换操作覆盖，已中止切换",
            "请先提交、暂存或撤销受影响文件的改动后再切换分支",
        )
        .with_paths(paths)
        .with_stderr(&output.stderr);
    }

    if lower.contains("unable to create") && lower.contains(".lock") {
        return CoreError::new(
            ErrorKind::GitLocked,
            operation,
            branch,
            "Git 锁文件被占用，未能完成分支切换",
            "等待其他 Git 操作结束后重试",
        )
        .with_stderr(&output.stderr);
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        branch,
        format!("{operation}失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_paths(paths)
    .with_stderr(&output.stderr)
}

fn classify_merge_failure(
    ctx: &WorktreeContext,
    branch: &str,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = git_commit::find_lock_file_in_context(ctx) {
        return git_commit::locked_error(operation, &ctx.root, &lock).with_stderr(&output.stderr);
    }
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !paths.is_empty()
        || lower.contains("would be overwritten by merge")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return CoreError::new(
            ErrorKind::LocalChangesBlocked,
            operation,
            branch,
            "本地未提交改动或未跟踪文件会被合并操作覆盖，已中止合并",
            "请先提交、暂存或撤销受影响文件的改动后再执行合并",
        )
        .with_paths(paths)
        .with_stderr(&output.stderr);
    }

    if lower.contains("refusing to merge unrelated histories") {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            branch,
            format!("分支 {branch} 与当前分支没有共同提交历史，已拒绝合并"),
            "请确认目标分支是否正确；如确需合并无关历史请在终端处理",
        )
        .with_stderr(&output.stderr);
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        branch,
        format!("{operation}失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_paths(paths)
    .with_stderr(&output.stderr)
}

fn classify_target_fetch_failure(
    ctx: &WorktreeContext,
    remote: &str,
    branch: &str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = git_commit::find_lock_file_in_context(ctx) {
        return git_commit::locked_error(OP_UPDATE_AND_MERGE, &ctx.root, &lock)
            .with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if lower.contains("refusing to fetch into branch")
        || lower.contains("checked out at")
        || lower.contains("used by worktree at")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("目标分支 {branch} 正被其他工作树检出，无法直接更新其本地引用"),
            "请先在对应工作树中更新该分支，或直接执行普通合并",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("non-fast-forward")
        || lower.contains("[rejected]")
        || lower.contains("not possible to fast-forward")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("目标分支 {branch} 与远端已分叉，无法仅快进更新，已中止操作"),
            "未修改当前分支，请先处理目标分支与远端的分叉后再合并",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("couldn't find remote ref") {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("远端 {remote} 中不存在分支 {branch} 对应的上游引用"),
            "请核对上游分支是否已被删除或重命名",
        )
        .with_stderr(&output.stderr);
    }

    classify_common_remote_failure(ctx, OP_UPDATE_AND_MERGE, output)
}

fn classify_delete_failure(
    ctx: &WorktreeContext,
    branch: &str,
    force: bool,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = git_commit::find_lock_file_in_context(ctx) {
        return git_commit::locked_error(OP_DELETE, &ctx.root, &lock).with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !force && lower.contains("not fully merged") {
        return CoreError::new(
            ErrorKind::BranchNotMerged,
            OP_DELETE,
            branch,
            format!("分支 {branch} 包含尚未合并的提交，已阻止普通删除"),
            "如确认放弃这些提交，可在二次确认后执行强制删除",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("used by worktree at") || lower.contains("checked out at") {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_DELETE,
            branch,
            format!("分支 {branch} 正被其他工作树检出，无法删除"),
            "请先在其他工作树切换分支或移除该工作树后再删除",
        )
        .with_stderr(&output.stderr);
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        OP_DELETE,
        branch,
        format!("删除分支失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_stderr(&output.stderr)
}

fn refresh_overview(git: &GitCli, ctx: &WorktreeContext) -> BranchOpRefresh {
    match overview::read_overview_with_context(git, ctx) {
        Ok(ov) => BranchOpRefresh::Refreshed(ov),
        Err(err) => BranchOpRefresh::Failed(err),
    }
}

fn operation_name(op: ParsedOperation) -> &'static str {
    match op {
        ParsedOperation::Merge => "合并 (Merge)",
        ParsedOperation::Rebase => "变基 (Rebase)",
        ParsedOperation::CherryPick => "挑选提交 (Cherry-pick)",
        ParsedOperation::Revert => "回退提交 (Revert)",
    }
}
