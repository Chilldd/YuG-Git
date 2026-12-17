use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::commit as git_commit;
use crate::git::history;
use crate::git::operations::{self, ParsedOperation};
use crate::git::remote as git_remote;
use crate::git::status::{self, ParsedFileState, ParsedHead};
use crate::git::{worktree, CommandOutput, GitCli};

use super::model::{FetchResult, PullResult, PushResult, RemoteSyncRefresh};
use super::overview;

const OP_PULL: &str = "拉取更新";
const OP_PUSH: &str = "推送提交";
const OP_FETCH: &str = "获取远端状态";

pub(crate) fn pull(git: &GitCli, root: &Path) -> Result<PullResult, CoreError> {
    let canonical_root = preflight(git, root, OP_PULL)?;
    let status = status::read_status_with_operation(git, &canonical_root, OP_PULL)?;
    ensure_no_conflicts(&status.files, &canonical_root, OP_PULL)?;

    let (branch, before_head, upstream) = match status.head {
        ParsedHead::Detached { .. } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PULL,
                canonical_root.display().to_string(),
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

    let output = git_remote::run_pull_ff_only(git, &canonical_root, OP_PULL)?;
    if !output.success {
        return Err(classify_pull_failure(git, &canonical_root, &output));
    }

    let after_head = history::resolve_head_commit(git, &canonical_root, OP_PULL)
        .ok()
        .flatten()
        .unwrap_or_else(|| before_head.clone());
    let updated = after_head != before_head;
    let refresh = refresh_overview(git, &canonical_root);
    Ok(PullResult {
        branch,
        upstream,
        before_head,
        after_head,
        updated,
        refresh,
    })
}

pub(crate) fn push(git: &GitCli, root: &Path) -> Result<PushResult, CoreError> {
    let canonical_root = preflight(git, root, OP_PUSH)?;
    let status = status::read_status_with_operation(git, &canonical_root, OP_PUSH)?;
    ensure_no_conflicts(&status.files, &canonical_root, OP_PUSH)?;

    let (branch, upstream) = match status.head {
        ParsedHead::Detached { .. } => {
            return Err(CoreError::new(
                ErrorKind::InvalidRequest,
                OP_PUSH,
                canonical_root.display().to_string(),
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
            let output = git_remote::run_push(git, &canonical_root, OP_PUSH)?;
            (remote, up.name, false, output)
        }
        None => {
            let remotes = git_remote::list_remotes(git, &canonical_root, OP_PUSH)?;
            let remote = select_publish_remote(&branch, &remotes)?;
            let output =
                git_remote::run_push_set_upstream(git, &canonical_root, &remote, &branch, OP_PUSH)?;
            let remote_branch = format!("{remote}/{branch}");
            (remote, remote_branch, true, output)
        }
    };

    if !output.success {
        return Err(classify_push_failure(git, &canonical_root, &output));
    }

    let refresh = refresh_overview(git, &canonical_root);
    Ok(PushResult {
        branch,
        remote,
        remote_branch,
        published,
        refresh,
    })
}

pub(crate) fn fetch(git: &GitCli, root: &Path) -> Result<FetchResult, CoreError> {
    let canonical_root = preflight(git, root, OP_FETCH)?;
    let remotes = git_remote::list_remotes(git, &canonical_root, OP_FETCH)?;
    if remotes.is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_FETCH,
            canonical_root.display().to_string(),
            "当前仓库尚未配置远端地址，无法获取远端状态",
            "请先在仓库中添加远端地址（如 origin）后再试",
        ));
    }
    let output = git_remote::run_fetch(git, &canonical_root, OP_FETCH)?;
    if !output.success {
        return Err(classify_common_remote_failure(
            git,
            &canonical_root,
            OP_FETCH,
            &output,
        ));
    }
    let refresh = refresh_overview(git, &canonical_root);
    Ok(FetchResult { refresh })
}

fn preflight(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<std::path::PathBuf, CoreError> {
    let canonical_root = worktree::validate_worktree_root(git, root, operation)?;
    let git_dir = worktree::resolve_git_dir_with_operation(git, &canonical_root, operation)?;
    if let Some(op) = operations::detect_operation(&git_dir) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            canonical_root.display().to_string(),
            format!("仓库正在进行{}操作，暂不允许{}", operation_name(op), operation),
            "请先完成或中止当前 Git 操作后再执行远程同步",
        ));
    }
    if let Some(lock_path) = git_commit::find_lock_file(git, &canonical_root, operation)? {
        return Err(git_commit::locked_error(operation, &canonical_root, &lock_path));
    }
    Ok(canonical_root)
}

fn ensure_no_conflicts(
    files: &[status::ParsedFile],
    root: &Path,
    operation: &'static str,
) -> Result<(), CoreError> {
    if files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            root.display().to_string(),
            format!("工作树存在未解决冲突，暂不允许{operation}"),
            "请先解决所有文件冲突后再执行远程同步",
        ));
    }
    Ok(())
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
        return Ok(remotes[0].clone());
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

fn refresh_overview(git: &GitCli, root: &Path) -> RemoteSyncRefresh {
    match overview::read_overview(git, root) {
        Ok(ov) => RemoteSyncRefresh::Refreshed(ov),
        Err(err) => RemoteSyncRefresh::Failed(err),
    }
}

fn classify_pull_failure(git: &GitCli, root: &Path, output: &CommandOutput) -> CoreError {
    if let Ok(Some(lock)) = git_commit::find_lock_file(git, root, OP_PULL) {
        return git_commit::locked_error(OP_PULL, root, &lock).with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let target = root.display().to_string();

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

    if lower.contains("would be overwritten by merge")
        || lower.contains("would be overwritten by checkout")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_PULL,
            target,
            "本地未提交改动会被远端更新覆盖，已中止拉取",
            "请先提交或撤销受影响的本地改动后再拉取",
        )
        .with_stderr(&output.stderr);
    }

    classify_common_remote_failure(git, root, OP_PULL, output)
}

fn classify_push_failure(git: &GitCli, root: &Path, output: &CommandOutput) -> CoreError {
    if let Ok(Some(lock)) = git_commit::find_lock_file(git, root, OP_PUSH) {
        return git_commit::locked_error(OP_PUSH, root, &lock).with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let target = root.display().to_string();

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

    classify_common_remote_failure(git, root, OP_PUSH, output)
}

pub(crate) fn classify_common_remote_failure(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Ok(Some(lock)) = git_commit::find_lock_file(git, root, operation) {
        return git_commit::locked_error(operation, root, &lock).with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let target = root.display().to_string();

    if lower.contains("unable to create") && lower.contains(".lock") {
        return CoreError::new(
            ErrorKind::GitLocked,
            operation,
            target,
            "Git 锁文件被占用，未能完成远程同步",
            "等待其他 Git 操作结束后重试",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("permission denied (publickey)")
        || lower.contains("invalid username or token")
        || lower.contains("access denied")
        || lower.contains("returned error: 401")
        || lower.contains("returned error: 403")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            "远端认证失败，非交互模式下无法提示输入凭据",
            "请先在终端或系统凭据管理器中完成登录/配置 SSH 密钥后重试",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("could not resolve host")
        || lower.contains("unable to access")
        || lower.contains("connection refused")
        || lower.contains("timed out")
        || lower.contains("network is unreachable")
        || lower.contains("failed to connect")
        || lower.contains("does not appear to be a git repository")
        || lower.contains("repository not found")
        || lower.contains("could not read from remote repository")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            "无法连接远端仓库或远端地址不可用",
            "请检查网络连接、代理设置与远端仓库地址后重试",
        )
        .with_stderr(&output.stderr);
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("{operation}失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_stderr(&output.stderr)
}

fn operation_name(op: ParsedOperation) -> &'static str {
    match op {
        ParsedOperation::Merge => "合并 (Merge)",
        ParsedOperation::Rebase => "变基 (Rebase)",
        ParsedOperation::CherryPick => "挑选提交 (Cherry-pick)",
        ParsedOperation::Revert => "回退提交 (Revert)",
    }
}
