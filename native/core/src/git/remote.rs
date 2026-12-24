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
        // Git 对 remote.<name>.uploadpack 采用首次定义优先（first-wins），
        // 仅靠 `-c` 无法覆盖仓库本地配置，必须通过命令行参数强制指定安全默认值。
        &["pull", "--ff-only", "--upload-pack=git-upload-pack"],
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
        // 同上，显式覆盖 first-wins 的 remote.<name>.receivepack。
        &["push", "--receive-pack=git-receive-pack"],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

/// 校验远端名称，拒绝空值、首尾空白、控制字符以及以连字符开头的名称，防止 Git CLI 选项注入。
pub(crate) fn validate_remote_name(
    remote: &str,
    operation: &'static str,
    target: &str,
) -> Result<(), CoreError> {
    if remote.trim().is_empty()
        || remote != remote.trim()
        || remote.starts_with('-')
        || remote.contains(['\0', '\r', '\n'])
    {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            target,
            format!("远端名称“{remote}”无效，不能以连字符开头或包含非法字符"),
            "请先在 Git 配置中修正远端名称后重试",
        ));
    }
    Ok(())
}

fn validate_remote_ref(
    remote_ref: &str,
    operation: &'static str,
    target: &str,
) -> Result<(), CoreError> {
    if remote_ref.trim().is_empty()
        || remote_ref != remote_ref.trim()
        || remote_ref.starts_with('-')
        || remote_ref.contains(['\0', '\r', '\n'])
    {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            target,
            format!("远端引用“{remote_ref}”无效，不能以连字符开头或包含非法字符"),
            "请先在 Git 配置中修正分支上游引用后重试",
        ));
    }
    Ok(())
}

pub(crate) fn run_push_set_upstream(
    git: &GitCli,
    root: &Path,
    remote: &str,
    branch: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    validate_remote_name(remote, operation, &target)?;
    if branch.trim().is_empty() || branch.contains(['\0', '\r', '\n']) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            &target,
            format!("分支名称“{branch}”无效，无法推送到远端"),
            "请确认当前分支状态后重试",
        ));
    }
    let refspec = format!("HEAD:refs/heads/{branch}");
    execute_with_env(
        git,
        root,
        &[
            "push",
            "--receive-pack=git-receive-pack",
            "-u",
            "--end-of-options",
            remote,
            refspec.as_str(),
        ],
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
        &["fetch", "--upload-pack=git-upload-pack"],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

pub(crate) fn run_fetch_ref(
    git: &GitCli,
    root: &Path,
    remote: &str,
    remote_ref: &str,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    validate_remote_name(remote, operation, &target)?;
    validate_remote_ref(remote_ref, operation, &target)?;
    execute_with_env(
        git,
        root,
        &[
            "fetch",
            "--upload-pack=git-upload-pack",
            "--end-of-options",
            remote,
            remote_ref,
        ],
        REMOTE_NON_INTERACTIVE_ENV,
        operation,
        &target,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_option_like_remote_names_in_push_and_fetch() {
        let dir = tempfile::tempdir().expect("tempdir");
        let git = GitCli::new();

        for bad_remote in [
            "--receive-pack=evil",
            "--upload-pack=evil",
            "--force",
            "-u",
            "-",
            "",
            "  ",
            " origin",
            "origin\n--force",
        ] {
            let push_err = run_push_set_upstream(&git, dir.path(), bad_remote, "main", "推送测试")
                .expect_err("push must reject option-like remote");
            assert_eq!(push_err.kind(), ErrorKind::InvalidRequest);

            let fetch_err =
                run_fetch_ref(&git, dir.path(), bad_remote, "refs/heads/main", "拉取测试")
                    .expect_err("fetch must reject option-like remote");
            assert_eq!(fetch_err.kind(), ErrorKind::InvalidRequest);
        }

        let bad_ref_err = run_fetch_ref(&git, dir.path(), "origin", "--upload-pack=evil", "拉取测试")
            .expect_err("fetch must reject option-like ref");
        assert_eq!(bad_ref_err.kind(), ErrorKind::InvalidRequest);
    }
}
