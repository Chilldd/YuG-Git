use crate::error::{CoreError, ErrorKind};
use crate::git::history;
use crate::git::remote as git_remote;
use crate::git::status::{self, ParsedHead};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::{CommandOutput, GitCli};

use super::failure;
use super::model::{FetchResult, PullResult, PushResult, RemoteSyncRefresh};
use super::overview;
use super::write_locks::ActiveWriteGuard;

const OP_PULL: &str = "拉取更新";
const OP_PUSH: &str = "推送提交";
const OP_FETCH: &str = "获取远端状态";

pub(crate) fn pull(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> Result<PullResult, CoreError> {
    preflight(git, ctx, OP_PULL)?;
    let status = status::read_status_for_preflight(git, &ctx.root, OP_PULL)?;
    failure::ensure_no_conflicts(
        &status.files,
        ctx,
        OP_PULL,
        "请先解决所有文件冲突后再执行远程同步",
    )?;

    let (branch, before_head, upstream) = match status.head {
        ParsedHead::Detached { .. } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PULL,
                ctx.root.display().to_string(),
                "当前处于分离 HEAD 状态，无法执行拉取",
                "请先切换到本地分支后再拉取",
            ));
        }
        ParsedHead::Unborn { branch } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PULL,
                branch,
                "当前分支尚无提交，无法执行拉取",
                "请先创建首次提交或在终端手动同步远端后再拉取",
            ));
        }
        ParsedHead::Branch {
            name,
            commit,
            upstream: Some(up),
        } => (name, commit, up.name),
        ParsedHead::Branch {
            name,
            upstream: None,
            ..
        } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PULL,
                name.clone(),
                format!("当前分支 {name} 未设置上游跟踪分支，无法执行拉取"),
                "请先推送当前分支以建立上游跟踪，或在 Git 中配置上游分支后再拉取",
            ));
        }
    };

    let output = git_remote::run_pull_ff_only(git, &ctx.root, OP_PULL)?;
    if !output.success {
        return Err(classify_pull_failure(ctx, &output));
    }

    let after_head = history::resolve_head_commit(git, &ctx.root, OP_PULL)
        .ok()
        .flatten()
        .unwrap_or_else(|| before_head.clone());
    let updated = after_head != before_head;
    let refresh = refresh_overview(git, ctx, write_guard);
    Ok(PullResult {
        branch,
        upstream,
        before_head,
        after_head,
        updated,
        refresh,
    })
}

pub(crate) fn push(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> Result<PushResult, CoreError> {
    preflight(git, ctx, OP_PUSH)?;
    let status = status::read_status_for_preflight(git, &ctx.root, OP_PUSH)?;
    failure::ensure_no_conflicts(
        &status.files,
        ctx,
        OP_PUSH,
        "请先解决所有文件冲突后再执行远程同步",
    )?;

    let (branch, upstream) = match status.head {
        ParsedHead::Detached { .. } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PUSH,
                ctx.root.display().to_string(),
                "当前处于分离 HEAD 状态，无法执行推送",
                "请先切换到本地分支后再推送",
            ));
        }
        ParsedHead::Unborn { branch } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PUSH,
                branch,
                "当前分支尚无提交，无法执行推送",
                "请先创建提交后再推送",
            ));
        }
        ParsedHead::Branch { name, upstream, .. } => (name, upstream),
    };

    let (remote, remote_branch, published, output) = match upstream {
        Some(up) => {
            let remote = up
                .name
                .split_once('/')
                .map(|(r, _)| r.to_owned())
                .unwrap_or_default();
            let output = git_remote::run_push(git, &ctx.root, OP_PUSH)?;
            (remote, up.name, false, output)
        }
        None => {
            let remotes = git_remote::list_remotes(git, &ctx.root, OP_PUSH)?;
            let remote = select_publish_remote(&branch, &remotes)?;
            let output =
                git_remote::run_push_set_upstream(git, &ctx.root, &remote, &branch, OP_PUSH)?;
            let remote_branch = format!("{remote}/{branch}");
            (remote, remote_branch, true, output)
        }
    };

    if !output.success {
        return Err(classify_push_failure(ctx, &output));
    }

    let refresh = refresh_overview(git, ctx, write_guard);
    Ok(PushResult {
        branch,
        remote,
        remote_branch,
        published,
        refresh,
    })
}

pub(crate) fn fetch(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> Result<FetchResult, CoreError> {
    preflight(git, ctx, OP_FETCH)?;
    let remotes = git_remote::list_remotes(git, &ctx.root, OP_FETCH)?;
    if remotes.is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_FETCH,
            ctx.root.display().to_string(),
            "当前仓库尚未配置远端地址，无法获取远端状态",
            "请先在仓库中添加远端地址（如 origin）后再试",
        ));
    }
    let output = git_remote::run_fetch(git, &ctx.root, OP_FETCH)?;
    if !output.success {
        return Err(failure::remote_failure_error(ctx, OP_FETCH, &output));
    }
    let refresh = refresh_overview(git, ctx, write_guard);
    Ok(FetchResult { refresh })
}

fn preflight(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<(), CoreError> {
    worktree::validate_write_preflight_with_context(
        git,
        ctx,
        operation,
        ctx.root.display().to_string(),
        "请先完成或中止当前 Git 操作后再执行远程同步",
        |_| Ok(()),
    )
}

fn select_publish_remote(branch: &str, remotes: &[String]) -> Result<String, CoreError> {
    if remotes.is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_PUSH,
            branch,
            "当前仓库尚未配置远端地址，无法发布分支",
            "请先为仓库配置远端地址（如 origin）后再推送",
        ));
    }
    if remotes.iter().any(|remote| remote == "origin") {
        return Ok("origin".to_owned());
    }
    if remotes.len() == 1 {
        let remote = &remotes[0];
        git_remote::validate_remote_name(remote, OP_PUSH, branch)?;
        return Ok(remote.clone());
    }
    Err(CoreError::new(
        ErrorKind::InvalidRequest,
        OP_PUSH,
        branch,
        format!(
            "当前分支 {branch} 未设置上游且存在多个远端（{}），无法自动选择推送目标",
            remotes.join("、")
        ),
        "请先在 Git 中为当前分支指定上游远端，或保留唯一远端后重试",
    ))
}

fn refresh_overview(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> RemoteSyncRefresh {
    RemoteSyncRefresh::from_result(overview::read_overview_after_write(git, ctx, write_guard))
}

fn classify_pull_failure(ctx: &WorktreeContext, output: &CommandOutput) -> CoreError {
    if let Some(error) = failure::context_lock_error(ctx, OP_PULL, output) {
        return error;
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let target = ctx.root.display().to_string();

    if lower.contains("not possible to fast-forward")
        || lower.contains("diverging branches")
        || lower.contains("cannot fast-forward")
        || lower.contains("refusing to merge unrelated histories")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_PULL,
            target,
            "本地分支与远端已分叉，无法仅快进拉取",
            "请先核对本地与远端提交差异，在终端手动合并或变基后再同步",
        )
        .with_stderr(&output.stderr);
    }

    if let Some(error) = failure::local_changes_error(
        output,
        OP_PULL,
        target.clone(),
        "本地未提交改动会被远端更新覆盖，已中止拉取",
        "请先提交、暂存或撤销受影响的本地改动后再拉取",
    ) {
        return error;
    }

    failure::remote_failure_error(ctx, OP_PULL, output)
}

fn classify_push_failure(ctx: &WorktreeContext, output: &CommandOutput) -> CoreError {
    if let Some(error) = failure::context_lock_error(ctx, OP_PUSH, output) {
        return error;
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let target = ctx.root.display().to_string();

    if lower.contains("non-fast-forward")
        || lower.contains("fetch first")
        || lower.contains("tip of your current branch is behind")
        || lower.contains("the remote contains work that you do")
        || (lower.contains("[rejected]") && lower.contains("push"))
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_PUSH,
            target,
            "远端已有新提交，请先拉取更新后再推送",
            "先执行拉取更新本地分支，再重新推送（不会自动强制推送）",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("remote rejected")
        || lower.contains("pre-receive hook declined")
        || lower.contains("protected branch")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_PUSH,
            target,
            "远端仓库拒绝接收本次推送（可能触发保护分支或服务端钩子）",
            "展开诊断输出查看远端拒绝原因，按仓库规则处理后重试",
        )
        .with_stderr(&output.stderr);
    }

    failure::remote_failure_error(ctx, OP_PUSH, output)
}
