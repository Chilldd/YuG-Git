pub(crate) mod branches;
pub(crate) mod clone;
pub(crate) mod commit;
pub(crate) mod diff;
pub(crate) mod discard;
pub(crate) mod entries;
mod executor;
pub(crate) mod history;
mod history_parse;
pub(crate) mod ignore;
pub(crate) mod operations;
pub(crate) mod refs_fast;
pub(crate) mod remote;
pub(crate) mod stash;
pub(crate) mod status;
mod status_parse;
pub(crate) mod worktree;
pub(crate) mod worktree_manage;

pub use executor::GitCli;
pub(crate) use executor::{CommandOutput, StreamCommandOutput};

use std::ops::ControlFlow;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use executor::ExecutorError;

/// 执行固定参数的 Git 命令，只把启动或进程交互失败转换为核心错误。
fn execute(
    git: &GitCli,
    cwd: &Path,
    args: &[&str],
    operation: &'static str,
    target: &str,
) -> Result<CommandOutput, CoreError> {
    git.run(cwd, args, None)
        .map_err(|error| executor_error(error, operation, target))
}

fn execute_with_env(
    git: &GitCli,
    cwd: &Path,
    args: &[&str],
    extra_env: &[(&str, &str)],
    operation: &'static str,
    target: &str,
) -> Result<CommandOutput, CoreError> {
    git.run_with_env(cwd, args, None, extra_env)
        .map_err(|error| executor_error(error, operation, target))
}

fn execute_with_input(
    git: &GitCli,
    cwd: &Path,
    args: &[&str],
    input: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<CommandOutput, CoreError> {
    git.run(cwd, args, Some(input))
        .map_err(|error| executor_error(error, operation, target))
}

fn execute_with_env_and_input(
    git: &GitCli,
    cwd: &Path,
    args: &[&str],
    input: &[u8],
    extra_env: &[(&str, &str)],
    operation: &'static str,
    target: &str,
) -> Result<CommandOutput, CoreError> {
    git.run_with_env(cwd, args, Some(input), extra_env)
        .map_err(|error| executor_error(error, operation, target))
}

fn execute_with_stdout_limit(
    git: &GitCli,
    cwd: &Path,
    args: &[&str],
    max_stdout_bytes: usize,
    operation: &'static str,
    target: &str,
) -> Result<CommandOutput, CoreError> {
    git.run_with_stdout_limit(cwd, args, max_stdout_bytes)
        .map_err(|error| executor_error(error, operation, target))
}

pub(crate) fn execute_stream_nul<F>(
    git: &GitCli,
    cwd: &Path,
    args: &[&str],
    operation: &'static str,
    target: &str,
    on_record: F,
) -> Result<StreamCommandOutput, CoreError>
where
    F: FnMut(&[u8]) -> ControlFlow<()>,
{
    git.stream_nul_records(cwd, args, on_record)
        .map_err(|error| executor_error(error, operation, target))
}

fn executor_error(error: ExecutorError, operation: &'static str, target: &str) -> CoreError {
    match error {
        ExecutorError::WorkingDirectoryUnavailable { path } => CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            target,
            format!("工作目录不存在或无法访问：{}", path.display()),
            "确认目录存在且有访问权限，或在仓库列表中重新定位",
        ),
        ExecutorError::UnsafeLocalConfig { path, reason } => CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!(
                "仓库本地 Git 配置文件未通过安全校验（{}）：{reason}",
                path.display()
            ),
            "请检查仓库 .git/config 及其 include 配置文件的大小与嵌套层级，确认安全后重试",
        ),
        ExecutorError::Spawn { program, source } => CoreError::new(
            ErrorKind::GitUnavailable,
            operation,
            target,
            format!(
                "无法启动本机 Git（{}）：{source}",
                program.to_string_lossy()
            ),
            "确认已安装 Git，且 git 可执行文件位于 PATH 中或已正确配置",
        ),
        other => CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("Git 进程执行失败：{other}"),
            "检查本机 Git 是否可正常运行后重试",
        ),
    }
}

/// 在已绑定的工作树中执行 Git 命令；失败时重新核验目录，区分仓库失效与命令失败。
pub(crate) fn run_in_worktree(
    git: &GitCli,
    root: &Path,
    args: &[&str],
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    run_in_worktree_with_env(git, root, args, &[], operation)
}

pub(crate) fn run_in_worktree_with_input(
    git: &GitCli,
    root: &Path,
    args: &[&str],
    input: &[u8],
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    run_in_worktree_with_env_and_input(git, root, args, input, &[], operation)
}

pub(crate) fn run_in_worktree_with_env_and_input(
    git: &GitCli,
    root: &Path,
    args: &[&str],
    input: &[u8],
    extra_env: &[(&str, &str)],
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let output = execute_with_env_and_input(git, root, args, input, extra_env, operation, &target)?;
    classify_worktree_output(git, root, output, operation, target)
}

pub(crate) fn run_in_worktree_with_env(
    git: &GitCli,
    root: &Path,
    args: &[&str],
    extra_env: &[(&str, &str)],
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let output = execute_with_env(git, root, args, extra_env, operation, &target)?;
    classify_worktree_output(git, root, output, operation, target)
}

fn classify_worktree_output(
    git: &GitCli,
    root: &Path,
    output: CommandOutput,
    operation: &'static str,
    target: String,
) -> Result<CommandOutput, CoreError> {
    if output.success {
        return Ok(output);
    }

    match worktree::probe_repository(git, root, operation)? {
        worktree::RepoKind::Worktree => Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("Git 命令失败（{}）", output.exit_description()),
            "查看诊断信息并确认仓库状态后重试",
        )
        .with_stderr(&output.stderr)),
        worktree::RepoKind::Bare => Err(worktree::bare_unsupported(operation, root)),
        worktree::RepoKind::NotWorktree => Err(worktree::repository_unavailable(
            operation,
            root,
            "目录已不存在或不再是 Git 工作树",
        )),
    }
}

impl GitCli {
    /// 读取本机 Git 版本文本，例如 `git version 2.55.0.windows.3`。
    pub fn version(&self) -> Result<String, CoreError> {
        let cwd = std::env::temp_dir();
        let target = self.program_display();
        let output = execute(self, &cwd, &["--version"], "读取 Git 版本", &target)?;
        if !output.success {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                "读取 Git 版本",
                &target,
                format!("Git 版本命令失败（{}）", output.exit_description()),
                "确认本机 Git 安装完整后重试",
            )
            .with_stderr(&output.stderr));
        }
        let text = std::str::from_utf8(&output.stdout).map_err(|_| {
            CoreError::new(
                ErrorKind::InvalidGitOutput,
                "读取 Git 版本",
                &target,
                "Git 版本输出不是有效的 UTF-8",
                "确认本机 Git 可正常运行后重试",
            )
        })?;
        let version = text.trim();
        if version.is_empty() {
            return Err(CoreError::new(
                ErrorKind::InvalidGitOutput,
                "读取 Git 版本",
                &target,
                "Git 版本输出为空",
                "确认本机 Git 可正常运行后重试",
            ));
        }
        Ok(version.to_owned())
    }
}

pub(crate) fn invalid_output(
    operation: &'static str,
    target: &str,
    reason: impl Into<String>,
) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidGitOutput,
        operation,
        target,
        reason,
        "确认本机 Git 版本与仓库状态后重试；该输出不会被当作空仓库或干净工作区",
    )
}

/// 剥离已知命名空间的完整引用前缀，避免 `%(refname:short)` 在分支与标签同名时返回带前缀的歧义短名。
pub(crate) fn short_ref_name(full_ref: &str) -> Option<&str> {
    ["refs/heads/", "refs/remotes/", "refs/tags/"]
        .iter()
        .find_map(|prefix| {
            full_ref
                .strip_prefix(prefix)
                .filter(|name| !name.is_empty())
        })
}
