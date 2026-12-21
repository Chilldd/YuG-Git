use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::{execute, execute_with_env, CommandOutput};

/// 非交互远程调用所需的环境变量：禁止终端阻塞等待输入，同时保留用户已配置的凭据管理器、SSH 密钥和代理。
const REMOTE_NON_INTERACTIVE_ENV: &[(&str, &str)] =
    &[("GIT_TERMINAL_PROMPT", "0"), ("GCM_INTERACTIVE", "never")];

pub(crate) fn list_remotes(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Vec<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "remote"],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取远端配置失败（{}）", output.exit_description()),
            "确认仓库配置正常后重试",
        )
        .with_stderr(&output.stderr));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect())
}

pub(crate) fn run_pull_ff_only(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute_with_env(
        git,
        root,
        &["pull", "--ff-only"],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

pub(crate) fn run_push(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute_with_env(
        git,
        root,
        &["push"],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

pub(crate) fn run_push_set_upstream(
    git: &GitCli,
    root: &Path,
    remote: &str,
    branch: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let refspec = format!("HEAD:refs/heads/{branch}");
    execute_with_env(
        git,
        root,
        &["push", "-u", remote, refspec.as_str()],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

pub(crate) fn run_fetch(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    execute_with_env(
        git,
        root,
        &["fetch"],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

pub(crate) fn run_fetch_branch_ff_only(
    git: &GitCli,
    root: &Path,
    remote: &str,
    remote_ref: &str,
    local_branch: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let refspec = format!("{remote_ref}:refs/heads/{local_branch}");
    execute_with_env(
        git,
        root,
        &["fetch", remote, refspec.as_str()],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}
